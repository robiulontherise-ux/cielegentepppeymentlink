// Prompt 4 hardening — security/bug fixes, WhatsApp Cloud API removal, Social paid
// confirmation, the shared CAPI module and the sharded Social chat store.
//
//   cd worker && node --test test/prompt4-hardening.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { syncMetaPageIndex } from '../api-worker/src/social.js';
import { SOCIAL_CHANNELS as STORAGE_CHANNELS, metaPageKey } from '../shared/socialAgent.js';
import { SOCIAL_CHANNELS as SEND_CHANNELS, normalizeChannel } from '../ai-worker/src/social-send.js';
import { encryptSecret } from '../shared/socialAgent.js';
import { ORDER_NOTIFY_DEFAULT_FROM, sendOrderNotification } from '../shared/orderNotification.js';
import {
  SOCIAL_PAID_CONFIRM_PREFIX,
  buildSocialPaidConfirmJob,
  buildSocialPaidConfirmText,
  handleSocialPaidConfirm,
  handleOrderNotifyQueue,
} from '../checkout-worker/src/order-notify-queue.js';
import { isRetryableWebhookStatus, sendSignedWebhook } from '../checkout-worker/src/fulfillment.js';
import { runMetaAdsAutoRules } from '../shared/metaAds.js';
import { buildCapiRequests, dispatchPurchaseCapi, normalizePingPayload, readCapiConfig } from '../shared/capi.js';
import { buildCatalogLink } from '../ai-worker/src/engine.js';
import { readSocialContext } from '../checkout-worker/src/index.js';
import {
  SOCIAL_CHAT_MAX_CHARS,
  SOCIAL_CHAT_MAX_MESSAGES,
  SOCIAL_CHAT_PRUNE_BYTES,
  SOCIAL_CHAT_PRUNE_ROWS,
  SOCIAL_CHAT_SHARDS,
  socialChatObjectName,
  socialChatShardIndex,
} from '../ai-worker/src/social-chat-core.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRAND = '12-000900';
const OTHER = '12-000901';
const HMAC = 'unit-test-prompt4-hmac-secret-32chars';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 1) meta:page:{id} cross-brand hijack guard
// ---------------------------------------------------------------------------

test('meta:page index refuses a page id already claimed by another brand (409 upstream)', async () => {
  const env = { BRAND_KV: makeKv() };
  const first = await syncMetaPageIndex(env, {
    brandCode: BRAND, clientId: 'client-a', brandId: 'brand-a', pageId: 'PAGE-1', previousPageId: '',
  });
  assert.equal(first.ok, true);
  assert.equal(first.claimed, true);

  // Same brand may update the same id.
  const same = await syncMetaPageIndex(env, {
    brandCode: BRAND, clientId: 'client-a', brandId: 'brand-a', pageId: 'PAGE-1', previousPageId: '',
  });
  assert.equal(same.ok, true);

  // Another brand (and another client) is refused, and the original record survives.
  const hijack = await syncMetaPageIndex(env, {
    brandCode: OTHER, clientId: 'client-b', brandId: 'brand-b', pageId: 'PAGE-1', previousPageId: '',
  });
  assert.equal(hijack.ok, false);
  assert.equal(hijack.error, 'page_id_already_claimed');
  assert.equal(JSON.parse(await env.BRAND_KV.get(metaPageKey('PAGE-1'))).brand_unique_code, BRAND);
});

test('meta:page index deletes the stale id on disconnect/replace', async () => {
  const env = { BRAND_KV: makeKv() };
  await syncMetaPageIndex(env, { brandCode: BRAND, clientId: 'c', brandId: 'b', pageId: 'OLD', previousPageId: '' });
  await syncMetaPageIndex(env, { brandCode: BRAND, clientId: 'c', brandId: 'b', pageId: 'NEW', previousPageId: 'OLD' });
  assert.equal(await env.BRAND_KV.get(metaPageKey('OLD')), null);
  assert.ok(await env.BRAND_KV.get(metaPageKey('NEW')));

  await syncMetaPageIndex(env, { brandCode: BRAND, clientId: 'c', brandId: 'b', pageId: '', previousPageId: 'NEW' });
  assert.equal(await env.BRAND_KV.get(metaPageKey('NEW')), null);
});


// ---------------------------------------------------------------------------
// 1b) ORDER_NOTIFY_EMAIL_FROM wiring (payments@, never auth@)
// ---------------------------------------------------------------------------

