// WhatsApp Baileys Bridge Worker (Prompt 5 — unofficial, optional, Super Admin gated).
//
// Security & tenancy invariants:
// - workers_dev = false; public traffic only arrives via /api/baileys and /api/baileys/admin.
// - /api/baileys/admin requires a verified Super Admin session (via ACCESS_WORKER /api/access/me).
// - /api/baileys requires a verified owner session AND verifies brand ownership in BRAND_KV (no IDOR).
// - /internal/baileys/send rejects browser Origin/Referer and verifies HMAC_SECRET (aiSignature).
// - /internal/baileys/{incoming,auth-state,status} reject browser Origin/Referer and verify
//   the HKDF/HMAC-derived X-Bridge-Token (or valid HMAC signature).
// - Up to `clients_per_shard` (default 10) clients share ONE DO + Container named
//   `baileys-shard-{index}` so idle/shared cost stays minimal ($0 idle via destroy()).
// - Auth state is AES-GCM encrypted (HKDF-SHA256 from HMAC_SECRET) in DO storage only.
// - Incoming voice notes > 2 MiB are rejected cleanly; raw audio is dropped after AI ack.

import { readKvJson, requireSectionAuth, checkCsrf } from '../../shared/sectionRuntime.js';
import { AI_ACTIONS, readAiSignatureHeaders, signedAiHeaders, verifyAiRequest } from '../../shared/aiSignature.js';

const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const CLIENTS_PER_SHARD_DEFAULT = 10;
const MAX_CLIENTS_PER_SHARD = 50;
const MAX_SHARDS_DEFAULT = 100;
const MAX_SHARDS_CAP = 1000;
const SHARD_IDLE_MS = 20 * 60 * 1000;
const KEEPALIVE_MS = 10 * 60 * 1000;
const OUTGOING_MIN_DELAY_MS = 1500;
const OUTGOING_JITTER_MS = 1000;
const OUTGOING_MAX_ATTEMPTS = 5;
const INCOMING_MAX_ATTEMPTS = 5;
const MAX_OUTBOX_ITEMS = 200;
const BASE_RETRY_MS = 5000;

const enc = new TextEncoder();
const dec = new TextDecoder();

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

function cleanText(value, max = 200) {
  return String(value ?? '').trim().slice(0, max);
}

function hasBrowserOrigin(request) {
  return Boolean(request.headers.get('origin') || request.headers.get('referer'));
}

function shardObjectName(index) {
  const safe = Math.max(0, Math.trunc(Number(index) || 0));
  return `baileys-shard-${safe}`;
}

function registryStub(env) {
  return env.BAILEYS_REGISTRY.get(env.BAILEYS_REGISTRY.idFromName('global'));
}

function shardStub(env, index) {
  const id = env.BAILEYS_SHARD.idFromName(shardObjectName(index));
  return env.BAILEYS_SHARD.get(id, { locationHint: 'apac-se' });
}

