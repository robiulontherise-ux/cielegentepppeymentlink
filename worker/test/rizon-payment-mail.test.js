import test from 'node:test';
import assert from 'node:assert/strict';
import { handleEmail, handleRequest } from '../rizon-email-worker/src/index.js';

const SECRET = 'unit-test-hmac-secret-with-at-least-32-chars';

function fakeMessage({ from, body = '', subject = '', auth = '' }) {
  return {
    from,
    raw: body,
    headers: {
      get(name) {
        const key = String(name || '').toLowerCase();
        if (key === 'subject') return subject;
        if (key === 'authentication-results') return auth;
        return '';
      },
    },
  };
}

function mailEnv(records, overrides = {}) {
  const stub = {
    record: async ({ entry }) => {
      records.push(entry);
      return { ok: true, id: entry.id };
    },
    list: async () => ({
      ok: true,
      limit: 100,
      messages: [{ id: '1', status: 'matched', sender_email: 'no-reply@rizon.com' }],
    }),
    stats: async () => ({ ok: true, total: 1, statuses: { matched: 1 }, latest_received_at: '' }),
  };
  const env = {
    HMAC_SECRET: SECRET,
    BILLING_URL: 'https://billing.socialagent.site',
    RIZON_MAIL_LOG: { idFromName: () => 'log-id', get: () => stub },
    ACCESS_WORKER: {
      fetch: async (url, init) => {
        const body = JSON.parse(init.body);
        if (overrides.deny) {
          return new Response(JSON.stringify({ ok: true, allowed: false }), { status: 200 });
        }
        if (overrides.invalidToken) {
          return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401 });
        }
        return new Response(JSON.stringify({
          ok: true,
          allowed: true,
          email: 'admin@socialagent.site',
          role: 'super_admin',
          permission: body.permission,
        }), { status: 200 });
      },
    },
    ...overrides.env,
  };
  return env;
}

function adminRequest(path) {
  return new Request(`https://socialagent.site${path}`, {
    headers: { authorization: 'Bearer test-session-token' },
  });
}

test('a matched Rizon mail is recorded with time, sender, subject and match status', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    matched: true,
    invoice_no: 'BIL-1',
    status: 'paid',
    trx_id: 'EMAIL-1',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const records = [];
    const result = await handleEmail(fakeMessage({
      from: 'no-reply@rizon.com',
      subject: 'Payment received',
      body: 'You received $10.07 from your customer.',
      auth: 'spf=pass; dkim=pass',
    }), mailEnv(records));
    assert.equal(result.ok, true);
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'matched');
    assert.equal(records[0].invoice_no, 'BIL-1');
    assert.equal(records[0].trx_id, 'EMAIL-1');
    assert.equal(records[0].method, 'rizon');
    assert.equal(records[0].amount, 10.07);
    assert.equal(records[0].sender_email, 'no-reply@rizon.com');
    assert.equal(records[0].subject, 'Payment received');
    assert.equal(records[0].http_status, 200);
    assert.ok(records[0].received_at);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('an unmatched Rizon mail records the reason without changing the webhook result', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    matched: false,
    reason: 'amount_mismatch',
  }), { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    const records = [];
    const result = await handleEmail(fakeMessage({
      from: 'billing@redotpay.com',
      subject: 'Payment',
      body: 'You sent $5.01',
    }), mailEnv(records));
    assert.equal(result.ok, false);
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'unmatched');
    assert.equal(records[0].reason, 'amount_mismatch');
    assert.equal(records[0].method, 'redotpay');
    assert.equal(records[0].http_status, 200);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a blocked sender is recorded as dropped and never calls billingworker', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}'); };
  try {
    const records = [];
    const result = await handleEmail(fakeMessage({
      from: 'attacker@gmail.com',
      body: 'Amount: USD 10.07',
    }), mailEnv(records));
    assert.equal(result.dropped, true);
    assert.equal(called, false);
    assert.equal(records.length, 1);
    assert.equal(records[0].status, 'dropped');
    assert.equal(records[0].reason, 'sender_domain_blocked');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('a mail-log failure never breaks payment verification', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: true, matched: true }), { status: 200 });
  try {
    const env = mailEnv([], {
      env: {
        RIZON_MAIL_LOG: {
          idFromName: () => 'log-id',
          get: () => ({ record: async () => { throw new Error('log down'); } }),
        },
      },
    });
    const result = await handleEmail(fakeMessage({
      from: 'no-reply@rizon.com',
      body: 'You received $10.07',
    }), env);
    assert.equal(result.ok, true);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('rizon mail API: 401 without a session, 403 without a role, 200 for an admin', async () => {
  const records = [];
  const noToken = await handleRequest(
    new Request('https://socialagent.site/api/rizon-mail/admin/messages'),
    mailEnv(records),
  );
  assert.equal(noToken.status, 401);

  const denied = await handleRequest(
    adminRequest('/api/rizon-mail/admin/messages'),
    mailEnv(records, { deny: true }),
  );
  assert.equal(denied.status, 403);

  const allowed = await handleRequest(
    adminRequest('/api/rizon-mail/admin/messages'),
    mailEnv(records),
  );
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.ok, true);
  assert.equal(body.messages.length, 1);

  const stats = await handleRequest(adminRequest('/api/rizon-mail/admin/stats'), mailEnv(records));
  assert.equal(stats.status, 200);
  assert.equal((await stats.json()).total, 1);
});

test('rizon mail health is public and reports the log binding', async () => {
  const health = await handleRequest(
    new Request('https://socialagent.site/api/rizon-mail/health'),
    mailEnv([]),
  );
  assert.equal(health.status, 200);
  const body = await health.json();
  assert.equal(body.ok, true);
  assert.equal(body.mail_log, true);
  assert.equal(body.access_worker, true);
});
