import test from 'node:test';
import assert from 'node:assert/strict';

import { toMiddleCourierConfig } from '../shared/sectionPay.js';
import { buildCourierRequest } from '../middle-worker/src/courier.js';
import { replyForBrand, resolveBrandContext } from '../ai-worker/src/index.js';
import { signedAiHeaders } from '../shared/aiSignature.js';
import aiWorker from '../ai-worker/src/index.js';

const BASE_PARCEL = {
  order_id: 'INV-P0-1',
  recipient_name: 'Karim Rahman',
  recipient_phone: '01700000000',
  recipient_address: 'Dhanmondi, Dhaka',
  cod_amount: 950,
};

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true };
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Courier config sync (UI payload -> BRAND_KV courier:{brand_unique_code})
// ---------------------------------------------------------------------------

test('toMiddleCourierConfig normalizes Steadfast, Pathao, and RedX payloads and preserves blank secrets', () => {
  const steadfast = toMiddleCourierConfig(
    { provider: 'steadfast', api_key: 'sf-key', secret_key: 'sf-secret', updated_at: '2026-12-29T00:00:00.000Z' },
    {},
    {},
  );
  assert.equal(steadfast.provider, 'steadfast');
  assert.equal(steadfast.api_key, 'sf-key');
  assert.equal(steadfast.secret_key, 'sf-secret');
  assert.equal(steadfast.sandbox, false);
  assert.equal(steadfast.account_number, '');
  assert.equal(steadfast.account_pin, '');
  assert.equal(steadfast.account_entity, '');
  assert.equal(steadfast.account_country_code, '');
  assert.equal(steadfast.api_endpoint, '');
  assert.equal(steadfast.http_method, 'POST');
  assert.equal(steadfast.auth_type, 'bearer');
  assert.equal(steadfast.auth_token, '');
  assert.deepEqual(steadfast.field_mapping, {});

  // Blank api_key / secret_key preserves existing stored credentials.
  const steadfastPreserved = toMiddleCourierConfig(
    { provider: 'steadfast', api_key: '', secret_key: '' },
    steadfast,
    {},
  );
  assert.equal(steadfastPreserved.api_key, 'sf-key');
  assert.equal(steadfastPreserved.secret_key, 'sf-secret');

  const pathao = toMiddleCourierConfig(
    { provider: 'pathao', config: { pathao_store_id: '777' } },
    {},
    { access_token: 'pth-tok', store_id: '777' },
  );
  assert.equal(pathao.provider, 'pathao');
  assert.equal(pathao.access_token, 'pth-tok');
  assert.equal(pathao.store_id, '777');

  const redx = toMiddleCourierConfig(
    { provider: 'redx', config: { delivery_area_id: '12' } },
    {},
    { access_token: 'rx-tok', delivery_area_id: '12' },
  );
  assert.equal(redx.provider, 'redx');
  assert.equal(redx.access_token, 'rx-tok');
  assert.equal(redx.delivery_area_id, '12');

  // International and Custom Courier providers are now live and normalize cleanly.
  assert.equal(toMiddleCourierConfig({ provider: 'dhl' }, steadfast, {})?.provider, 'dhl');
  assert.equal(toMiddleCourierConfig({ provider: 'fedex' }, steadfast, {})?.provider, 'fedex');
  assert.equal(toMiddleCourierConfig({ provider: 'ups' }, steadfast, {})?.provider, 'ups');
  assert.equal(toMiddleCourierConfig({ provider: 'aramex' }, steadfast, {})?.provider, 'aramex');
  assert.equal(toMiddleCourierConfig({ provider: 'custom' }, steadfast, {})?.provider, 'custom');

  // Unimplemented / coming-soon providers never overwrite middle-worker live config.
  assert.equal(toMiddleCourierConfig({ provider: 'paperfly' }, steadfast, {}), null);
  assert.equal(toMiddleCourierConfig({ provider: 'ecourier' }, steadfast, {}), null);
  assert.equal(toMiddleCourierConfig({ provider: 'unknown_courier' }, steadfast, {}), null);
});

// ---------------------------------------------------------------------------
// 2. RedX Bearer prefix (no double Bearer) & grams conversion + Pathao fields
// ---------------------------------------------------------------------------

test('RedX sets API-ACCESS-TOKEN with single Bearer prefix and converts parcel_weight to grams', () => {
  const plain = buildCourierRequest(
    { provider: 'redx', access_token: 'raw-token', delivery_area_id: '1' },
    { ...BASE_PARCEL, weight: 0.5 },
  );
  assert.equal(plain.ok, true);
  assert.equal(plain.headers['API-ACCESS-TOKEN'], 'Bearer raw-token');
  assert.equal(plain.body.parcel_weight, 500);

  const prefixed = buildCourierRequest(
    { provider: 'redx', access_token: 'Bearer already-prefixed', delivery_area_id: '1' },
    BASE_PARCEL, // omitted weight -> default 0.5 kg -> 500 g
  );
  assert.equal(prefixed.ok, true);
  assert.equal(prefixed.headers['API-ACCESS-TOKEN'], 'Bearer already-prefixed');
  assert.equal(prefixed.body.parcel_weight, 500);

  const heavier = buildCourierRequest(
    { provider: 'redx', access_token: 'raw', delivery_area_id: '1' },
    { ...BASE_PARCEL, weight: 1.25 },
  );
  assert.equal(heavier.body.parcel_weight, 1250);
});

