const MAX_VOICE_BYTES = 2 * 1024 * 1024;
const CLIENTS_PER_SHARD_DEFAULT = 10;
const SHARD_IDLE_MS = 20 * 60 * 1000;
const KEEPALIVE_MS = 10 * 60 * 1000;

function json(data, status = 200) { return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } }); }
function text(value, max = 200) { return String(value || '').trim().slice(0, max); }
function shardName(brand, index) { return `${text(brand, 80)}:${Math.max(0, Number(index) || 0)}`; }
function registryStub(env) { return env.BAILEYS_REGISTRY.get(env.BAILEYS_REGISTRY.idFromName('global')); }
function hash(value) { let h = 0x811c9dc5; for (const c of String(value)) { h ^= c.charCodeAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h >>> 0; }
async function hkdfKey(secret) { const material = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), 'HKDF', false, ['deriveKey']); return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new TextEncoder().encode('socialagent-baileys-auth-v1'), info: new TextEncoder().encode('auth_state') }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']); }
async function encrypt(secret, value) { const iv = crypto.getRandomValues(new Uint8Array(12)); const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await hkdfKey(secret), new TextEncoder().encode(JSON.stringify(value))); return `${btoa(String.fromCharCode(...iv))}.${btoa(String.fromCharCode(...new Uint8Array(cipher)))}`; }
async function decrypt(secret, value) { const [iv64, data64] = String(value || '').split('.'); if (!iv64 || !data64) return null; try { const iv = Uint8Array.from(atob(iv64), c => c.charCodeAt(0)); const data = Uint8Array.from(atob(data64), c => c.charCodeAt(0)); const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, await hkdfKey(secret), data); return JSON.parse(new TextDecoder().decode(plain)); } catch { return null; } }

export class BaileysRegistry {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async state() { return (await this.ctx.storage.get('state')) || { enabled: false, clients_per_shard: CLIENTS_PER_SHARD_DEFAULT, max_shards: 100, assignments: {}, shards: {} }; }
  async fetch(request) {
    const url = new URL(request.url); const method = request.method.toUpperCase();
    if (method === 'GET') return json(await this.state());
    if (method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => ({})); const current = await this.state();
    if (body.action === 'settings') {
      current.enabled = body.enabled === true; current.clients_per_shard = Math.max(1, Math.min(100, Number(body.clients_per_shard) || CLIENTS_PER_SHARD_DEFAULT)); current.max_shards = Math.max(1, Math.min(1000, Number(body.max_shards) || 100));
    } else if (body.action === 'assign' && body.brand_code) {
      if (!current.enabled) return json({ error: 'baileys_disabled' }, 409);
      const brand = text(body.brand_code, 80); if (current.assignments[brand]) return json({ shard: current.assignments[brand] });
      let index = hash(brand) % current.max_shards; let used = Object.values(current.assignments).filter(v => v === index).length;
      while (used >= current.clients_per_shard && Object.keys(current.assignments).length < current.max_shards * current.clients_per_shard) { index = (index + 1) % current.max_shards; used = Object.values(current.assignments).filter(v => v === index).length; }
      if (used >= current.clients_per_shard) return json({ error: 'shard_capacity_reached' }, 409); current.assignments[brand] = index; current.shards[index] = { index, active_clients: used + 1 };
    } else if (body.action === 'release' && body.brand_code) { delete current.assignments[text(body.brand_code, 80)]; }
    await this.ctx.storage.put('state', current); return json(current);
  }
}

export class BaileysShardObject {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
  async state() { return (await this.ctx.storage.get('state')) || { clients: {}, outbox: [], qr: null }; }
  async setActive(brand, active) { const state = await this.state(); if (active) state.clients[brand] = { status: 'connecting', updated_at: new Date().toISOString() }; else delete state.clients[brand]; await this.ctx.storage.put('state', state); if (Object.keys(state.clients).length) { this.ctx.container.start(); this.ctx.container.setInactivityTimeout(SHARD_IDLE_MS); this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS); } else this.ctx.container.destroy(); return state; }
  async fetch(request) {
    const url = new URL(request.url); const method = request.method.toUpperCase(); const state = await this.state();
    if (method === 'GET') return json({ ...state, active_count: Object.keys(state.clients).length });
    if (method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const body = await request.json().catch(() => ({})); const brand = text(body.brand_code, 80);
    if (!brand) return json({ error: 'brand_code_required' }, 400);
    if (body.action === 'connect') { const next = await this.setActive(brand, true); const response = await this.ctx.container.fetch('https://container/connect', { method: 'POST', body: JSON.stringify({ brand }) }).catch(() => null); return json({ ok: true, state: next, qr: response ? await response.json().catch(() => null) : null }); }
    if (body.action === 'disconnect') { const next = await this.setActive(brand, false); await this.ctx.storage.delete(`auth:${brand}`); return json({ ok: true, state: next }); }
    if (body.action === 'send') { const message = text(body.message, 4000); if (!message) return json({ error: 'message_required' }, 400); const delay = 1500 + Math.floor(Math.random() * 1001); state.outbox.push({ brand, to: text(body.to, 120), message, not_before: Date.now() + delay }); await this.ctx.storage.put('state', state); return json({ ok: true, queued: true }); }
    return json({ error: 'unknown_action' }, 400);
  }
  async alarm() { const state = await this.state(); if (!Object.keys(state.clients).length) return; await this.ctx.container.fetch('https://container/health').catch(() => null); this.ctx.storage.setAlarm(Date.now() + KEEPALIVE_MS); }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url); const registry = registryStub(env);
    if (url.pathname === '/admin') return registry.fetch(request);
    const brand = text(url.searchParams.get('brand_code'), 80); if (!brand) return json({ error: 'brand_code_required' }, 400);
    const assignment = await registry.fetch(new Request('https://registry', { method: 'POST', body: JSON.stringify({ action: 'assign', brand_code: brand }), headers: { 'content-type': 'application/json' } }));
    const assigned = await assignment.json(); if (!assignment.ok) return json(assigned, assignment.status);
    const id = env.BAILEYS_SHARD.idFromName(shardName(brand, assigned.shard || 0));
    return env.BAILEYS_SHARD.get(id, { locationHint: 'apac-se' }).fetch(request);
  },
};

export { MAX_VOICE_BYTES, encrypt, decrypt };
