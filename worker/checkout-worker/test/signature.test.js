import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildSignaturePayload,
  createSignedQuery,
  currentTimestamp,
  normalizeAmount,
  normalizeTimestamp,
  signCheckoutSignature,
  timingSafeEqualHex,
  verifyCheckoutSignature,
} from '../src/signature.js';

const SECRET = 'hmac-secret-with-at-least-32-characters-long';
const BRAND = '12-000012';
const TS = '1766563200';

test('canonical payload is exactly `${channel}|${brand}|${record}|${amount}|${ts}`', () => {
  assert.equal(
    buildSignaturePayload({
      channel: 'web',
      brandUniqueCode: BRAND,
      recordId: 'INV-1',
      payableAmount: 150,
      ts: TS,
    }),
    `web|${BRAND}|INV-1|150|${TS}`,
  );

  assert.equal(
    buildSignaturePayload({
      channel: 'social',
      brandUniqueCode: BRAND,
      recordId: 'ORDER-9',
      payableAmount: '1370.50',
      ts: Number(TS),
    }),
    `social|${BRAND}|ORDER-9|1370.5|${TS}`,
  );

  assert.throws(() => buildSignaturePayload({ channel: 'nope', brandUniqueCode: BRAND, recordId: 'x', payableAmount: 1, ts: TS }));
  assert.throws(() => buildSignaturePayload({ channel: 'web', brandUniqueCode: '', recordId: 'x', payableAmount: 1, ts: TS }));
  assert.throws(() => buildSignaturePayload({ channel: 'web', brandUniqueCode: BRAND, recordId: '', payableAmount: 1, ts: TS }));
  assert.throws(() => buildSignaturePayload({ channel: 'web', brandUniqueCode: BRAND, recordId: 'x', payableAmount: 'abc', ts: TS }));
});

test('amounts and timestamps are normalised deterministically', () => {
  assert.equal(normalizeAmount(150), '150');
  assert.equal(normalizeAmount('150.00'), '150');
  assert.equal(normalizeAmount('1,250.5'), '1250.5');
  assert.equal(normalizeAmount(''), '');
  assert.equal(normalizeAmount('abc'), '');
  assert.equal(normalizeTimestamp(TS), TS);
  assert.equal(normalizeTimestamp(Number(TS)), TS);
  assert.equal(normalizeTimestamp('1766563200.5'), '');
  assert.equal(normalizeTimestamp('abc'), '');
  assert.equal(normalizeTimestamp(-1), '');
});

test('signatures are lowercase hex HMAC-SHA256', async () => {
  const fields = { channel: 'web', brandUniqueCode: BRAND, recordId: 'INV-1', payableAmount: 150, ts: TS };
  const sig = await signCheckoutSignature(fields, SECRET);
  assert.match(sig, /^[0-9a-f]{64}$/);
  assert.equal(sig, sig.toLowerCase());
  // Deterministic for the same input.
  assert.equal(sig, await signCheckoutSignature(fields, SECRET));
  // Different channel -> different signature.
  assert.notEqual(sig, await signCheckoutSignature({ ...fields, channel: 'social' }, SECRET));
});

test('verify accepts the real signature and rejects tampering', async () => {
  const fields = { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_abc123', payableAmount: 99.5, ts: TS };
  const sig = await signCheckoutSignature(fields, SECRET);

  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { maxAgeSeconds: 0 }), true);
  assert.equal(await verifyCheckoutSignature({ ...fields, payableAmount: 100 }, sig, SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature({ ...fields, recordId: 'pl_other' }, sig, SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature(fields, sig.toUpperCase(), SECRET, { maxAgeSeconds: 0 }), true);
  assert.equal(await verifyCheckoutSignature(fields, 'zzzz', SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature(fields, '', SECRET, { maxAgeSeconds: 0 }), false);
  assert.equal(await verifyCheckoutSignature(fields, sig, 'too-short', { maxAgeSeconds: 0 }), false);
});

test('verify enforces max age and future skew', async () => {
  const now = Date.parse('2026-12-24T12:00:00.000Z');
  const nowSec = Math.floor(now / 1000);
  const fields = { channel: 'web', brandUniqueCode: BRAND, recordId: 'INV-1', payableAmount: 150, ts: String(nowSec - 600) };
  const sig = await signCheckoutSignature(fields, SECRET);

  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now, maxAgeSeconds: 900 }), true);
  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now, maxAgeSeconds: 300 }), false);
  assert.equal(await verifyCheckoutSignature(fields, sig, SECRET, { now, maxAgeSeconds: 0 }), true);

  const future = { ...fields, ts: String(nowSec + 600) };
  const futureSig = await signCheckoutSignature(future, SECRET);
  assert.equal(await verifyCheckoutSignature(future, futureSig, SECRET, { now, maxAgeSeconds: 0 }), false);
});

test('timingSafeEqualHex compares full length', () => {
  assert.equal(timingSafeEqualHex('abcd', 'abcd'), true);
  assert.equal(timingSafeEqualHex('abcd', 'abce'), false);
  assert.equal(timingSafeEqualHex('abcd', 'abcde'), false);
  assert.equal(timingSafeEqualHex('', ''), false);
});

test('createSignedQuery defaults to the current timestamp', async () => {
  const { sig, ts } = await createSignedQuery(
    { channel: 'pay', brandUniqueCode: BRAND, recordId: 'pl_1', payableAmount: 10 },
    SECRET,
  );
  assert.equal(ts, currentTimestamp());
  assert.match(sig, /^[0-9a-f]{64}$/);
});
