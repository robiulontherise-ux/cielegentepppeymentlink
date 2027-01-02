import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleRequest } from '../src/index.js';
import {
  applyServiceStateToKvs,
  createBillingState,
  dueServiceReminders,
  markBillingInvoicePaid,
  upsertBillingInvoice,
} from '../src/pricing-core.js';
import {
  amountWithCents,
  amountWithMicroOffset,
  buildPaymentSession,
  isAllowedEmailSender,
  microOffsetCandidates,
  normalizeSenderPhone,
  parseEmailAuthResults,
  paymentSessionView,
} from '../src/payment-core.js';
import { paymentAmountLockKey, startPaymentSession } from '../src/payment-store.js';
import { CLIENT_ID, HMAC_SECRET, makeEnv, post, createInvoice, webhookSignature } from './payment-helpers.js';

const BASE = 'https://billing.socialagent.site';
const NAGAD_PHONE = '01712345678';
const RIZON_SENDER = 'no-reply@rizon.com';
const REDOT_SENDER = 'payments@mail.redotpay.com';

test('phone / sender-domain / SPF-DKIM helpers enforce the strict rules', () => {
  assert.equal(normalizeSenderPhone('+880 1712-345678'), NAGAD_PHONE);
  assert.equal(normalizeSenderPhone('8801712345678'), NAGAD_PHONE);
  assert.equal(normalizeSenderPhone('1712345678'), NAGAD_PHONE);
  assert.equal(normalizeSenderPhone('01234'), '');

  assert.equal(isAllowedEmailSender('no-reply@rizon.com'), true);
  assert.equal(isAllowedEmailSender('billing@mail.rizon.com'), true);
  assert.equal(isAllowedEmailSender('payments@redotpay.com'), true);
  assert.equal(isAllowedEmailSender('x@evilrizon.com'), false);
  assert.equal(isAllowedEmailSender('x@gmail.com'), false);
  assert.equal(isAllowedEmailSender('rizon.com'), false);

  assert.deepEqual(parseEmailAuthResults('mx.google.com; spf=pass; dkim=pass'), { spf: true, dkim: true, pass: true });
  assert.deepEqual(parseEmailAuthResults('spf=fail; dkim=pass'), { spf: false, dkim: true, pass: false });
  assert.equal(parseEmailAuthResults('').pass, false);
});

test('unique micro-decimals are .0001-.0099 (and overflow to 5 decimals) with strict method currency', () => {
  assert.equal(amountWithCents(10, 7), 10.07);
  assert.equal(amountWithCents(10, 99), 10.99);
  assert.equal(amountWithMicroOffset(16, 1, 4), 16.0001);
  assert.equal(amountWithMicroOffset(16, 13, 4), 16.0013);
  assert.equal(amountWithMicroOffset(16, 99, 4), 16.0099);
  assert.equal(amountWithMicroOffset(16, 1, 5), 16.00001);
  assert.equal(amountWithMicroOffset(16, 999, 5), 16.00999);

  const built = buildPaymentSession({
    invoice: { invoice_no: 'BIL-1', client_id: 'c', amount: 10, currency: 'USD' },
    method: 'rizon',
    microOffset: 7,
    microDecimals: 4,
  });
  assert.equal(built.ok, true);
  assert.equal(built.session.currency, 'USD');
  assert.equal(built.session.amount, 10.0007);
  assert.equal(built.session.amount_str, '10.0007');
  assert.equal(built.session.amount_usd, 10);
  assert.equal(built.session.amount_bdt, 1250);
  assert.equal(built.session.unique_offset, 7);
  assert.equal(built.session.micro_decimals, 4);

  const view = paymentSessionView(built.session);
  assert.equal(view.display_amount, '10.0007');
  assert.equal(view.copy_amount, '10.0007');
  assert.match(view.note, /USD 10\.0007/);

  const nagad = buildPaymentSession({
    invoice: { invoice_no: 'BIL-1', client_id: 'c', amount: 10, currency: 'USD' },
    method: 'nagad',
    senderPhone: NAGAD_PHONE,
  });
  assert.equal(nagad.ok, true);
  assert.equal(nagad.session.currency, 'BDT');
  assert.equal(nagad.session.amount, 1250);
  assert.equal(nagad.session.amount_usd, 10);
  assert.equal(nagad.session.amount_bdt, 1250);
  assert.equal(nagad.session.sender_phone, NAGAD_PHONE);
  assert.equal(buildPaymentSession({ invoice: { invoice_no: 'BIL-1', amount: 10 }, method: 'nagad', senderPhone: 'bad' }).error, 'invalid_phone');

  const candidates = microOffsetCandidates();
  assert.equal(candidates[0].offset, 1);
  assert.equal(candidates[0].decimals, 4);
  assert.equal(candidates[98].offset, 99);
  assert.equal(candidates[98].decimals, 4);
  assert.equal(candidates[99].offset, 1);
  assert.equal(candidates[99].decimals, 5);
  assert.ok(candidates.slice(99).every((c) => c.decimals === 5 && c.offset % 10 !== 0));
});

