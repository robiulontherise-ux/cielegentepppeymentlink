// Shared HMAC-SHA256 checkout signature helper (`worker/shared/checkoutSignature.js`).
// This is the single canonical contract used by apiworker, checkoutworker, webhooks and
// the signed SMS forwarder fallback.

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_MAX_AGE_SECONDS,
  MAX_FUTURE_SKEW_SECONDS,
  buildSignaturePayload,
  createSignedQuery,
  currentTimestamp,
  hmacSha256Hex,
  normalizeAmount,
  normalizeTimestamp,
  signCheckoutSignature,
  signPayloadText,
  timingSafeEqualHex,
  verifyCheckoutSignature,
  verifyPayloadText,
} from '../shared/checkoutSignature.js';

const SECRET = 'shared-hmac-secret-with-32-plus-characters';
const BRAND = '12-000012';
const TS = '1766563200';
const FIELDS = { channel: 'web', brandUniqueCode: BRAND, recordId: 'INV-1', payableAmount: 1370, ts: TS };

test('canonical payload: `${channel}|${brand_unique_code}|${record_id}|${payable_amount}|${ts}`', () => {
  assert.equal(buildSignaturePayload(FIELDS), `web|${BRAND}|INV-1|1370|${TS}`);
  assert.equal(
    buildSignaturePayload({ ...FIELDS, channel: 'social', recordId: 'ORDER-9', payableAmount: '150.00' }),
    `social|${BRAND}|ORDER-9|150|${TS}`,
  );
  assert.equal(
    buildSignaturePayload({ ...FIELDS, channel: 'pay', recordId: 'pl_abc', payableAmount: 99.5 }),
    `pay|${BRAND}|pl_abc|99.5|${TS}`,
  );
  assert.throws(() => buildSignaturePayload({ ...FIELDS, channel: 'bogus' }), /Unsupported signature channel/);
  assert.throws(() => buildSignaturePayload({ ...FIELDS, brandUniqueCode: '' }), /brand_unique_code/);
  assert.throws(() => buildSignaturePayload({ ...FIELDS, recordId: '' }), /record_id/);
  assert.throws(() => buildSignaturePayload({ ...FIELDS, payableAmount: 'x' }), /payable_amount/);
  assert.throws(() => buildSignaturePayload({ ...FIELDS, ts: 'x' }), /ts must be integer UNIX seconds/);
});

test('amount and timestamp normalisation is shared by signer and verifier', () => {
  assert.equal(normalizeAmount(150), '150');
  assert.equal(normalizeAmount('150.00'), '150');
  assert.equal(normalizeAmount('1,370.5'), '1370.5');
  assert.equal(normalizeAmount('abc'), '');
  assert.equal(normalizeTimestamp(TS), TS);
  assert.equal(normalizeTimestamp(Number(TS)), TS);
  assert.equal(normalizeTimestamp('1766563200.5'), '');
  assert.equal(normalizeTimestamp('0'), '');
  assert.equal(currentTimestamp(Date.UTC(2026, 11, 24)), '1798070400');
});

test('signatures are lowercase hex and stable', async () => {
  const sig = await signCheckoutSignature(FIELDS, SECRET);
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(sig, await signCheckoutSignature(FIELDS, SECRET));
  assert.equal(sig, await hmacSha256Hex(SECRET, buildSignaturePayload(FIELDS)));
  await assert.rejects(() => signCheckoutSignature(FIELDS, 'short'), /at least 32/);
});

test('verify is timing-safe and rejects tampering / bad secrets', async () => {
  const sig = await signCheckoutSignature(FIELDS, SECRET);
  assert.equal(await verifyCheckoutSignature(FIELDS, sig, SECRET, { maxAgeSeconds: 0 }), true);
  assert.equal(await verifyCheckoutSignature({ ...FIELDS, payableAmount: 1 }, sig, SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature({ ...FIELDS, channel: 'social' }, sig, SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature(FIELDS, sig.toUpperCase(), SECRET, { maxAgeSeconds: 0 }), true);
  assert.equal(await verifyCheckoutSignature(FIELDS, 'not-hex', SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature(FIELDS, sig, 'short', { maxAgeSeconds: 0 }), false);
  assert.equal(timingSafeEqualHex(sig, sig), true);
  assert.equal(timingSafeEqualHex(sig, sig.slice(0, -2) + '00'), false);
});

test('verify enforces age and future skew, with maxAgeSeconds=0 for permanent links', async () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z');
  const nowSec = Math.floor(now / 1000);
  const fields = { ...FIELDS, ts: String(nowSec - DEFAULT_MAX_AGE_SECONDS + 5) };
  const sig = await signCheckoutSignature(fields, SECRET);

  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now }), true);
  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now, maxAgeSeconds: 60 }), false);
  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now, maxAgeSeconds: 0 }), true);

  const future = { ...FIELDS, ts: String(nowSec + MAX_FUTURE_SKEW_SECONDS + 5) };
  const futureSig = await signCheckoutSignature(future, SECRET);
  assert.equal(await verifyCheckoutSignature(future, futureSig, SECRET, { now, maxAgeSeconds: 0 }), false);
});

test('payload-text helpers sign webhook / SMS bodies', async () => {
  const text = 'INV-1|paid|1370||1766563200';
  const sig = await signPayloadText(text, SECRET);
  assert.equal(await verifyPayloadText(text, sig, SECRET), true);
  assert.equal(await verifyPayloadText(`${text}x`, sig, SECRET), false);
});

test('createSignedQuery returns { sig, ts } for URL building', async () => {
  const fixed = await createSignedQuery(
    { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_1', payableAmount: 10, ts: TS },
    SECRET,
  );
  assert.equal(fixed.ts, TS);
  assert.match(fixed.sig, /^[0-9a-f]{64}$/);
  assert.equal(
    await verifyCheckoutSignature(
      { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_1', payableAmount: 10, ts: fixed.ts },
      fixed.sig,
      SECRET,
      { maxAgeSeconds: 0 },
    ),
    true,
  );

  const before = Number(currentTimestamp());
  const { sig, ts } = await createSignedQuery(
    { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_1', payableAmount: 10 },
    SECRET,
  );
  const after = Number(currentTimestamp());
  assert.match(ts, /^[0-9]+$/);
  assert.ok(Number(ts) >= before && Number(ts) <= after, `expected ${ts} to be within [${before}, ${after}]`);
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(
    await verifyCheckoutSignature(
      { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_1', payableAmount: 10, ts },
      sig,
      SECRET,
      { maxAgeSeconds: 60 },
    ),
    true,
  );
});