function fnv1a(value) {
  let h = 0x811c9dc5;
  const s = String(value ?? '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

function computeOutgoingDelayMs(rand = Math.random()) {
  const r = Number.isFinite(rand) ? Math.min(1, Math.max(0, rand)) : 0;
  return OUTGOING_MIN_DELAY_MS + Math.min(OUTGOING_JITTER_MS, Math.floor(r * (OUTGOING_JITTER_MS + 1)));
}

function decodedBase64Bytes(base64) {
  const clean = String(base64 || '').replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : (clean.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(b64) {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function timingSafeEqualStr(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

async function hkdfKey(secret) {
  const raw = String(secret || '');
  if (raw.length < 32) throw new Error('hmac_secret_missing');
  const material = await crypto.subtle.importKey('raw', enc.encode(raw), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: enc.encode('socialagent-baileys-auth-v1'),
      info: enc.encode('auth_state'),
    },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encrypt(secret, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await hkdfKey(secret);
  const cipher = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    enc.encode(JSON.stringify(value)),
  );
  return `${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(cipher))}`;
}

async function decrypt(secret, value) {
  const parts = String(value || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const iv = base64ToBytes(parts[0]);
    const data = base64ToBytes(parts[1]);
    const key = await hkdfKey(secret);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
    return JSON.parse(dec.decode(plain));
  } catch {
    return null;
  }
}

async function deriveBridgeToken(secret) {
  const raw = String(secret || '');
  if (raw.length < 32) return '';
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(raw),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode('socialagent-baileys-bridge-token-v1'));
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyInternalCaller(request, env, rawBody, expectedAction = '') {
  if (hasBrowserOrigin(request)) {
    return { ok: false, response: json({ ok: false, error: 'browser_origin_forbidden' }, 403) };
  }
  const secret = String(env?.HMAC_SECRET || '');
  if (secret.length < 32) {
    return { ok: false, response: json({ ok: false, error: 'hmac_secret_missing' }, 503) };
  }

  // Path 1: Scoped bridge token from our own container.
  if (!expectedAction) {
    const suppliedToken = String(request.headers.get('x-bridge-token') || '').trim().toLowerCase();
    if (suppliedToken) {
      const expected = await deriveBridgeToken(secret);
      if (timingSafeEqualStr(expected, suppliedToken)) return { ok: true, mode: 'bridge_token' };
      return { ok: false, response: json({ ok: false, error: 'invalid_bridge_token' }, 401) };
    }
  }

  // Path 2: Standard platform HMAC signature (aiSignature).
  const sig = readAiSignatureHeaders(request);
  if (expectedAction && sig.action !== expectedAction) {
    return { ok: false, response: json({ ok: false, error: 'invalid_action' }, 401) };
  }
  const check = await verifyAiRequest(secret, {
    action: sig.action,
    brand: sig.brand,
    ts: sig.ts,
    signature: sig.signature,
    body: rawBody,
  });
  if (!check.ok) return { ok: false, response: json({ ok: false, error: check.error }, 401) };
  return { ok: true, mode: 'hmac', brand: sig.brand };
}

async function requireSuperAdmin(request, env, { write = false } = {}) {
  const auth = await requireSectionAuth(request, env, { write: false, clientScoped: true });
  if (!auth.ok) return { ok: false, response: auth.response };
  if (write) {
    const csrf = checkCsrf(request, env);
    if (csrf) return { ok: false, response: csrf };
  }
  const access = env?.ACCESS_WORKER;
  if (!access || typeof access.fetch !== 'function') {
    return { ok: false, response: json({ ok: false, error: 'access_worker_unavailable' }, 503) };
  }
  const headers = new Headers({ accept: 'application/json' });
  const authorization = request.headers.get('authorization');
  if (authorization) headers.set('authorization', authorization);
  const cookie = request.headers.get('cookie');
  if (cookie) headers.set('cookie', cookie);
  try {
    const res = await access.fetch(new Request('https://accessmaintainworker/api/access/me', { headers }));
    if (res.status === 401) return { ok: false, response: json({ ok: false, error: 'unauthorized' }, 401) };
    if (!res.ok) return { ok: false, response: json({ ok: false, error: 'forbidden' }, 403) };
    const data = await res.json().catch(() => null);
    const isSuper = data?.ok === true
      && (data?.role?.role === 'super_admin' || data?.role?.is_super_admin === true);
    if (!isSuper) {
      return { ok: false, response: json({ ok: false, error: 'super_admin_required' }, 403) };
    }
    return { ok: true, auth, email: data.email || auth.email };
  } catch {
    return { ok: false, response: json({ ok: false, error: 'access_check_failed' }, 503) };
  }
}

async function resolveOwnedBrand(env, auth, { brandId = '', brandCode = '' } = {}) {
  const kv = env?.BRAND_KV;
  if (!kv?.get) return null;
  const owner = String(auth?.clientId || '').trim().toLowerCase();
  if (!owner) return null;

  const tryId = cleanText(brandId, 80);
  const tryCode = cleanText(brandCode, 80);

  if (tryId) {
    const rec = await readKvJson(kv, `brand:${owner}:${tryId}`, null);
    if (rec && String(rec.client_id || owner).toLowerCase() === owner) {
      const code = cleanText(rec.brand_unique_code || rec.code || tryCode || tryId, 80);
      return { brandCode: code, brandId: tryId, clientId: owner };
    }
  }

  if (tryCode) {
    // Direct check if caller passed brand_id in brand_code field (common legacy UI shape).
    const byOwnerKey = await readKvJson(kv, `brand:${owner}:${tryCode}`, null);
    if (byOwnerKey && String(byOwnerKey.client_id || owner).toLowerCase() === owner) {
      const code = cleanText(byOwnerKey.brand_unique_code || byOwnerKey.code || tryCode, 80);
      return { brandCode: code, brandId: cleanText(byOwnerKey.id || byOwnerKey.brand_id || tryCode, 80), clientId: owner };
    }
    // Canonical brand_unique_code lookup with strict owner check.
    const byCode = await readKvJson(kv, `brand:${tryCode}`, null);
    if (byCode && typeof byCode === 'object') {
      const recOwner = String(byCode.client_id || '').trim().toLowerCase();
      if (recOwner && recOwner === owner) {
        return {
          brandCode: cleanText(byCode.brand_unique_code || tryCode, 80),
          brandId: cleanText(byCode.brand_id || byCode.id || '', 80),
          clientId: owner,
        };
      }
      if (recOwner && recOwner !== owner) return { forbidden: true };
    }
  }

  return null;
}

function defaultRegistryState(env = {}) {
  const perShard = Math.max(
    1,
    Math.min(MAX_CLIENTS_PER_SHARD, Number(env?.BAILEYS_CLIENTS_PER_SHARD) || CLIENTS_PER_SHARD_DEFAULT),
  );
  const maxShards = Math.max(
    1,
    Math.min(MAX_SHARDS_CAP, Number(env?.BAILEYS_MAX_SHARDS) || MAX_SHARDS_DEFAULT),
  );
  return {
    enabled: false,
    clients_per_shard: perShard,
    max_shards: maxShards,
    assignments: {},
    shards: {},
    updated_at: '',
  };
}

function rebuildShardCounts(state) {
  const counts = {};
  for (const [, idx] of Object.entries(state.assignments || {})) {
    const n = Math.max(0, Math.trunc(Number(idx) || 0));
    counts[n] = (counts[n] || 0) + 1;
  }
  const shards = {};
  for (const [idxStr, count] of Object.entries(counts)) {
    const idx = Number(idxStr);
    const prev = state.shards?.[idx] || {};
    shards[idx] = {
      index: idx,
      name: shardObjectName(idx),
      active_clients: count,
      last_assigned_at: prev.last_assigned_at || '',
    };
  }
  state.shards = shards;
  return state;
}

function buildRegistryView(state) {
  const shards = Object.values(state.shards || {}).sort((a, b) => a.index - b.index);
  return {
    ok: true,
    enabled: state.enabled === true,
    clients_per_shard: state.clients_per_shard,
    max_shards: state.max_shards,
    total_clients: Object.keys(state.assignments || {}).length,
    active_shards: shards.length,
    assignments: state.assignments || {},
    shards,
    updated_at: state.updated_at || '',
  };
}

// ---------------------------------------------------------------------------
// Global shard registry Durable Object (single 'global' instance)
// ---------------------------------------------------------------------------

export class BaileysRegistry {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async state() {
    const stored = await this.ctx.storage.get('state');
    if (!stored || typeof stored !== 'object') return defaultRegistryState(this.env);
    return {
      ...defaultRegistryState(this.env),
      ...stored,
      assignments: stored.assignments && typeof stored.assignments === 'object' ? { ...stored.assignments } : {},
      shards: stored.shards && typeof stored.shards === 'object' ? { ...stored.shards } : {},
    };
  }

  async fetch(request) {
    const method = request.method.toUpperCase();
    if (method === 'GET') return json(buildRegistryView(await this.state()));
    if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

    const body = await request.json().catch(() => ({}));
    const current = await this.state();

    if (body.action === 'settings') {
      if (typeof body.enabled === 'boolean') current.enabled = body.enabled;
      if (body.clients_per_shard !== undefined) {
        current.clients_per_shard = Math.max(
          1,
          Math.min(MAX_CLIENTS_PER_SHARD, Math.trunc(Number(body.clients_per_shard) || CLIENTS_PER_SHARD_DEFAULT)),
        );
      }
      if (body.max_shards !== undefined) {
        current.max_shards = Math.max(
          1,
          Math.min(MAX_SHARDS_CAP, Math.trunc(Number(body.max_shards) || MAX_SHARDS_DEFAULT)),
        );
      }
      current.updated_at = new Date().toISOString();
      rebuildShardCounts(current);
      await this.ctx.storage.put('state', current);
      return json(buildRegistryView(current));
    }

    if (body.action === 'assign') {
      const brand = cleanText(body.brand_code, 80);
      if (!brand) return json({ ok: false, error: 'brand_code_required' }, 400);
      if (!current.enabled) return json({ ok: false, error: 'baileys_disabled' }, 409);

      // Fixed falsy check: shard index 0 is valid!
      if (Object.prototype.hasOwnProperty.call(current.assignments, brand)) {
        const existing = Number(current.assignments[brand]);
        return json({ ok: true, shard: existing, shard_name: shardObjectName(existing), reused: true });
      }

      const maxTotal = current.max_shards * current.clients_per_shard;
      if (Object.keys(current.assignments).length >= maxTotal) {
        return json({ ok: false, error: 'shard_capacity_reached' }, 409);
      }

      const countUsed = (idx) => {
        let used = 0;
        for (const v of Object.values(current.assignments)) {
          if (Number(v) === idx) used += 1;
        }
        return used;
      };

      // Pack sequentially into the lowest shard with free capacity first so we don't
      // wake extra $7.21/mo containers until existing shards reach `clients_per_shard`.
      let chosen = -1;
      for (let i = 0; i < current.max_shards; i += 1) {
        if (countUsed(i) < current.clients_per_shard) {
          chosen = i;
          break;
        }
      }
      if (chosen < 0) return json({ ok: false, error: 'shard_capacity_reached' }, 409);

      current.assignments[brand] = chosen;
      rebuildShardCounts(current);
      if (current.shards[chosen]) current.shards[chosen].last_assigned_at = new Date().toISOString();
      current.updated_at = new Date().toISOString();
      await this.ctx.storage.put('state', current);
      return json({ ok: true, shard: chosen, shard_name: shardObjectName(chosen), reused: false });
    }

    if (body.action === 'lookup') {
      const brand = cleanText(body.brand_code, 80);
      if (!brand || !Object.prototype.hasOwnProperty.call(current.assignments, brand)) {
        return json({ ok: false, error: 'brand_not_assigned' }, 404);
      }
      const idx = Number(current.assignments[brand]);
      return json({ ok: true, shard: idx, shard_name: shardObjectName(idx) });
    }

    if (body.action === 'release') {
      const brand = cleanText(body.brand_code, 80);
      if (!brand) return json({ ok: false, error: 'brand_code_required' }, 400);
      const had = Object.prototype.hasOwnProperty.call(current.assignments, brand);
      const previous = had ? Number(current.assignments[brand]) : null;
      delete current.assignments[brand];
      rebuildShardCounts(current);
      current.updated_at = new Date().toISOString();
      await this.ctx.storage.put('state', current);
      return json({ ok: true, released: had, previous_shard: previous, ...buildRegistryView(current) });
    }

    if (body.action === 'release_shard') {
      const idx = Math.trunc(Number(body.shard_index));
      if (!Number.isFinite(idx) || idx < 0) return json({ ok: false, error: 'invalid_shard_index' }, 400);
      let removed = 0;
      for (const [brand, assigned] of Object.entries(current.assignments)) {
        if (Number(assigned) === idx) {
          delete current.assignments[brand];
          removed += 1;
        }
      }
      rebuildShardCounts(current);
      current.updated_at = new Date().toISOString();
      await this.ctx.storage.put('state', current);
      return json({ ok: true, removed, ...buildRegistryView(current) });
    }

    if (body.action === 'reconcile') {
      rebuildShardCounts(current);
      current.updated_at = new Date().toISOString();
      await this.ctx.storage.put('state', current);
      return json(buildRegistryView(current));
    }

    return json({ ok: false, error: 'unknown_action' }, 400);
  }
}

// ---------------------------------------------------------------------------
// Shared shard Durable Object (up to `clients_per_shard` clients per container)
// ---------------------------------------------------------------------------

export class BaileysShardObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async state() {
    const stored = await this.ctx.storage.get('state');
    if (!stored || typeof stored !== 'object') {
      return {
        clients: {},
        outbox: [],
        incoming_outbox: [],
        recipient_last_at: {},
        container_running: false,
        updated_at: '',
      };
    }
    return {
      clients: stored.clients && typeof stored.clients === 'object' ? stored.clients : {},
      outbox: Array.isArray(stored.outbox) ? stored.outbox : [],
      incoming_outbox: Array.isArray(stored.incoming_outbox) ? stored.incoming_outbox : [],
      recipient_last_at: stored.recipient_last_at && typeof stored.recipient_last_at === 'object' ? stored.recipient_last_at : {},
      container_running: stored.container_running === true,
      updated_at: stored.updated_at || '',
    };
  }

  async saveState(state) {
    state.updated_at = new Date().toISOString();
    await this.ctx.storage.put('state', state);
  }

  async scheduleAlarm(state) {
    const now = Date.now();
    const candidates = [];
    for (const item of state.outbox) {
      if (Number.isFinite(item?.not_before)) candidates.push(item.not_before);
    }
    for (const item of state.incoming_outbox) {
      if (Number.isFinite(item?.not_before)) candidates.push(item.not_before);
    }
    if (candidates.length > 0) {
      const nextDue = Math.min(...candidates);
      const target = Math.max(now + 250, Math.min(nextDue, now + KEEPALIVE_MS));
      await this.ctx.storage.setAlarm(target);
      return target;
    }
    if (Object.keys(state.clients).length > 0) {
      const target = now + KEEPALIVE_MS;
      await this.ctx.storage.setAlarm(target);
      return target;
    }
    return 0;
  }

  async startContainerIfNeeded(state) {
    if (this.ctx.container) {
      try { this.ctx.container.start?.(); } catch { /* already running or unavailable in unit tests */ }
      try { this.ctx.container.setInactivityTimeout?.(SHARD_IDLE_MS); } catch { /* noop */ }
    }
    state.container_running = true;
  }

  async destroyContainer(state) {
    if (this.ctx.container) {
      try { await this.ctx.container.destroy?.(); } catch { /* noop */ }
    }
    state.container_running = false;
  }

  async containerFetch(path, body, method = 'POST') {
    if (!this.ctx.container?.fetch) return null;
    const token = await deriveBridgeToken(this.env?.HMAC_SECRET || '');
    const headers = { 'content-type': 'application/json' };
    if (token) headers['x-bridge-token'] = token;
    return this.ctx.container.fetch(`https://container${path}`, {
      method,
      headers,
      body: method === 'GET' ? undefined : JSON.stringify(body || {}),
    });
  }

  async saveAuthState(brand, authState) {
    const secret = String(this.env?.HMAC_SECRET || '');
    if (secret.length < 32) return { ok: false, error: 'hmac_secret_missing' };
    const encrypted = await encrypt(secret, authState);
    await this.ctx.storage.put(`auth:${brand}`, encrypted);
    return { ok: true };
  }

  async loadAuthState(brand) {
    const secret = String(this.env?.HMAC_SECRET || '');
    if (secret.length < 32) return null;
    const encrypted = await this.ctx.storage.get(`auth:${brand}`);
    if (!encrypted) return null;
    return decrypt(secret, encrypted);
  }

  async flushOutgoing(state, now = Date.now()) {
    if (!state.outbox.length) return { sent: 0, deferred: 0, dropped: 0 };
    const remaining = [];
    let sent = 0;
    let deferred = 0;
    let dropped = 0;

    for (const item of state.outbox) {
      if (!item || !item.brand || !item.to || !item.message) {
        dropped += 1;
        continue;
      }
      if ((item.not_before || 0) > now) {
        remaining.push(item);
        deferred += 1;
        continue;
      }
      try {
        const res = await this.containerFetch('/send', {
          brand: item.brand,
          to: item.to,
          message: item.message,
          id: item.id,
        });
        if (res && res.ok) {
          sent += 1;
          state.recipient_last_at[`${item.brand}:${item.to}`] = now;
          continue;
        }
        const status = res ? res.status : 0;
        if (status === 400 || status === 404) {
          dropped += 1;
          continue;
        }
      } catch {
        // Fall through to retry scheduling.
      }
      const attempts = (Number(item.attempts) || 0) + 1;
      if (attempts >= OUTGOING_MAX_ATTEMPTS) {
        dropped += 1;
        continue;
      }
      remaining.push({
        ...item,
        attempts,
        not_before: now + BASE_RETRY_MS * Math.pow(2, attempts - 1),
      });
      deferred += 1;
    }

    state.outbox = remaining.slice(-MAX_OUTBOX_ITEMS);
    return { sent, deferred, dropped };
  }

  async forwardIncomingToAi(item) {
    const ai = this.env?.AI_WORKER;
    const secret = String(this.env?.HMAC_SECRET || '');
    if (!ai || typeof ai.fetch !== 'function' || secret.length < 32) {
      return { ok: false, retryable: true, error: 'ai_worker_unavailable' };
    }
    const payload = {
      brand: item.brand,
      channel: 'whatsapp_baileys',
      sender_id: item.sender_id,
      conversation_id: item.conversation_id || item.sender_id,
      text: item.text || '',
      audio_base64: item.audio_base64 || '',
      message_id: item.id || '',
    };
    const body = JSON.stringify(payload);
    const headers = await signedAiHeaders(secret, {
      action: AI_ACTIONS.SOCIAL_INGEST,
      brand: item.brand,
      body,
    });
    try {
      const res = await ai.fetch(new Request('https://socialagent-ai-worker/internal/ai/social/ingest', {
        method: 'POST',
        headers,
        body,
      }));
      if (res.ok) return { ok: true };
      const retryable = res.status >= 500 || res.status === 429;
      return { ok: false, retryable, status: res.status };
    } catch {
      return { ok: false, retryable: true, error: 'network_error' };
    }
  }

  async flushIncoming(state, now = Date.now()) {
    if (!state.incoming_outbox.length) return { forwarded: 0, deferred: 0, dropped: 0 };
    const remaining = [];
    let forwarded = 0;
    let deferred = 0;
    let dropped = 0;

    for (const item of state.incoming_outbox) {
      if (!item || !item.brand || !item.sender_id) {
        dropped += 1;
        continue;
      }
      if ((item.not_before || 0) > now) {
        remaining.push(item);
        deferred += 1;
        continue;
      }
      const result = await this.forwardIncomingToAi(item);
      if (result.ok) {
        // Permanently drop raw audio & payload once AI worker accepts it.
        forwarded += 1;
        continue;
      }
      if (!result.retryable) {
        dropped += 1;
        continue;
      }
      const attempts = (Number(item.attempts) || 0) + 1;
      if (attempts >= INCOMING_MAX_ATTEMPTS) {
        dropped += 1;
        continue;
      }
      remaining.push({
        ...item,
        attempts,
        not_before: now + BASE_RETRY_MS * Math.pow(2, attempts - 1),
      });
      deferred += 1;
    }

    state.incoming_outbox = remaining.slice(-MAX_OUTBOX_ITEMS);
    return { forwarded, deferred, dropped };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const state = await this.state();

    if (method === 'GET') {
      const scope = url.searchParams.get('scope');
      const brand = cleanText(url.searchParams.get('brand_code'), 80);
      if (scope === 'admin') {
        return json({
          ok: true,
          active_count: Object.keys(state.clients).length,
          container_running: state.container_running,
          outbox_pending: state.outbox.length,
          incoming_pending: state.incoming_outbox.length,
          clients: state.clients,
          updated_at: state.updated_at,
        });
      }
      if (!brand) return json({ ok: false, error: 'brand_code_required' }, 400);
      const client = state.clients[brand] || null;
      return json({
        ok: true,
        brand_code: brand,
        status: client?.status || 'disconnected',
        qr: client?.qr || '',
        phone: client?.phone || '',
        last_error: client?.last_error || '',
        updated_at: client?.updated_at || '',
        pending_outgoing: state.outbox.filter((x) => x.brand === brand).length,
      });
    }

    if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => ({}));
    const action = cleanText(body.action, 40);

    if (action === 'destroy_shard') {
      const wipeAuth = body.wipe_auth === true;
      await this.destroyContainer(state);
      if (wipeAuth) {
        for (const brand of Object.keys(state.clients)) {
          await this.ctx.storage.delete(`auth:${brand}`);
        }
        state.clients = {};
        state.outbox = [];
      } else {
        for (const brand of Object.keys(state.clients)) {
          state.clients[brand] = {
            ...state.clients[brand],
            status: 'stopped',
            qr: '',
            updated_at: new Date().toISOString(),
          };
        }
      }
      await this.saveState(state);
      return json({ ok: true, destroyed: true, wipe_auth: wipeAuth, active_count: Object.keys(state.clients).length });
    }

    const brand = cleanText(body.brand_code || body.brand, 80);
    if (!brand) return json({ ok: false, error: 'brand_code_required' }, 400);

    if (action === 'connect') {
      const prevCount = Object.keys(state.clients).length;
      state.clients[brand] = {
        ...(state.clients[brand] || {}),
        status: state.clients[brand]?.status === 'connected' ? 'connected' : 'connecting',
        updated_at: new Date().toISOString(),
      };
      if (prevCount === 0 || !state.container_running) {
        await this.startContainerIfNeeded(state);
      } else {
        try { this.ctx.container?.setInactivityTimeout?.(SHARD_IDLE_MS); } catch { /* noop */ }
      }
      await this.saveState(state);
      await this.scheduleAlarm(state);

      const savedAuth = await this.loadAuthState(brand);
      const res = await this.containerFetch('/connect', {
        brand,
        shard_index: body.shard_index,
        auth_state: savedAuth || null,
        callback_url: cleanText(body.callback_url, 300),
      }).catch(() => null);
      const containerData = res ? await res.json().catch(() => null) : null;
      if (containerData && typeof containerData === 'object') {
        state.clients[brand] = {
          ...state.clients[brand],
          status: cleanText(containerData.status || state.clients[brand].status, 40),
          qr: typeof containerData.qr === 'string' ? containerData.qr : (state.clients[brand].qr || ''),
          phone: cleanText(containerData.phone || state.clients[brand].phone || '', 40),
          updated_at: new Date().toISOString(),
        };
        await this.saveState(state);
      }
      return json({
        ok: true,
        brand_code: brand,
        status: state.clients[brand].status,
        qr: state.clients[brand].qr || '',
        phone: state.clients[brand].phone || '',
        active_count: Object.keys(state.clients).length,
      });
    }

    if (action === 'disconnect') {
      await this.containerFetch('/disconnect', { brand }).catch(() => null);
      delete state.clients[brand];
      state.outbox = state.outbox.filter((item) => item.brand !== brand);
      await this.ctx.storage.delete(`auth:${brand}`);
      if (Object.keys(state.clients).length === 0) {
        await this.destroyContainer(state);
      }
      await this.saveState(state);
      await this.scheduleAlarm(state);
      return json({
        ok: true,
        brand_code: brand,
        status: 'disconnected',
        active_count: Object.keys(state.clients).length,
        container_running: state.container_running,
      });
    }

    if (action === 'send') {
      const to = cleanText(body.to, 120);
      const message = cleanText(body.message, 4000);
      if (!to || !message) return json({ ok: false, error: 'to_and_message_required' }, 400);
      const now = Date.now();
      const recipientKey = `${brand}:${to}`;
      const lastAt = Number(state.recipient_last_at[recipientKey]) || 0;
      const delay = computeOutgoingDelayMs();
      const notBefore = Math.max(now + delay, lastAt + delay);
      const entry = {
        id: cleanText(body.id, 80) || crypto.randomUUID(),
        brand,
        to,
        message,
        attempts: 0,
        not_before: notBefore,
        created_at: new Date(now).toISOString(),
      };
      state.outbox.push(entry);
      if (state.outbox.length > MAX_OUTBOX_ITEMS) state.outbox = state.outbox.slice(-MAX_OUTBOX_ITEMS);
      // Mark scheduled time so burst sends to the same recipient serialize with jitter.
      state.recipient_last_at[recipientKey] = notBefore;

      let flushed = { sent: 0, deferred: 1, dropped: 0 };
      if (body.flush_now === true) {
        entry.not_before = now;
        flushed = await this.flushOutgoing(state, now);
      }
      await this.saveState(state);
      await this.scheduleAlarm(state);
      return json({ ok: true, queued: true, id: entry.id, not_before: entry.not_before, delay_ms: delay, flushed });
    }

    if (action === 'incoming') {
      const senderId = cleanText(body.sender_id || body.from, 120);
      const msgText = cleanText(body.text, 4000);
      const audioBase64 = String(body.audio_base64 || '').trim();
      if (!senderId || (!msgText && !audioBase64)) {
        return json({ ok: false, error: 'empty_incoming_message' }, 400);
      }
      if (audioBase64 && decodedBase64Bytes(audioBase64) > MAX_VOICE_BYTES) {
        return json({ ok: false, error: 'voice_too_large', max_bytes: MAX_VOICE_BYTES }, 413);
      }
      const now = Date.now();
      const entry = {
        id: cleanText(body.message_id || body.id, 80) || crypto.randomUUID(),
        brand,
        sender_id: senderId,
        conversation_id: cleanText(body.conversation_id || senderId, 120),
        text: msgText,
        audio_base64: audioBase64,
        attempts: 0,
        not_before: now,
        created_at: new Date(now).toISOString(),
      };
      state.incoming_outbox.push(entry);
      if (state.incoming_outbox.length > MAX_OUTBOX_ITEMS) {
        state.incoming_outbox = state.incoming_outbox.slice(-MAX_OUTBOX_ITEMS);
      }
      const flushed = await this.flushIncoming(state, now);
      await this.saveState(state);
      await this.scheduleAlarm(state);
      return json({ ok: true, accepted: true, id: entry.id, flushed });
    }

    if (action === 'auth_save') {
      if (!body.auth_state || typeof body.auth_state !== 'object') {
        return json({ ok: false, error: 'auth_state_required' }, 400);
      }
      const saved = await this.saveAuthState(brand, body.auth_state);
      if (!saved.ok) return json(saved, 503);
      return json({ ok: true, stored: true });
    }

    if (action === 'auth_load') {
      const authState = await this.loadAuthState(brand);
      return json({ ok: true, auth_state: authState || null });
    }

    if (action === 'status_update') {
      const nextStatus = cleanText(body.status, 40) || 'connecting';
      if (nextStatus === 'logged_out') {
        delete state.clients[brand];
        await this.ctx.storage.delete(`auth:${brand}`);
        if (Object.keys(state.clients).length === 0) await this.destroyContainer(state);
      } else {
        state.clients[brand] = {
          ...(state.clients[brand] || {}),
          status: nextStatus,
          qr: typeof body.qr === 'string' ? body.qr : (nextStatus === 'connected' ? '' : (state.clients[brand]?.qr || '')),
          phone: cleanText(body.phone || state.clients[brand]?.phone || '', 40),
          last_error: cleanText(body.last_error || '', 240),
          updated_at: new Date().toISOString(),
        };
      }
      await this.saveState(state);
      await this.scheduleAlarm(state);
      return json({ ok: true, status: nextStatus });
    }

    return json({ ok: false, error: 'unknown_action' }, 400);
  }

  async alarm() {
    const state = await this.state();
    const now = Date.now();
    await this.flushOutgoing(state, now);
    await this.flushIncoming(state, now);

    if (Object.keys(state.clients).length > 0 && state.container_running) {
      await this.containerFetch('/health', null, 'GET').catch(() => null);
    }

    await this.saveState(state);
    await this.scheduleAlarm(state);
  }
}

// ---------------------------------------------------------------------------
// Public & internal HTTP router
// ---------------------------------------------------------------------------

async function handleAdmin(request, env) {
  const method = request.method.toUpperCase();
  const guard = await requireSuperAdmin(request, env, { write: method !== 'GET' });
  if (!guard.ok) return guard.response;

  const registry = registryStub(env);

  if (method === 'GET') {
    const regRes = await registry.fetch(new Request('https://registry', { method: 'GET' }));
    const reg = await regRes.json().catch(() => ({ ok: false }));
    const shardDetails = [];
    for (const entry of Array.isArray(reg.shards) ? reg.shards : []) {
      try {
        const res = await shardStub(env, entry.index).fetch(new Request('https://shard?scope=admin', { method: 'GET' }));
        const detail = await res.json().catch(() => ({}));
        shardDetails.push({ ...entry, ...detail });
      } catch {
        shardDetails.push({ ...entry, unreachable: true });
      }
    }
    return json({ ...reg, shards: shardDetails });
  }

  if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  const body = await request.json().catch(() => ({}));
  const action = cleanText(body.action, 40);

  if (action === 'settings' || action === 'reconcile') {
    return registry.fetch(new Request('https://registry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
  }

  if (action === 'destroy_shard') {
    const shardIndex = Math.trunc(Number(body.shard_index));
    if (!Number.isFinite(shardIndex) || shardIndex < 0) {
      return json({ ok: false, error: 'invalid_shard_index' }, 400);
    }
    const destroyRes = await shardStub(env, shardIndex).fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'destroy_shard', wipe_auth: body.wipe_auth === true }),
    }));
    const destroyData = await destroyRes.json().catch(() => ({}));
    if (body.wipe_auth === true) {
      await registry.fetch(new Request('https://registry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'release_shard', shard_index: shardIndex }),
      }));
    }
    return json({ ok: destroyRes.ok, shard_index: shardIndex, ...destroyData }, destroyRes.status);
  }

  return json({ ok: false, error: 'unknown_action' }, 400);
}