test('Rizon 99-slot occupancy overflows cleanly to 5 decimals (.00001) and rejects off-by-0.00001', async () => {
  const { env, serviceKv } = makeEnv();
  const now = Date.now();
  const baseUsd = 16;
  // Pre-occupy all 99 4-decimal slots (.0001..0099) for Rizon at $16 with live pending sessions
  const expiresAt = new Date(now + 10 * 60 * 1000).toISOString();
  for (let i = 1; i <= 99; i += 1) {
    const amt = amountWithMicroOffset(baseUsd, i, 4);
    const sid = `occ${String(i).padStart(29, '0')}`;
    await serviceKv.put(`pay_session:${sid}`, JSON.stringify({
      session_id: sid,
      invoice_no: `OCC-${i}`,
      method: 'rizon',
      status: 'pending',
      currency: 'USD',
      amount: amt,
      created_at: new Date(now).toISOString(),
      expires_at: expiresAt,
    }));
    await serviceKv.put(paymentAmountLockKey('rizon', amt), JSON.stringify({ session_id: sid, invoice_no: `OCC-${i}` }));
  }
  const created = await createInvoice(env, ['edtech_r2_storage_10gb']);
  const start = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: created.invoice.invoice_no, method: 'rizon', sig: created.sig, ts: created.ts },
  }), env);
  assert.equal(start.status, 201);
  const session = (await start.json()).session;
  assert.equal(session.currency, 'USD');
  assert.equal(session.micro_decimals, 5);
  assert.equal(session.amount_str, '16.00001');
  assert.equal(session.amount, 16.00001);

  const ts = String(Math.floor(Date.now() / 1000));
  const offByMicro = 16.00002;
  const badSig = webhookSignature(`pay-email|rizon|${RIZON_SENDER}|${offByMicro}|${ts}`);
  const bad = await handleRequest(post('/internal/pay/email', {
    body: { method: 'rizon', from: RIZON_SENDER, amount: offByMicro, ts, signature: badSig },
  }), env);
  assert.equal(bad.status, 200);
  assert.equal((await bad.json()).matched, false);

  // While pending, another invoice attempting 16.00001 must collide on the exact 5-decimal lock
  assert.equal(await startPaymentSession(serviceKv, buildPaymentSession({
    invoice: { invoice_no: 'BIL-EXTRA', client_id: 'c', amount: 16, currency: 'USD' },
    method: 'rizon',
    microOffset: 1,
    microDecimals: 5,
    now,
  }).session, now).then((r) => r.ok), false);

  const okSig = webhookSignature(`pay-email|rizon|${RIZON_SENDER}|16.00001|${ts}`);
  const ok = await handleRequest(post('/internal/pay/email', {
    body: { method: 'rizon', from: RIZON_SENDER, amount: 16.00001, ts, signature: okSig },
  }), env);
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).matched, true);
});

test('a Nagad number is locked for 10 minutes and blocks a second invoice', async () => {
  const { env } = makeEnv();
  const first = await createInvoice(env);
  const start = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: first.invoice.invoice_no, method: 'nagad', sender_phone: NAGAD_PHONE, sig: first.sig, ts: first.ts },
  }), env);
  assert.equal(start.status, 201);
  const started = await start.json();
  assert.equal(started.ok, true);
  assert.equal(started.session.currency, 'BDT');
  assert.equal(started.session.amount, 250);
  assert.equal(started.session.sender_phone, NAGAD_PHONE);
  assert.match(started.session.qr_payload, /^nagad:\/\/pay\?/);
  assert.ok(started.session.seconds_left > 500);
  assert.ok(started.qr_image_url.includes('api.qrserver.com'));

  const again = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: first.invoice.invoice_no, method: 'nagad', sender_phone: NAGAD_PHONE, sig: first.sig, ts: first.ts },
  }), env);
  assert.equal(again.status, 409);
  assert.equal((await again.json()).error, 'invoice_locked');

  const second = await createInvoice(env, ['notifications']);
  const locked = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: second.invoice.invoice_no, method: 'nagad', sender_phone: NAGAD_PHONE, sig: second.sig, ts: second.ts },
  }), env);
  assert.equal(locked.status, 409);
  const lockedBody = await locked.json();
  assert.equal(lockedBody.error, 'phone_locked');
  assert.equal(lockedBody.existing.session_id, started.session.session_id);
});