test('customer order email is sent from payments@socialagent.site, not auth@', async () => {
  const sent = [];
  const env = {
    // The OTP sender is deliberately present: the order receipt must ignore it.
    EMAIL_FROM: 'auth@socialagent.site',
    EMAIL: { send: async (message) => { sent.push(message); } },
  };
  assert.equal(ORDER_NOTIFY_DEFAULT_FROM, 'payments@socialagent.site');
  await sendOrderNotification(env, {
    invoice: { invoice_no: 'INV-P1', customer_email: 'buyer@example.com', product_type: 'digital' },
    brand: { name: 'Shop', raw: { order_notification_email: true } },
  });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].from.email, 'payments@socialagent.site');
  assert.notEqual(sent[0].from.email, 'auth@socialagent.site');
});

// ---------------------------------------------------------------------------
// 1c) metaAds cron: per-brand try/catch isolation
// ---------------------------------------------------------------------------

test('metaAds cron keeps evaluating other brands when one brand throws', async () => {
  // A brand record access that throws escapes readKvJson (the property read is at the
  // call site), so this exercises the per-brand try/catch exactly.
  const env = {
    get BRAND_KV() { throw new Error('kv_exploded'); },
  };
  const result = await runMetaAdsAutoRules(env, { brandCodes: [BRAND, OTHER] });
  assert.equal(result.ok, true);
  assert.equal(result.evaluated, 2, 'both brands were evaluated');
  assert.equal(result.results.length, 2);
  assert.equal(result.results[0].brand, BRAND);
  assert.equal(result.results[1].brand, OTHER);
  assert.match(result.results[0].error, /kv_exploded/);
  assert.match(result.results[1].error, /kv_exploded/);
});

// ---------------------------------------------------------------------------
// 1d) merchant webhook: 3 attempts x 2s for transient failures only
// ---------------------------------------------------------------------------

