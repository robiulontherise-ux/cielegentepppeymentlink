import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';

const HMAC_SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';
const CLIENT_ID = '11111111-1111-4111-8111-111111111111';
const BRAND_ID = '22222222-2222-4222-8222-222222222222';
const INVOICE_NO = 'INV-1';

function ts() {
  return String(Math.floor(Date.now() / 1000));
}

function signature(method, stamp) {
  return createHmac('sha256', HMAC_SECRET)
    .update(`telesales-calls|${method}|${CLIENT_ID}|${BRAND_ID}|${INVOICE_NO}|${stamp}`)
    .digest('hex');
}

function makeEnv() {
  const calls = { added: [], listed: [] };
  const stub = {
    async addCallLog(payload) {
      calls.added.push(payload);
      return { ok: true, log: { id: 'log-1', ...payload } };
    },
    async listCallLogs(query) {
      calls.listed.push(query);
      return { ok: true, logs: [{ id: 'log-1', call_status: 'called', member_email: 'member@example.com' }] };
    },
  };
  return {
    calls,
    env: {
      HMAC_SECRET,
      CLIENT_MFS_OBJECT: {
        idFromName: (name) => name,
        get: (name) => {
          assert.equal(name, CLIENT_ID);
          return stub;
        },
      },
    },
  };
}

test('the call-log route rejects an unsigned request', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(
    new Request(`https://checkout.socialagent.site/internal/telesales/call-logs?client_id=${CLIENT_ID}&brand_id=${BRAND_ID}&invoice_no=${INVOICE_NO}`),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'invalid_signature');
});

test('a signed GET reads the client DO call history', async () => {
  const { env, calls } = makeEnv();
  const stamp = ts();
  const response = await handleRequest(
    new Request(`https://checkout.socialagent.site/internal/telesales/call-logs?client_id=${CLIENT_ID}&brand_id=${BRAND_ID}&invoice_no=${INVOICE_NO}`, {
      headers: { 'x-access-ts': stamp, 'x-access-signature': signature('GET', stamp) },
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.logs[0].id, 'log-1');
  assert.deepEqual(calls.listed[0], { invoiceNo: INVOICE_NO, brandId: BRAND_ID });
});

test('a signed POST stores the call log inside the client DO', async () => {
  const { env, calls } = makeEnv();
  const stamp = ts();
  const response = await handleRequest(
    new Request('https://checkout.socialagent.site/internal/telesales/call-logs', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-access-ts': stamp,
        'x-access-signature': signature('POST', stamp),
      },
      body: JSON.stringify({
        client_id: CLIENT_ID,
        brand_id: BRAND_ID,
        invoice_no: INVOICE_NO,
        member_email: 'member@example.com',
        member_name: 'Member',
        call_status: 'follow_up',
        called_phone: '01700000000',
        call_note: 'Customer asked for a callback.',
        follow_up_at: new Date(Date.now() + 86400000).toISOString(),
      }),
    }),
    env,
  );
  assert.equal(response.status, 201);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.log.callStatus, 'follow_up');
  assert.equal(calls.added.length, 1);
  assert.equal(calls.added[0].brandId, BRAND_ID);
  assert.equal(calls.added[0].invoiceNo, INVOICE_NO);
});

test('a stale signature is rejected', async () => {
  const { env } = makeEnv();
  const stamp = String(Math.floor(Date.now() / 1000) - 1000);
  const response = await handleRequest(
    new Request(`https://checkout.socialagent.site/internal/telesales/call-logs?client_id=${CLIENT_ID}&brand_id=${BRAND_ID}&invoice_no=${INVOICE_NO}`, {
      headers: { 'x-access-ts': stamp, 'x-access-signature': signature('GET', stamp) },
    }),
    env,
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'expired_signature');
});
