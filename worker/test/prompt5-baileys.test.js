import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import worker, {
  BaileysRegistry,
  BaileysShardObject,
  KEEPALIVE_MS,
  MAX_VOICE_BYTES,
  SHARD_IDLE_MS,
  computeOutgoingDelayMs,
  decrypt,
  deriveBridgeToken,
  encrypt,
  shardObjectName,
} from '../baileys-bridge-worker/src/index.js';
import { AI_ACTIONS, signedAiHeaders, verifyAiRequest, readAiSignatureHeaders } from '../shared/aiSignature.js';
import { normalizeChannel, sendSocialReply } from '../ai-worker/src/social-send.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const HMAC = 'unit-test-baileys-hmac-secret-minimum-32-chars';

function makeStorage() {
  const map = new Map();
  const alarms = [];
  return {
    map,
    alarms,
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async put(key, value) { map.set(key, structuredClone(value)); },
    async delete(key) { map.delete(key); },
    async setAlarm(ts) { alarms.push(ts); },
  };
}

function makeFakeContainer() {
  const calls = [];
  let starts = 0;
  let destroys = 0;
  let inactivity = 0;
  let nextSendStatus = 200;
  return {
    calls,
    get starts() { return starts; },
    get destroys() { return destroys; },
    get inactivity() { return inactivity; },
    setSendStatus(code) { nextSendStatus = code; },
    start() { starts += 1; },
    setInactivityTimeout(ms) { inactivity = ms; },
    async destroy() { destroys += 1; },
    async fetch(url, init = {}) {
      const parsedBody = init.body ? JSON.parse(init.body) : null;
      const headers = new Headers(init.headers || {});
      calls.push({ url, method: init.method || 'GET', body: parsedBody, bridgeToken: headers.get('x-bridge-token') });
      if (url.endsWith('/connect')) {
        return new Response(JSON.stringify({ ok: true, status: 'qr_pending', qr: 'data:image/png;base64,AAAA' }), { status: 200 });
      }
      if (url.endsWith('/send')) {
        return new Response(JSON.stringify({ ok: nextSendStatus === 200 }), { status: nextSendStatus });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    },
  };
}

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
  };
}

function makeEnv({ role = null, email = 'owner@example.com', clientId = 'client-a', kvSeed = {}, aiHandler = null } = {}) {
  const registryStorage = makeStorage();
  const registryObj = new BaileysRegistry({ storage: registryStorage }, {});
  const shards = new Map();
  const hintLog = [];

  const getShard = (name) => {
    if (!shards.has(name)) {
      const storage = makeStorage();
      const container = makeFakeContainer();
      const obj = new BaileysShardObject({ storage, container }, env);
      shards.set(name, { storage, container, obj });
    }
    return shards.get(name);
  };

  const env = {
    HMAC_SECRET: HMAC,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    BAILEYS_CLIENTS_PER_SHARD: '10',
    BAILEYS_MAX_SHARDS: '100',
    BRAND_KV: makeKv(kvSeed),
    AUTH_WORKER: {
      async fetch(req) {
        const auth = req.headers.get('authorization') || '';
        if (!auth.startsWith('Bearer valid-')) return new Response(JSON.stringify({ ok: false }), { status: 401 });
        return new Response(JSON.stringify({ ok: true, user: { email, client_id: clientId } }), { status: 200 });
      },
    },
    ACCESS_WORKER: {
      async fetch(req) {
        const auth = req.headers.get('authorization') || '';
        if (!auth.startsWith('Bearer valid-')) return new Response(JSON.stringify({ ok: false }), { status: 401 });
        return new Response(JSON.stringify({
          ok: true,
          email,
          client_id: clientId,
          role: role ? { role, is_super_admin: role === 'super_admin' } : null,
        }), { status: 200 });
      },
    },
    AI_WORKER: {
      async fetch(req) {
        if (aiHandler) return aiHandler(req);
        return new Response(JSON.stringify({ ok: true, queued: 1 }), { status: 200 });
      },
    },
    BAILEYS_REGISTRY: {
      idFromName(name) { return name; },
      get() { return registryObj; },
    },
    BAILEYS_SHARD: {
      idFromName(name) { return name; },
      get(id, opts) {
        hintLog.push({ id, opts });
        return getShard(id).obj;
      },
    },
    __shards: shards,
    __hintLog: hintLog,
    __registry: registryObj,
  };

  return env;
}