test('merchant webhook retries 5xx/429/network 3 times but never a plain 4xx', async () => {
  assert.equal(isRetryableWebhookStatus(0), true);
  assert.equal(isRetryableWebhookStatus(429), true);
  assert.equal(isRetryableWebhookStatus(500), true);
  assert.equal(isRetryableWebhookStatus(503), true);
  assert.equal(isRetryableWebhookStatus(400), false);
  assert.equal(isRetryableWebhookStatus(404), false);

  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  // Make the 2s back-off instant so the test stays fast; the attempt count is real.
  globalThis.setTimeout = (fn) => { try { fn(); } catch { /* ignore */ } return 0; };
  try {
    const env = {
      HMAC_SECRET: HMAC,
      BRAND_KV: makeKv({
        [`brand:${BRAND}`]: { brand_unique_code: BRAND, webhook_secret: 'unit-test-brand-webhook-secret-32chars' },
      }),
    };
    const invoice = {
      invoice_no: 'INV-W1',
      brand_unique_code: BRAND,
      paid_amount: 100,
      currency: 'BDT',
      webhook_url: 'https://merchant.example/hook',
    };

    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('{}', { status: calls < 3 ? 503 : 200, headers: { 'content-type': 'application/json' } });
    };
    const retried = await sendSignedWebhook(env, invoice);
    assert.equal(calls, 3, 'two transient failures then success');
    assert.equal(retried.ok, true);
    assert.equal(retried.attempts, 3);

    calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
    };
    const notRetried = await sendSignedWebhook(env, invoice);
    assert.equal(calls, 1, 'a plain 4xx is never retried');
    assert.equal(notRetried.ok, false);
    assert.equal(notRetried.attempts, 1);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

// ---------------------------------------------------------------------------
// 2) WhatsApp Business Cloud API is fully removed
// ---------------------------------------------------------------------------

test('WhatsApp Business Cloud API is gone from storage, routing and delivery', () => {
  assert.deepEqual([...STORAGE_CHANNELS], ['messenger', 'instagram', 'telegram']);
  assert.deepEqual([...SEND_CHANNELS], ['messenger', 'instagram', 'telegram', 'whatsapp_baileys', 'web']);
  // An old stored `whatsapp` / `whatsapp_cloud` value is never a deliverable channel.
  assert.equal(normalizeChannel('whatsapp'), 'web');
  assert.equal(normalizeChannel('whatsapp_cloud'), 'web');
  assert.equal(normalizeChannel('wa'), 'web');
});

test('the WhatsApp Cloud API identifiers are absent from the Social source files', async () => {
  const files = [
    'shared/socialAgent.js',
    'api-worker/src/social.js',
    'api-worker/src/meta-webhook.js',
    'api-worker/src/social-ingest.js',
    'ai-worker/src/social-send.js',
  ];
  for (const file of files) {
    const source = await readFile(path.join(here, '..', file), 'utf8');
    assert.doesNotMatch(source, /waba_id/, `${file} has no waba_id`);
    assert.doesNotMatch(source, /whatsapp_business_account/, `${file} has no whatsapp_business_account`);
    assert.doesNotMatch(source, /phone_number_id/, `${file} has no phone_number_id`);
  }
});

// ---------------------------------------------------------------------------
// 3) Social payment link -> automatic `paid` confirmation reply
// ---------------------------------------------------------------------------

test('social paid confirmation text carries the invoice, amount and a thank-you', () => {
  const job = buildSocialPaidConfirmJob({
    invoice_no: 'PL-1',
    brand_unique_code: BRAND,
    channel: 'telegram',
    chat_id: '555',
    paid_amount: 1250,
    currency: 'BDT',
    product_name: 'Smart Watch',
  });
  assert.equal(job.type, 'social_paid_confirm');
  assert.equal(job.chat_id, '555');
  const text = buildSocialPaidConfirmText(job);
  assert.match(text, /PL-1/);
  assert.match(text, /1,250/);
  assert.match(text, /Smart Watch/);
});

test('social paid confirmation is idempotent per invoice_no (retries never double-send)', async () => {
  const kv = makeKv();
  const env = {
    HMAC_SECRET: HMAC,
    BRAND_KV: kv,
    AI_CREDITS_DO: {
      idFromName: (n) => n,
      get: () => ({
        async fetch() {
          return new Response(JSON.stringify({ ok: true, view: { credits: 5 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      }),
    },
  };
  // Store the brand's OWN BYOK telegram token (encrypted, exactly as the dashboard saves it).
  const { emptySocialConfig, normalizeSocialConfig, socialConfigKey } = await import('../shared/socialAgent.js');
  const config = normalizeSocialConfig(emptySocialConfig(BRAND), BRAND);
  config.webhook_code = 'opaqueSocialPaidConfirmCode_0123456789';
  config.channels.telegram.bot_token = await encryptSecret(env, '123456:brand-own-bot-token');
  config.channels.telegram.bot_username = 'brand_bot';
  await kv.put(socialConfigKey(BRAND), JSON.stringify(config));

  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (input, init) => {
    sent.push({ url: String(input), body: init?.body ? JSON.parse(init.body) : null });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  try {
    const job = {
      type: 'social_paid_confirm',
      brand_unique_code: BRAND,
      invoice_no: 'PL-SOCIAL-1',
      channel: 'telegram',
      chat_id: '777',
      amount: 500,
      currency: 'BDT',
      product_name: 'Course',
    };
    const first = await handleSocialPaidConfirm(env, job);
    assert.equal(first.ok, true);
    assert.equal(first.delivered, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].url, /api\.telegram\.org/);
    assert.equal(String(sent[0].body.chat_id), '777', 'the reply goes to the CUSTOMER chat');

    const second = await handleSocialPaidConfirm(env, job);
    assert.equal(second.ok, true);
    assert.equal(second.skipped, true);
    assert.equal(second.reason, 'already_sent');
    assert.equal(sent.length, 1, 'no duplicate message on retry');
    assert.ok(await kv.get(`${SOCIAL_PAID_CONFIRM_PREFIX}PL-SOCIAL-1`));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a non-social invoice never enqueues a social confirmation', async () => {
  const env = { BRAND_KV: makeKv() };
  let acked = 0;
  const batch = {
    messages: [{ body: { type: 'social_paid_confirm', invoice_no: '', brand_unique_code: '', chat_id: '' }, ack() { acked += 1; }, retry() {} }],
  };
  await handleOrderNotifyQueue(batch, env);
  assert.equal(acked, 1, 'an undeliverable job is acked, never retried forever');
});

test('the ?s=1 social link never exposes the customer chat id, and only its own brand can use it', async () => {
  const env = {
    HMAC_SECRET: HMAC,
    CHECKOUT_HOST: 'checkout.socialagent.site',
    BRAND_KV: makeKv({ [`paylink:${BRAND}:pl_1`]: { link_id: 'pl_1', payable_amount: 100 } }),
  };
  const chatId = '987654321';
  const link = await buildCatalogLink(env, {
    brandCode: BRAND,
    item: { link_id: 'pl_1' },
    socialContext: { source: 'social', channel: 'telegram', chat_id: chatId, brand_code: BRAND },
  });
  assert.match(link, /^https:\/\/checkout\.socialagent\.site\/pay\//);
  assert.match(link, /sctx=/);
  assert.doesNotMatch(link, new RegExp(chatId), 'the chat id is never in the public URL');

  const token = new URL(link).searchParams.get('sctx');
  const context = await readSocialContext(env, token, BRAND);
  assert.deepEqual(context, { source: 'social', channel: 'telegram', chat_id: chatId });
  // A different brand cannot reuse the blob (brand_code is checked server-side).
  assert.equal(await readSocialContext(env, token, OTHER), null);
  // A forged / plain value is rejected outright.
  assert.equal(await readSocialContext(env, 'not-a-ciphertext', BRAND), null);
});


// ---------------------------------------------------------------------------
// 4) Shared CAPI: Purchase + GA4 transaction_id + _fbp/_fbc + per-brand tokens only
// ---------------------------------------------------------------------------

test('shared capi.js builds a Purchase with event_id == GA4 transaction_id', async () => {
  const config = {
    meta: { pixel_id: 'PIX1', access_token: 'meta-token' },
    ga4: { measurement_id: 'G-TEST', api_secret: 'ga-secret' },
  };
  const payload = normalizePingPayload({
    event_name: 'Purchase',
    event_id: 'PL-42',
    value: 500,
    currency: 'bdt',
    url: 'https://shop.example/thanks',
    _fbp: 'fb.1.1700000000.123',
    _fbc: 'fb.1.1700000000.fbclid-value',
  }, { hostname: 'shop.example' });

  assert.equal(payload.fbp, 'fb.1.1700000000.123');
  assert.equal(payload.fbc, 'fb.1.1700000000.fbclid-value');
  assert.equal(payload.currency, 'BDT');

  const requests = await buildCapiRequests(config, payload, { ip: '1.2.3.4', userAgent: 'UA' });
  const ga4 = requests.find((request) => request.channel === 'ga4');
  assert.ok(ga4, 'a GA4 request is built');
  const ga4Body = JSON.parse(ga4.init.body);
  assert.equal(ga4Body.events[0].name, 'Purchase');
  assert.equal(ga4Body.events[0].params.transaction_id, 'PL-42');

  const meta = requests.find((request) => request.channel === 'meta');
  assert.ok(meta);
  const metaBody = JSON.parse(meta.init.body);
  assert.equal(metaBody.data[0].event_id, 'PL-42');
  assert.equal(metaBody.data[0].event_name, 'Purchase');
  assert.equal(metaBody.data[0].user_data.fbp, 'fb.1.1700000000.123');
  assert.equal(metaBody.data[0].user_data.fbc, 'fb.1.1700000000.fbclid-value');
});

test('all six click ids survive the tracker payload', () => {
  const payload = normalizePingPayload({
    fbclid: 'a', gclid: 'b', ttclid: 'c', twclid: 'd', li_fat_id: 'e', epik: 'f',
  });
  assert.deepEqual(
    [payload.fbclid, payload.gclid, payload.ttclid, payload.twclid, payload.li_fat_id, payload.epik],
    ['a', 'b', 'c', 'd', 'e', 'f'],
  );
});

test('checkoutworker-side Purchase is per-brand: no config -> skipped, never a global token', async () => {
  const env = { BRAND_KV: makeKv(), SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv() };
  const skipped = await dispatchPurchaseCapi(env, {
    hostname: 'shop.example', invoiceNo: 'PL-9', value: 100, currency: 'BDT',
  });
  assert.equal(skipped.ok, true);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.error, 'no_tracking_config');

  // A record with per-brand capi config IS used, and event_id / transaction_id are the invoice.
  const kv = makeKv({
    'shop.example': { hostname: 'shop.example', brand_unique_code: BRAND, capi: { ga4: { measurement_id: 'G-1', api_secret: 's' } } },
  });
  const originalFetch = globalThis.fetch;
  let body = null;
  globalThis.fetch = async (input, init) => {
    body = init?.body ? JSON.parse(init.body) : null;
    return new Response('{}', { status: 204 });
  };
  try {
    const result = await dispatchPurchaseCapi({ SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv }, {
      hostname: 'shop.example', invoiceNo: 'PL-9', value: 100, currency: 'BDT',
    });
    assert.equal(result.ok, true);
    assert.equal(result.event_id, 'PL-9');
    assert.equal(result.transaction_id, 'PL-9');
    assert.equal(body.events[0].params.transaction_id, 'PL-9');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('shared/capi.js has no global env token fallback', async () => {
  const source = await readFile(path.join(here, '..', 'shared', 'capi.js'), 'utf8');
  assert.doesNotMatch(source, /env\??\.[A-Z_]*(ACCESS_TOKEN|API_KEY)/, 'no env-wide token fallback');
});

test('readCapiConfig accepts capi / tracking / server_side_tracking', () => {
  assert.deepEqual(readCapiConfig({ capi: { meta: { pixel_id: 'p' } } }), { meta: { pixel_id: 'p' } });
  assert.deepEqual(readCapiConfig({ record: { tracking: { ga4: { measurement_id: 'g' } } } }), { ga4: { measurement_id: 'g' } });
  assert.deepEqual(readCapiConfig({ server_side_tracking: { x: {} } }), { x: {} });
  assert.deepEqual(readCapiConfig(null), {});
});


// ---------------------------------------------------------------------------
// 5) SocialChatShardObject — 8 fixed shards / 10-message trim / 2000-char / 8 GB guard
// ---------------------------------------------------------------------------

test('Social chat store uses 8 fixed shards per brand with a deterministic hash', () => {
  assert.equal(SOCIAL_CHAT_SHARDS, 8);
  assert.equal(SOCIAL_CHAT_MAX_MESSAGES, 10);
  assert.equal(SOCIAL_CHAT_MAX_CHARS, 2000);
  assert.equal(SOCIAL_CHAT_PRUNE_BYTES, 8 * 1024 * 1024 * 1024);
  assert.equal(SOCIAL_CHAT_PRUNE_ROWS, 500);

  const index = socialChatShardIndex('telegram', '555');
  assert.equal(index, socialChatShardIndex('telegram', '555'), 'stable for the same thread');
  assert.ok(index >= 0 && index < 8);
  assert.equal(socialChatObjectName(index, BRAND), `chat_store_${index}:${BRAND}`);

  // A different platform / chat lands on a legal shard too, and the set is bounded.
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) seen.add(socialChatShardIndex('messenger', `u${i}`));
  assert.ok(seen.size <= 8);
  assert.ok([...seen].every((value) => value >= 0 && value < 8));
});

test('SocialChatShardObject trims on write and prunes at 8 GB (source contract)', async () => {
  const source = await readFile(path.join(here, '..', 'ai-worker', 'src', 'social-chat-shard-object.js'), 'utf8');
  assert.match(source, /create table if not exists messages/);
  assert.match(source, /messages_thread_idx on messages \(brand_code, platform, chat_id, created_at\)/);
  assert.match(source, /trimThread\(brandCode, channel, thread\)/, 'trim runs on every write');
  assert.match(source, /order by created_at desc, id desc\s+limit \?/, 'keeps the newest N rows');
  assert.match(source, /pruneIfNeeded\(\)/, 'the size guard runs on write');
  assert.match(source, /order by created_at asc limit \?/, 'the oldest rows are pruned first');
  assert.doesNotMatch(source, /alarm\(/, 'no alarm is used');
});

test('the AI worker reads 10 turns before the model and writes both turns after', async () => {
  const source = await readFile(path.join(here, '..', 'ai-worker', 'src', 'index.js'), 'utf8');
  assert.match(source, /readSocialChatHistory\(env, \{ brandCode: context\.code, platform: channel, chatId: senderId, limit: 10 \}\)/);
  assert.match(source, /appendSocialChatTurns\(env, \{/);
  assert.match(source, /MAX_VOICE_BYTES = 2 \* 1024 \* 1024/);
  assert.match(source, /voice_too_large/);
});

test('ai-worker wrangler.toml binds SOCIAL_CHAT_STORE as a v2 SQLite class', async () => {
  const toml = await readFile(path.join(here, '..', 'ai-worker', 'wrangler.toml'), 'utf8');
  assert.match(toml, /name = "SOCIAL_CHAT_STORE"/);
  assert.match(toml, /class_name = "SocialChatShardObject"/);
  assert.match(toml, /tag = "v2"\s*\nnew_sqlite_classes = \["SocialChatShardObject"\]/);
});

// ---------------------------------------------------------------------------
// 6) Gateway sanity: shared modules, Mother/No-Code/Custom routing intact
// ---------------------------------------------------------------------------

test('gatewayworker imports the SHARED capi/html modules (no duplicated code)', async () => {
  const index = await readFile(path.join(here, '..', 'gateway-worker', 'src', 'index.js'), 'utf8');
  assert.match(index, /from '\.\.\/\.\.\/shared\/capi\.js'/);
  assert.doesNotMatch(index, /from '\.\/capi\.js'/);
  const tracker = await readFile(path.join(here, '..', 'gateway-worker', 'src', 'tracker.js'), 'utf8');
  assert.match(tracker, /from '\.\.\/\.\.\/shared\/html\.js'/);
  // _fbp / _fbc are forwarded by the browser tracker.
  assert.match(tracker, /_fbp/);
  assert.match(tracker, /_fbc/);
});