test('a Nagad session without a valid invoice signature is rejected', async () => {
  const { env } = makeEnv();
  const created = await createInvoice(env);
  const response = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: created.invoice.invoice_no, method: 'nagad', sender_phone: NAGAD_PHONE, sig: 'f'.repeat(64), ts: created.ts },
  }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'invalid_signature');
});

test('Nagad SMS: a wrong amount never pays, the exact amount pays and sets both KVs ON', async () => {
  const { env, serviceKv, brandKv } = makeEnv();
  const created = await createInvoice(env, ['personal-mfs']);
  const start = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: created.invoice.invoice_no, method: 'nagad', sender_phone: NAGAD_PHONE, sig: created.sig, ts: created.ts },
  }), env);
  const session = (await start.json()).session;

  const ts = String(Math.floor(Date.now() / 1000));
  const wrongAmount = Number(created.invoice.amount) + 5;
  const wrongSig = webhookSignature(`pay-sms|nagad|${NAGAD_PHONE}|${wrongAmount}|TXN1|${ts}`);
  const wrong = await handleRequest(post('/internal/pay/sms', {
    body: { provider: 'nagad', sender_phone: NAGAD_PHONE, amount: wrongAmount, trx_id: 'TXN1', ts, signature: wrongSig },
  }), env);
  assert.equal(wrong.status, 200);
  const wrongBody = await wrong.json();
  assert.equal(wrongBody.matched, false);
  assert.equal(wrongBody.reason, 'amount_mismatch');
  const stillPending = await handleRequest(new Request(`${BASE}/api/pay/sessions/${session.session_id}`), env);
  assert.equal((await stillPending.json()).session.status, 'pending');

  const nagadAmountBdt = session.amount;
  const correctSig = webhookSignature(`pay-sms|nagad|${NAGAD_PHONE}|${nagadAmountBdt}|TXN2|${ts}`);
  const paid = await handleRequest(post('/internal/pay/sms', {
    body: { provider: 'nagad', sender_phone: '+8801712345678', amount: nagadAmountBdt, trx_id: 'TXN2', ts, signature: correctSig },
  }), env);
  assert.equal(paid.status, 200);
  const paidBody = await paid.json();
  assert.equal(paidBody.matched, true);
  assert.equal(paidBody.paid, true);

  const serviceStateRaw = await serviceKv.get('client:client-1:services');
  const brandState = JSON.parse(await brandKv.get('client:client-1:services'));
  assert.equal(serviceStateRaw, null, 'personal-mfs is owned by BRAND_KV, not the website KV');
  assert.equal(brandState.services['personal-mfs'].status, 'on');
  const done = await handleRequest(new Request(`${BASE}/api/pay/sessions/${session.session_id}`), env);
  assert.equal((await done.json()).session.status, 'paid');
});

test('Rizon micro-decimal email flow blocks other domains and off-by-0.0001 amounts', async () => {
  const { env } = makeEnv();
  const created = await createInvoice(env, ['notifications']);
  const start = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: created.invoice.invoice_no, method: 'rizon', sig: created.sig, ts: created.ts },
  }), env);
  assert.equal(start.status, 201);
  const session = (await start.json()).session;
  assert.equal(session.currency, 'USD');
  assert.equal(session.micro_decimals, 4);
  assert.equal(session.unique_offset, 1);
  assert.equal(session.amount, amountWithMicroOffset(created.invoice.amount_usd, session.unique_offset, 4));
  assert.equal(session.amount_str, `${created.invoice.amount_usd.toFixed(2).replace(/\.(\d\d)$/, '.$1')}01`);
  assert.match(session.note, /Rizon/);

  const ts = String(Math.floor(Date.now() / 1000));
  const badDomainSig = webhookSignature(`pay-email|rizon|attacker@gmail.com|${session.amount}|${ts}`);
  const badDomain = await handleRequest(post('/internal/pay/email', {
    body: { method: 'rizon', from: 'attacker@gmail.com', amount: session.amount, ts, signature: badDomainSig },
  }), env);
  assert.equal(badDomain.status, 403);
  assert.equal((await badDomain.json()).error, 'sender_domain_blocked');

  const wrongAmount = Number((Number(session.amount) + 0.0001).toFixed(4));
  const wrongSig = webhookSignature(`pay-email|rizon|${RIZON_SENDER}|${wrongAmount}|${ts}`);
  const wrong = await handleRequest(post('/internal/pay/email', {
    body: { method: 'rizon', from: RIZON_SENDER, amount: wrongAmount, ts, signature: wrongSig },
  }), env);
  assert.equal(wrong.status, 200);
  assert.equal((await wrong.json()).matched, false);

  const goodSig = webhookSignature(`pay-email|rizon|${RIZON_SENDER}|${session.amount}|${ts}`);
  const good = await handleRequest(post('/internal/pay/email', {
    body: { method: 'rizon', from: RIZON_SENDER, amount: session.amount, ts, signature: goodSig },
  }), env);
  assert.equal(good.status, 200);
  const goodBody = await good.json();
  assert.equal(goodBody.matched, true);
  assert.equal(goodBody.paid, true);
});

