import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWebhookPayload,
  deliverDigital,
  runFulfillment,
  runNoCodeHook,
  sendSignedWebhook,
  webhookSigningText,
} from '../src/fulfillment.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';
import { BRAND, INVOICE_NO, makeEnv, makeInvoice } from './fixtures.js';

const WEBHOOK_SECRET = 'whsec_test_secret_with_enough_characters';

function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return handler(String(input), init);
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

test('buildWebhookPayload carries exactly the documented fields', () => {
  const payload = buildWebhookPayload(makeInvoice({
    ref: 'REF-9',
    customer_email: 'karim@example.com',
    customer_phone: '01700000000',
    product_name: 'Course',
    paid_amount: 150,
    paid_at: '2026-12-24T10:00:00.000Z',
  }));
  assert.equal(payload.invoice_no, INVOICE_NO);
  assert.equal(payload.status, 'paid');
  assert.equal(payload.amount, 150);
  assert.equal(payload.ref, 'REF-9');
  assert.equal(payload.customer_email, 'karim@example.com');
  assert.equal(payload.customer_phone, '01700000000');
  assert.equal(payload.product_name, 'Course');
  assert.equal(payload.brand_unique_code, BRAND);
});

test('sendSignedWebhook posts HMAC-SHA256 signed JSON to webhook_url', async () => {
  const env = makeEnv({ records: { [`brand:${BRAND}`]: { brand_unique_code: BRAND, webhook_secret: WEBHOOK_SECRET } } });
  const stub = stubFetch(() => new Response('{}', { status: 200 }));
  try {
    const invoice = makeInvoice({ webhook_url: 'https://merchant.example/hook', ref: 'REF-9' });
    const result = await sendSignedWebhook(env, invoice);
    assert.equal(result.ok, true);
    assert.equal(stub.calls.length, 1);
    assert.equal(stub.calls[0].url, 'https://merchant.example/hook');

    const headers = stub.calls[0].init.headers;
    const body = JSON.parse(stub.calls[0].init.body);
    const ts = headers['x-sa-timestamp'];
    const expected = await hmacSha256Hex(
      WEBHOOK_SECRET,
      webhookSigningText({ invoice_no: INVOICE_NO, status: 'paid', amount: 150, ref: 'REF-9', ts }),
    );
    assert.equal(headers['x-sa-signature'], expected);
    assert.equal(headers['x-sa-event'], 'checkout.paid');
    assert.equal(body.signature, expected);
    assert.equal(body.timestamp, ts);
    assert.equal(body.status, 'paid');
  } finally {
    stub.restore();
  }
});

test('sendSignedWebhook skips when there is no webhook_url', async () => {
  const env = makeEnv();
  const stub = stubFetch(() => new Response('{}', { status: 200 }));
  try {
    const result = await sendSignedWebhook(env, makeInvoice());
    assert.equal(result.skipped, true);
    assert.equal(result.reason, 'no_webhook_url');
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});

test('runNoCodeHook forwards the customer JWT to authworker (no shared secret)', async () => {
  let captured = null;
  const env = makeEnv({
    overrides: {
      AUTH_WORKER: {
        fetch: async (request) => {
          captured = request;
          return new Response(JSON.stringify({ ok: true }), { status: 201, headers: { 'content-type': 'application/json' } });
        },
      },
    },
  });

  const skipped = await runNoCodeHook(env, makeInvoice({ require_login: false }));
  assert.equal(skipped.skipped, true);

  const invoice = makeInvoice({ require_login: true, customer_token: 'customer-jwt', course_id: 'course_1' });
  const result = await runNoCodeHook(env, invoice);
  assert.equal(result.ok, true);
  assert.equal(captured.headers.get('authorization'), 'Bearer customer-jwt');
  const body = await captured.json();
  assert.equal(body.brand_unique_code, BRAND);
  assert.equal(body.invoice_id, INVOICE_NO);
  assert.equal(body.status, 'paid');
  assert.equal(body.course_id, 'course_1');
});

test('deliverDigital creates a Telegram invite with member_limit: 1', async () => {
  const env = makeEnv({ overrides: { TELEGRAM_BOT_TOKEN: '123:bot-token' } });
  const stub = stubFetch(() => new Response(JSON.stringify({ ok: true, result: { invite_link: 'https://t.me/+one' } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }));
  try {
    const invoice = makeInvoice({
      status: 'paid',
      telegram_chat_id: '-1001234567890',
      drive_url: 'https://drive.google.com/file/demo',
    });
    const result = await deliverDigital(env, invoice);
    assert.equal(result.ok, true);
    assert.equal(result.telegram_invite_link, 'https://t.me/+one');
    assert.equal(result.drive_url, 'https://drive.google.com/file/demo');

    assert.ok(stub.calls[0].url.includes('/createChatInviteLink'));
    const body = JSON.parse(stub.calls[0].init.body);
    assert.equal(body.chat_id, '-1001234567890');
    assert.equal(body.member_limit, 1);
  } finally {
    stub.restore();
  }
});

test('runFulfillment is idempotent (fulfilled_at guard)', async () => {
  const env = makeEnv();
  const stub = stubFetch(() => new Response('{}', { status: 200 }));
  try {
    const already = await runFulfillment(env, makeInvoice({ fulfilled_at: '2026-12-24T10:00:00.000Z' }));
    assert.equal(already.skipped, true);
    assert.equal(stub.calls.length, 0);
  } finally {
    stub.restore();
  }
});