test('admin route enforces 401 unauth, 403 non-super-admin, and 200 super-admin', async () => {
  const unauthEnv = makeEnv({ role: null });
  const r401 = await worker.fetch(new Request('https://socialagent.site/api/baileys/admin'), unauthEnv);
  assert.equal(r401.status, 401);

  const userEnv = makeEnv({ role: 'sub_admin' });
  const r403 = await worker.fetch(new Request('https://socialagent.site/api/baileys/admin', {
    headers: { authorization: 'Bearer valid-sub' },
  }), userEnv);
  assert.equal(r403.status, 403);

  const superEnv = makeEnv({ role: 'super_admin' });
  const r200 = await worker.fetch(new Request('https://socialagent.site/api/baileys/admin', {
    headers: { authorization: 'Bearer valid-super' },
  }), superEnv);
  assert.equal(r200.status, 200);
  const data = await r200.json();
  assert.equal(data.enabled, false);
  assert.equal(data.clients_per_shard, 10);

  const toggle = await worker.fetch(new Request('https://socialagent.site/api/baileys/admin', {
    method: 'POST',
    headers: {
      authorization: 'Bearer valid-super',
      'content-type': 'application/json',
      'x-requested-with': 'sa-access',
    },
    body: JSON.stringify({ action: 'settings', enabled: true, clients_per_shard: 10, max_shards: 5 }),
  }), superEnv);
  assert.equal(toggle.status, 200);
  const toggled = await toggle.json();
  assert.equal(toggled.enabled, true);
  assert.equal(toggled.max_shards, 5);
});

test('customer route verifies brand ownership (blocks IDOR) and packs 10 clients into shard 0', async () => {
  const kvSeed = {
    'brand:client-a:brand-1': { client_id: 'client-a', brand_id: 'brand-1', brand_unique_code: '12-000001' },
    'brand:12-000001': { client_id: 'client-a', brand_id: 'brand-1', brand_unique_code: '12-000001' },
    'brand:12-000999': { client_id: 'client-b', brand_id: 'brand-b', brand_unique_code: '12-000999' },
  };
  const env = makeEnv({ role: 'super_admin', clientId: 'client-a', kvSeed });

  // Unauthenticated -> 401
  const noAuth = await worker.fetch(new Request('https://socialagent.site/api/baileys?brand_code=12-000001'), env);
  assert.equal(noAuth.status, 401);

  // Cross-tenant IDOR -> 403
  const idor = await worker.fetch(new Request('https://socialagent.site/api/baileys?brand_code=12-000999', {
    headers: { authorization: 'Bearer valid-a' },
  }), env);
  assert.equal(idor.status, 403);

  // Enable bridge via admin
  await worker.fetch(new Request('https://socialagent.site/api/baileys/admin', {
    method: 'POST',
    headers: { authorization: 'Bearer valid-super', 'content-type': 'application/json', 'x-requested-with': 'sa-access' },
    body: JSON.stringify({ action: 'settings', enabled: true, clients_per_shard: 10, max_shards: 2 }),
  }), env);

  // Owner connect succeeds and uses shared shard name `baileys-shard-0` + locationHint `apac-se`
  const conn = await worker.fetch(new Request('https://socialagent.site/api/baileys?brand_id=brand-1', {
    method: 'POST',
    headers: { authorization: 'Bearer valid-a', 'content-type': 'application/json', 'x-requested-with': 'sa-section' },
    body: JSON.stringify({ action: 'connect', brand_id: 'brand-1' }),
  }), env);
  assert.equal(conn.status, 200);
  const connData = await conn.json();
  assert.equal(connData.shard, 0);
  assert.equal(connData.qr, 'data:image/png;base64,AAAA');
  assert.equal(env.__hintLog[0].id, shardObjectName(0));
  assert.equal(env.__hintLog[0].opts.locationHint, 'apac-se');
});