async function handleClientRoute(request, env, url) {
  const method = request.method.toUpperCase();
  const isWrite = method !== 'GET';
  const auth = await requireSectionAuth(request, env, { write: isWrite, clientScoped: true });
  if (!auth.ok) return auth.response;

  const body = isWrite ? await request.json().catch(() => ({})) : {};
  const owned = await resolveOwnedBrand(env, auth, {
    brandId: url.searchParams.get('brand_id') || body.brand_id || '',
    brandCode: url.searchParams.get('brand_code') || body.brand_code || '',
  });
  if (owned?.forbidden) {
    return json({ ok: false, error: 'cross_tenant_denied', message: 'This brand belongs to another client.' }, 403);
  }
  if (!owned?.brandCode) {
    return json({ ok: false, error: 'brand_not_found', message: 'Brand not found for this account.' }, 404);
  }

  const brand = owned.brandCode;
  const registry = registryStub(env);

  if (method === 'GET') {
    const lookup = await registry.fetch(new Request('https://registry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'lookup', brand_code: brand }),
    }));
    if (lookup.status === 404) {
      const regState = await (await registry.fetch(new Request('https://registry', { method: 'GET' }))).json().catch(() => ({}));
      return json({
        ok: true,
        brand_code: brand,
        enabled: regState.enabled === true,
        status: 'disconnected',
        qr: '',
      });
    }
    const assigned = await lookup.json().catch(() => ({}));
    if (!lookup.ok) return json(assigned, lookup.status);
    const res = await shardStub(env, assigned.shard).fetch(
      new Request(`https://shard?brand_code=${encodeURIComponent(brand)}`, { method: 'GET' }),
    );
    const status = await res.json().catch(() => ({}));
    return json({ ...status, shard: assigned.shard, enabled: true }, res.status);
  }

  if (method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  const action = cleanText(body.action, 40);
  if (action !== 'connect' && action !== 'disconnect') {
    return json({ ok: false, error: 'unknown_action' }, 400);
  }

  if (action === 'connect') {
    const assignment = await registry.fetch(new Request('https://registry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'assign', brand_code: brand }),
    }));
    const assigned = await assignment.json().catch(() => ({}));
    if (!assignment.ok) return json(assigned, assignment.status);
    const callbackUrl = `${url.origin}/api/baileys/internal`;
    const res = await shardStub(env, assigned.shard).fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        action: 'connect',
        brand_code: brand,
        shard_index: assigned.shard,
        callback_url: callbackUrl,
      }),
    }));
    const data = await res.json().catch(() => ({}));
    return json({ ...data, shard: assigned.shard }, res.status);
  }

  // disconnect: release shard cleanly even if container already gone.
  const lookup = await registry.fetch(new Request('https://registry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'lookup', brand_code: brand }),
  }));
  if (lookup.ok) {
    const assigned = await lookup.json().catch(() => ({}));
    await shardStub(env, assigned.shard).fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'disconnect', brand_code: brand }),
    })).catch(() => null);
  }
  await registry.fetch(new Request('https://registry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'release', brand_code: brand }),
  }));
  return json({ ok: true, brand_code: brand, status: 'disconnected' });
}

