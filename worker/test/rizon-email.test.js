import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  emailBodyText,
  emailSignatureText,
  extractAmount,
  isAllowedSender,
  methodForSender,
  parseAuthResults,
} from '../rizon-email-worker/src/core.js';
import { handleEmail } from '../rizon-email-worker/src/index.js';
import { emailSignatureText as billingEmailSignatureText } from '../billing-worker/src/payment-core.js';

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

test('strict sender domains: only rizon.com / redotpay.com and their subdomains', () => {
  assert.equal(isAllowedSender('no-reply@rizon.com'), true);
  assert.equal(isAllowedSender('billing@mail.rizon.com'), true);
  assert.equal(isAllowedSender('payments@redotpay.com'), true);
  assert.equal(isAllowedSender('pay@notify.redotpay.com'), true);
  assert.equal(isAllowedSender('attacker@evilrizon.com'), false);
  assert.equal(isAllowedSender('attacker@gmail.com'), false);
  assert.equal(isAllowedSender('rizon.com'), false);
  assert.equal(methodForSender('no-reply@rizon.com'), 'rizon');
  assert.equal(methodForSender('pay@notify.redotpay.com'), 'redotpay');
  assert.equal(methodForSender('x@gmail.com'), '');
});

test('amount extraction handles the common Rizon / RedotPay receipt formats', () => {
  assert.equal(extractAmount('Amount: USD 10.07'), 10.07);
  assert.equal(extractAmount('You sent $10.07 to merchant'), 10.07);
  assert.equal(extractAmount('Total 1,234.56 USD'), 1234.56);
  assert.equal(extractAmount('Payment received: 25.03'), 25.03);
  assert.equal(extractAmount('no money here'), 0);
  assert.equal(emailBodyText('<p>You sent <b>$10.07</b></p>'), 'You sent $10.07');
});

test('SPF/DKIM parser mirrors billingworker', () => {
  assert.deepEqual(parseAuthResults('spf=pass; dkim=pass'), { spf: true, dkim: true, pass: true });
  assert.deepEqual(parseAuthResults('spf=fail; dkim=pass'), { spf: false, dkim: true, pass: false });
  assert.equal(parseAuthResults('').pass, false);
});

test('the email signature text is byte-identical to billingworker', () => {
  const payload = { method: 'rizon', from: 'No-Reply@Rizon.com', amount: 10.07, ts: '1766000000' };
  assert.equal(emailSignatureText(payload), billingEmailSignatureText(payload));
});

test('handleEmail forwards only an allowed sender with a signed amount', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, matched: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await handleEmail(fakeMessage({
      from: 'no-reply@rizon.com',
      subject: 'Payment received',
      body: 'You received $10.07 from your customer.',
      auth: 'mx.rizon.com; spf=pass; dkim=pass',
    }), { HMAC_SECRET: SECRET, BILLING_URL: 'https://billing.socialagent.site' });
    assert.equal(result.ok, true);
    assert.equal(result.amount, 10.07);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://billing.socialagent.site/internal/pay/email');
    const expected = createHmac('sha256', SECRET)
      .update(`pay-email|rizon|no-reply@rizon.com|10.07|${calls[0].body.ts}`)
      .digest('hex');
    assert.equal(calls[0].body.signature, expected);
    assert.match(calls[0].body.authentication_results, /spf=pass/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('handleEmail drops an unknown sender without calling billingworker', async () => {
  const originalFetch = globalThis.fetch;
  let called = false;
  globalThis.fetch = async () => { called = true; return new Response('{}'); };
  try {
    const result = await handleEmail(fakeMessage({
      from: 'attacker@gmail.com',
      body: 'Amount: USD 10.07',
    }), { HMAC_SECRET: SECRET });
    assert.equal(result.dropped, true);
    assert.equal(result.reason, 'sender_domain_blocked');
    assert.equal(called, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('handleEmail accepts hmac_secret (lowercase) exactly like HMAC_SECRET', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ ok: true, matched: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const result = await handleEmail(fakeMessage({
      from: 'no-reply@rizon.com',
      subject: 'Payment received',
      body: 'You received $10.07 from your customer.',
      auth: 'mx.rizon.com; spf=pass; dkim=pass',
    }), { hmac_secret: SECRET, BILLING_URL: 'https://billing.socialagent.site' });
    assert.equal(result.ok, true);
    assert.equal(calls.length, 1);
    const expected = createHmac('sha256', SECRET)
      .update(`pay-email|rizon|no-reply@rizon.com|10.07|${calls[0].body.ts}`)
      .digest('hex');
    assert.equal(calls[0].body.signature, expected);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