test('BaileysRegistry packs 10 clients in shard 0, puts #11 in shard 1, fixes falsy 0, and cleans up on release', async () => {
  const storage = makeStorage();
  const registry = new BaileysRegistry({ storage }, {});
  await registry.fetch(new Request('https://reg', {
    method: 'POST',
    body: JSON.stringify({ action: 'settings', enabled: true, clients_per_shard: 10, max_shards: 2 }),
  }));

  for (let i = 1; i <= 10; i += 1) {
    const res = await registry.fetch(new Request('https://reg', {
      method: 'POST',
      body: JSON.stringify({ action: 'assign', brand_code: `B-${i}` }),
    }));
    const data = await res.json();
    assert.equal(data.shard, 0);
    assert.equal(data.shard_name, 'baileys-shard-0');
  }

  // Re-assigning brand in shard 0 must reuse shard 0 (not fail falsy check)
  const reuse = await (await registry.fetch(new Request('https://reg', {
    method: 'POST',
    body: JSON.stringify({ action: 'assign', brand_code: 'B-1' }),
  }))).json();
  assert.equal(reuse.shard, 0);
  assert.equal(reuse.reused, true);

  // Client #11 lands on shard 1
  const eleventh = await (await registry.fetch(new Request('https://reg', {
    method: 'POST',
    body: JSON.stringify({ action: 'assign', brand_code: 'B-11' }),
  }))).json();
  assert.equal(eleventh.shard, 1);

  // Release decrements shard count cleanly
  const released = await (await registry.fetch(new Request('https://reg', {
    method: 'POST',
    body: JSON.stringify({ action: 'release', brand_code: 'B-11' }),
  }))).json();
  assert.equal(released.total_clients, 10);
  assert.equal(released.active_shards, 1);

  // Fill shard 1 then confirm capacity cap 409
  for (let i = 11; i <= 20; i += 1) {
    const r = await registry.fetch(new Request('https://reg', {
      method: 'POST',
      body: JSON.stringify({ action: 'assign', brand_code: `B-${i}` }),
    }));
    assert.equal(r.status, 200);
  }
  const full = await registry.fetch(new Request('https://reg', {
    method: 'POST',
    body: JSON.stringify({ action: 'assign', brand_code: 'B-21' }),
  }));
  assert.equal(full.status, 409);
  assert.equal((await full.json()).error, 'shard_capacity_reached');
});

test('AES-GCM auth_state encrypt/decrypt round-trips and rejects tampered ciphertext', async () => {
  const sample = { creds: { me: { id: '8801700000000@s.whatsapp.net' } }, keys: { session: { a: 1 } } };
  const c1 = await encrypt(HMAC, sample);
  const c2 = await encrypt(HMAC, sample);
  assert.notEqual(c1, c2);
  assert.deepEqual(await decrypt(HMAC, c1), sample);
  const tampered = `${c1.slice(0, -3)}XYZ`;
  assert.equal(await decrypt(HMAC, tampered), null);
  assert.equal(await decrypt('other-valid-secret-that-is-32-chars-long', c1), null);
});