async function handleInternal(request, env, path) {
  if (request.method.toUpperCase() !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);
  const rawBody = await request.text();
  const expectedAction = path === '/internal/baileys/send' ? 'baileys_send' : '';
  const auth = await verifyInternalCaller(request, env, rawBody, expectedAction);
  if (!auth.ok) return auth.response;

  let body = {};
  try { body = rawBody ? JSON.parse(rawBody) : {}; } catch { return json({ ok: false, error: 'invalid_json' }, 400); }
  const brand = cleanText(body.brand_code || body.brand || auth.brand, 80);
  if (!brand) return json({ ok: false, error: 'brand_code_required' }, 400);

  const registry = registryStub(env);
  const lookup = await registry.fetch(new Request('https://registry', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'lookup', brand_code: brand }),
  }));
  if (!lookup.ok) return json({ ok: false, error: 'brand_not_assigned' }, lookup.status);
  const assigned = await lookup.json().catch(() => ({}));
  const stub = shardStub(env, assigned.shard);

  if (path === '/internal/baileys/send') {
    return stub.fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, action: 'send', brand_code: brand }),
    }));
  }
  if (path === '/internal/baileys/incoming') {
    return stub.fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, action: 'incoming', brand_code: brand }),
    }));
  }
  if (path === '/internal/baileys/auth-state') {
    const mode = body.mode === 'load' ? 'auth_load' : 'auth_save';
    return stub.fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, action: mode, brand_code: brand }),
    }));
  }
  if (path === '/internal/baileys/status') {
    const res = await stub.fetch(new Request('https://shard', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, action: 'status_update', brand_code: brand }),
    }));
    if (body.status === 'logged_out') {
      await registry.fetch(new Request('https://registry', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'release', brand_code: brand }),
      }));
    }
    return res;
  }

  return json({ ok: false, error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/health' || path === '/api/baileys/health') {
      return json({ ok: true, service: 'baileys-bridge-worker' });
    }
    if (path === '/api/baileys/admin') {
      return handleAdmin(request, env);
    }
    if (path === '/api/baileys') {
      return handleClientRoute(request, env, url);
    }
    if (path.startsWith('/internal/baileys/')) {
      return handleInternal(request, env, path);
    }
    if (path.startsWith('/api/baileys/internal/')) {
      const mapped = `/internal/baileys/${path.slice('/api/baileys/internal/'.length)}`;
      if (mapped === '/internal/baileys/send') {
        return json({ ok: false, error: 'not_found' }, 404);
      }
      return handleInternal(request, env, mapped);
    }
    return json({ ok: false, error: 'not_found' }, 404);
  },
};

export {
  MAX_VOICE_BYTES,
  CLIENTS_PER_SHARD_DEFAULT,
  SHARD_IDLE_MS,
  KEEPALIVE_MS,
  OUTGOING_MIN_DELAY_MS,
  OUTGOING_JITTER_MS,
  shardObjectName,
  computeOutgoingDelayMs,
  decodedBase64Bytes,
  deriveBridgeToken,
  encrypt,
  decrypt,
};