test('Pathao avoids double Bearer prefix and attaches optional city/zone/area IDs', () => {
  const req = buildCourierRequest(
    { provider: 'pathao', access_token: 'Bearer pathao-tok', store_id: '42' },
    { ...BASE_PARCEL, recipient_city: '1', recipient_zone: '5', recipient_area: '99' },
  );
  assert.equal(req.ok, true);
  assert.equal(req.headers.authorization, 'Bearer pathao-tok');
  assert.equal(req.body.recipient_city, 1);
  assert.equal(req.body.recipient_zone, 5);
  assert.equal(req.body.recipient_area, 99);
});

// ---------------------------------------------------------------------------
// 3. ai-worker inbound WhatsApp Social Agent gating
// ---------------------------------------------------------------------------

test('ai-worker silently skips whatsapp_baileys when whatsapp_social_agent_enabled is false (zero AI credits burned)', async () => {
  const HMAC = 'unit-test-hmac-secret-at-least-32-chars';
  let queuedCount = 0;
  let aiCalls = 0;

  const env = {
    HMAC_SECRET: HMAC,
    BRAND_KV: makeKv({
      'brand:12-000999': {
        brand_unique_code: '12-000999',
        client_id: 'client-1',
        brand_id: 'brand-1',
        name: 'Notify Only Brand',
        status: 'on',
        whatsapp_social_agent_enabled: false,
      },
    }),
    AI_QUEUE_TEXT_1: { async send() { queuedCount += 1; } },
    AI: { async run() { aiCalls += 1; return { response: '{}' }; } },
  };

  const ctx = await resolveBrandContext(env, { brand: '12-000999' });
  assert.equal(ctx.whatsappSocialAgentEnabled, false);

  // replyForBrand skips silently without touching credits or AI.
  const direct = await replyForBrand(env, ctx, { text: 'Hello?', channel: 'whatsapp_baileys' });
  assert.equal(direct.ok, false);
  assert.equal(direct.skipped, true);
  assert.equal(direct.reason, 'whatsapp_social_agent_disabled');
  assert.equal(aiCalls, 0);

  // handleSocialIngest returns 200 skipped without pushing to the queue.
  const body = JSON.stringify({
    brand_unique_code: '12-000999',
    channel: 'whatsapp_baileys',
    sender_id: '8801700000000@s.whatsapp.net',
    text: 'Order status?',
  });
  const headers = await signedAiHeaders(HMAC, { action: 'social_ingest', brand: '12-000999', body });
  const res = await aiWorker.fetch(
    new Request('https://socialagent.site/internal/ai/social/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body,
    }),
    env,
  );
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.skipped, true);
  assert.equal(data.queued, 0);
  assert.equal(data.reason, 'whatsapp_social_agent_disabled');
  assert.equal(queuedCount, 0);
});

test('ai-worker allows whatsapp_baileys by default when whatsapp_social_agent_enabled is undefined or true', async () => {
  const envUndefined = {
    BRAND_KV: makeKv({
      'brand:12-000998': {
        brand_unique_code: '12-000998',
        client_id: 'client-1',
        brand_id: 'brand-2',
        name: 'Default Brand',
        status: 'on',
      },
    }),
  };
  const ctxUndefined = await resolveBrandContext(envUndefined, { brand: '12-000998' });
  assert.equal(ctxUndefined.whatsappSocialAgentEnabled, true);

  const envTrue = {
    BRAND_KV: makeKv({
      'brand:12-000997': {
        brand_unique_code: '12-000997',
        client_id: 'client-1',
        brand_id: 'brand-3',
        name: 'Active WA Brand',
        status: 'on',
        whatsapp_social_agent_enabled: true,
      },
    }),
  };
  const ctxTrue = await resolveBrandContext(envTrue, { brand: '12-000997' });
  assert.equal(ctxTrue.whatsappSocialAgentEnabled, true);

  // Confirm replyForBrand does NOT skip either (hits credits_unavailable since no DO is attached).
  const resUndefined = await replyForBrand(envUndefined, ctxUndefined, { text: 'Hi', channel: 'whatsapp_baileys' });
  assert.equal(resUndefined.error, 'credits_unavailable');
  const resTrue = await replyForBrand(envTrue, ctxTrue, { text: 'Hi', channel: 'whatsapp_baileys' });
  assert.equal(resTrue.error, 'credits_unavailable');
});