test('Shard container lifecycle (0->1 start + 20m idle + 10m alarm, 1->0 destroy + auth wipe)', async () => {
  const storage = makeStorage();
  const container = makeFakeContainer();
  const shard = new BaileysShardObject({ storage, container }, { HMAC_SECRET: HMAC });

  // Save encrypted auth_state first
  await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'auth_save', brand_code: '12-000001', auth_state: { creds: { ok: true } } }),
  }));
  assert.ok(storage.map.has('auth:12-000001'));
  assert.equal(String(storage.map.get('auth:12-000001')).includes('creds'), false);

  // 0 -> 1 starts container with 20m inactivity timeout and 10m keepalive alarm
  await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'connect', brand_code: '12-000001', shard_index: 0 }),
  }));
  assert.equal(container.starts, 1);
  assert.equal(container.inactivity, SHARD_IDLE_MS);
  assert.ok(storage.alarms.length >= 1);
  assert.ok(storage.alarms[0] >= Date.now() + KEEPALIVE_MS - 5000);

  // Admin destroy_shard with wipe_auth=false destroys container but keeps encrypted auth
  await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'destroy_shard', wipe_auth: false }),
  }));
  assert.equal(container.destroys, 1);
  assert.ok(storage.map.has('auth:12-000001'));

  // Disconnect on last client (1 -> 0) destroys container AND wipes auth
  await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'disconnect', brand_code: '12-000001' }),
  }));
  assert.equal(container.destroys, 2);
  assert.equal(storage.map.has('auth:12-000001'), false);
});

test('outgoing jitter queues within 1.5-2.5s and alarm drains to container/send with bridge token', async () => {
  assert.equal(computeOutgoingDelayMs(0), 1500);
  assert.equal(computeOutgoingDelayMs(1), 2500);
  const storage = makeStorage();
  const container = makeFakeContainer();
  const shard = new BaileysShardObject({ storage, container }, { HMAC_SECRET: HMAC });

  const q = await (await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'send', brand_code: '12-000001', to: '8801700000000@s.whatsapp.net', message: 'Hello!' }),
  }))).json();
  assert.equal(q.queued, true);
  assert.ok(q.delay_ms >= 1500 && q.delay_ms <= 2500);

  // Force due and run alarm()
  const state = await storage.get('state');
  state.outbox[0].not_before = Date.now() - 10;
  await storage.put('state', state);
  await shard.alarm();

  const sendCall = container.calls.find((c) => c.url.endsWith('/send'));
  assert.ok(sendCall);
  assert.equal(sendCall.body.message, 'Hello!');
  assert.equal(sendCall.bridgeToken, await deriveBridgeToken(HMAC));
  assert.equal((await storage.get('state')).outbox.length, 0);
});

test('incoming rejects >2 MiB voice, signs AI ingest with HMAC, retries transient 503, and drops audio after ack', async () => {
  let attempts = 0;
  let capturedHeaders = null;
  let capturedBody = '';
  const storage = makeStorage();
  const container = makeFakeContainer();
  const env = {
    HMAC_SECRET: HMAC,
    AI_WORKER: {
      async fetch(req) {
        attempts += 1;
        capturedHeaders = readAiSignatureHeaders(req);
        capturedBody = await req.text();
        if (attempts === 1) return new Response('busy', { status: 503 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  };
  const shard = new BaileysShardObject({ storage, container }, env);

  // > 2 MiB voice note rejected cleanly (413)
  const oversized = Buffer.alloc(MAX_VOICE_BYTES + 64, 1).toString('base64');
  const r413 = await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'incoming', brand_code: '12-000001', sender_id: '8801@s.whatsapp.net', audio_base64: oversized }),
  }));
  assert.equal(r413.status, 413);

  // First attempt fails (503) -> stays in incoming_outbox for retry
  const smallAudio = Buffer.from('tiny-voice').toString('base64');
  const r200 = await shard.fetch(new Request('https://shard', {
    method: 'POST',
    body: JSON.stringify({ action: 'incoming', brand_code: '12-000001', sender_id: '8801@s.whatsapp.net', audio_base64: smallAudio }),
  }));
  assert.equal(r200.status, 200);
  assert.equal((await storage.get('state')).incoming_outbox.length, 1);

  // Retry via alarm() -> succeeds, verifies HMAC signature, and permanently drops audio
  const st = await storage.get('state');
  st.incoming_outbox[0].not_before = Date.now() - 10;
  await storage.put('state', st);
  await shard.alarm();

  assert.equal(attempts, 2);
  const check = await verifyAiRequest(HMAC, { ...capturedHeaders, body: capturedBody });
  assert.equal(check.ok, true);
  assert.equal(JSON.parse(capturedBody).channel, 'whatsapp_baileys');
  assert.equal((await storage.get('state')).incoming_outbox.length, 0);
});

