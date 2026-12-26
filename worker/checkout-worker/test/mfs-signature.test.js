import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MFS_SIGNATURE_MAX_AGE_MS,
  heartbeatSigningText,
  isFreshMfsTimestamp,
  normalizeMfsTimestamp,
  registerSigningText,
  signMfsFrame,
  smsSigningText,
  verifyMfsSignature,
} from '../src/mfs-signature.js';

const SECRET = `whsec_${'cd'.repeat(32)}`;
const CLIENT = 'client-1';
const BRAND = '12-000012';
const DEVICE = 'device-1';
const NOW = Date.parse('2026-12-24T12:00:00.000Z');

test('timestamps accept seconds or milliseconds and reject stale frames', () => {
  assert.equal(normalizeMfsTimestamp(NOW), NOW);
  assert.equal(normalizeMfsTimestamp(Math.floor(NOW / 1000)), NOW);
  assert.equal(normalizeMfsTimestamp('nope'), 0);
  assert.equal(isFreshMfsTimestamp(NOW, NOW), true);
  assert.equal(isFreshMfsTimestamp(NOW - MFS_SIGNATURE_MAX_AGE_MS, NOW), true);
  assert.equal(isFreshMfsTimestamp(NOW - MFS_SIGNATURE_MAX_AGE_MS - 1, NOW), false);
  assert.equal(isFreshMfsTimestamp(NOW + 5 * 60 * 1000, NOW), false, 'future frames are rejected');
});

test('signing text is flat, canonical and pipe separated', () => {
  assert.equal(
    heartbeatSigningText({ clientId: CLIENT, brandId: BRAND, deviceId: DEVICE, timestamp: NOW }),
    `heartbeat|${CLIENT}|${BRAND}|${DEVICE}|${NOW}`,
  );
  assert.equal(
    smsSigningText({
      clientId: CLIENT,
      brandId: BRAND,
      deviceId: DEVICE,
      timestamp: NOW,
      provider: 'bKash',
      senderPhone: '+880 1700-000001',
      amount: '1,250.50',
      trxId: ' txn 998877 ',
    }),
    `sms|${CLIENT}|${BRAND}|${DEVICE}|${NOW}|bkash|8801700000001|1250.5|TXN998877`,
  );
});

test('register signing text is independent of the numbers array order', () => {
  const numbers = [
    { number: '01700000002', provider: 'nagad', daily_limit: 10, monthly_limit: 100 },
    { number: '01700000001', provider: 'bkash', daily_limit: 5, monthly_limit: 50 },
  ];
  const text = registerSigningText({ clientId: CLIENT, brandId: BRAND, deviceId: DEVICE, timestamp: NOW, numbers });
  assert.equal(
    text,
    `register|${CLIENT}|${BRAND}|${DEVICE}|${NOW}|01700000001:bkash:5:50,01700000002:nagad:10:100`,
  );
  assert.equal(
    text,
    registerSigningText({ clientId: CLIENT, brandId: BRAND, deviceId: DEVICE, timestamp: NOW, numbers: [...numbers].reverse() }),
  );
});

test('HMAC-SHA256 signatures verify only with the client secret', async () => {
  const text = smsSigningText({
    clientId: CLIENT,
    brandId: BRAND,
    deviceId: DEVICE,
    timestamp: NOW,
    provider: 'bkash',
    senderPhone: '01700000001',
    amount: 150,
    trxId: 'TXN1234',
  });
  const signature = await signMfsFrame(SECRET, text);

  assert.equal(await verifyMfsSignature(SECRET, text, signature), true);
  assert.equal(await verifyMfsSignature(SECRET, `${text}1`, signature), false);
  assert.equal(await verifyMfsSignature(`whsec_${'ef'.repeat(32)}`, text, signature), false);
  assert.equal(await verifyMfsSignature(SECRET, text, ''), false);
  assert.equal(await verifyMfsSignature('', text, signature), false);
});