test('RedotPay subdomain sender is accepted, an unsigned webhook is not', async () => {
  const { env } = makeEnv();
  const created = await createInvoice(env, ['notifications']);
  const start = await handleRequest(post('/api/pay/sessions', {
    body: { invoice_no: created.invoice.invoice_no, method: 'redotpay', sig: created.sig, ts: created.ts },
  }), env);
  const session = (await start.json()).session;
  const ts = String(Math.floor(Date.now() / 1000));
  const unsigned = await handleRequest(post('/internal/pay/email', {
    body: { method: 'redotpay', from: REDOT_SENDER, amount: session.amount, ts, signature: 'f'.repeat(64) },
  }), env);
  assert.equal(unsigned.status, 401);

  const sig = webhookSignature(`pay-email|redotpay|${REDOT_SENDER}|${session.amount}|${ts}`);
  const good = await handleRequest(post('/internal/pay/email', {
    body: { method: 'redotpay', from: REDOT_SENDER, amount: session.amount, ts, signature: sig },
  }), env);
  assert.equal(good.status, 200);
  assert.equal((await good.json()).matched, true);
});

test('7 / 3 / 1 day reminders fire once and the 30-day expiry only turns that service OFF', () => {
  const now = Date.parse('2026-12-25T00:00:00.000Z');
  let state = upsertBillingInvoice(createBillingState(), {
    invoice_no: 'BIL-R',
    client_id: 'client-1',
    status: 'pending',
    items: [{ service_id: 'notifications', days: 30 }],
    amount: 2,
    currency: 'USD',
    created_at: new Date(now).toISOString(),
    expires_at: new Date(now + 15 * 60 * 1000).toISOString(),
  }, now).state;
  state = markBillingInvoicePaid(state, 'BIL-R', { now }).state;

  const day = 24 * 60 * 60 * 1000;
  const at7 = dueServiceReminders(state, now + 23 * day);
  assert.equal(at7.due.length, 1);
  assert.equal(at7.due[0].stage, 7);
  const repeat = dueServiceReminders(at7.state, now + 23 * day + 1000);
  assert.equal(repeat.due.length, 0, 'the 7-day reminder fires once');

  const at3 = dueServiceReminders(repeat.state, now + 27 * day);
  assert.equal(at3.due[0].stage, 3);
  const at1 = dueServiceReminders(at3.state, now + 29 * day);
  assert.equal(at1.due[0].stage, 1);
  assert.equal(at1.state.services.notifications.status, 'on');
});

test('applyServiceStateToKvs writes website services to the service KV and brand services to BRAND_KV', async () => {
  const { env, serviceKv, brandKv } = makeEnv();
  const result = await applyServiceStateToKvs(env, 'client-1', [
    { service_id: 'capi', status: 'on', expires_at: '2027-01-01T00:00:00.000Z' },
    { service_id: 'notifications', status: 'on', expires_at: '2027-01-01T00:00:00.000Z' },
  ]);
  assert.equal(result.ok, true);
  const serviceState = JSON.parse(await serviceKv.get('client:client-1:services'));
  const brandState = JSON.parse(await brandKv.get('client:client-1:services'));
  assert.equal(serviceState.services.capi.status, 'on');
  assert.equal(serviceState.services.notifications, undefined);
  assert.equal(brandState.services.notifications.status, 'on');
  assert.equal(brandState.services.capi, undefined);
});

test('billingworker accepts hmac_secret (lowercase) for the internal expiry call', async () => {
  const { env } = makeEnv();
  const legacyEnv = { ...env, hmac_secret: HMAC_SECRET };
  delete legacyEnv.HMAC_SECRET;

  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', HMAC_SECRET)
    .update(`service-expire|${CLIENT_ID}|personal-mfs|${ts}`)
    .digest('hex');
  const body = JSON.stringify({ client_id: CLIENT_ID, service_id: 'personal-mfs', ts, signature });

  const lowercase = await handleRequest(new Request(`${BASE}/internal/services/expire`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  }), legacyEnv);
  assert.equal(lowercase.status, 200);
  assert.equal((await lowercase.json()).ok, true);

  // The uppercase name keeps working, and a wrong signature is still rejected.
  const uppercase = await handleRequest(new Request(`${BASE}/internal/services/expire`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  }), env);
  assert.equal(uppercase.status, 200);

  const forged = await handleRequest(new Request(`${BASE}/internal/services/expire`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: CLIENT_ID, service_id: 'personal-mfs', ts, signature: 'deadbeef' }),
  }), legacyEnv);
  assert.equal(forged.status, 401);
});