test('internal endpoints reject browser Origin and social-send delivers whatsapp_baileys via HMAC', async () => {
  const env = makeEnv({ role: 'super_admin' });
  const browserBlocked = await worker.fetch(new Request('https://socialagent.site/internal/baileys/send', {
    method: 'POST',
    headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
    body: JSON.stringify({ brand_code: '12-000001', to: '123', message: 'hi' }),
  }), env);
  assert.equal(browserBlocked.status, 403);

  // social-send normalizes baileys/whatsapp_baileys while keeping Cloud API dead
  assert.equal(normalizeChannel('whatsapp_baileys'), 'whatsapp_baileys');
  assert.equal(normalizeChannel('baileys'), 'whatsapp_baileys');
  assert.equal(normalizeChannel('whatsapp_cloud'), 'web');
  assert.equal(normalizeChannel('wa'), 'web');

  let received = null;
  const result = await sendSocialReply({
    HMAC_SECRET: HMAC,
    BAILEYS_BRIDGE_WORKER: {
      async fetch(req) {
        const raw = await req.text();
        const sig = readAiSignatureHeaders(req);
        const verified = await verifyAiRequest(HMAC, { ...sig, body: raw });
        received = { url: req.url, action: sig.action, verified: verified.ok, body: JSON.parse(raw) };
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  }, {
    channel: 'whatsapp_baileys',
    brandCode: '12-000001',
    recipient: '8801700000000@s.whatsapp.net',
    text: 'Order confirmed!',
  });
  assert.equal(result.ok, true);
  assert.equal(received.action, AI_ACTIONS.BAILEYS_SEND);
  assert.equal(received.verified, true);
  assert.equal(received.body.message, 'Order confirmed!');
});

test('config, container, and UI invariants match production Prompt 5 spec', async () => {
  const wrangler = await readFile(path.join(here, '..', 'baileys-bridge-worker/wrangler.toml'), 'utf8');
  assert.match(wrangler, /workers_dev\s*=\s*false/);
  assert.match(wrangler, /\[\[containers\]\]/);
  assert.match(wrangler, /instance_type\s*=\s*"basic"/);
  assert.doesNotMatch(wrangler, /\[containers\.constraints\]/);
  assert.match(wrangler, /eb698fbd3df04952beb3b36fd34164b3/);

  const container = await readFile(path.join(here, '..', 'baileys-bridge-worker/container/index.js'), 'utf8');
  assert.match(container, /@whiskeysockets\/baileys/);
  assert.match(container, /syncFullHistory:\s*false/);
  assert.match(container, /@g\.us/);
  assert.match(container, /fromMe/);
  assert.match(container, /MAX_VOICE_BYTES/);

  const adminUi = await readFile(path.join(here, '..', '..', 'src/components/payment-hub/SuperAdminPanel.jsx'), 'utf8');
  assert.match(adminUi, /WhatsApp \/ Baileys Manager/);
  assert.match(adminUi, /Force Destroy Shard/);

  const socialUi = await readFile(path.join(here, '..', '..', 'src/components/my-site/SocialCustomAgent.tsx'), 'utf8');
  assert.doesNotMatch(socialUi, /Coming Soon/);
  assert.match(socialUi, /Unofficial · Ban Risk/);
});
