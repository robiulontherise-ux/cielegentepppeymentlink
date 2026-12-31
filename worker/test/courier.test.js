import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bookCourier,
  buildCourierRequest,
  courierAutoSignatureText,
  courierStatusView,
  missingCourierCredentials,
  normalizeCourierConfig,
  readTracking,
  shouldAutoBook,
  signCourierAuto,
  verifyCourierAuto,
} from '../middle-worker/src/courier.js';
import {
  AUTHENTICITY_TYPES,
  authenticityView,
  lowStockState,
  normalizeAuthenticityType,
  normalizeLowStockThreshold,
  stockBlocksCheckout,
  stockView,
} from '../shared/inventory.js';

const SECRET = 'courier-test-hmac-secret-with-at-least-32-chars';
const PARCEL = {
  order_id: 'INV-1001',
  recipient_name: 'Karim Rahman',
  recipient_phone: '01700000000',
  recipient_address: 'House 12, Road 5, Dhanmondi, Dhaka',
  cod_amount: 1450,
  weight: 0.8,
};

test('courier config normalisation keeps only known providers and trims values', () => {
  assert.equal(normalizeCourierConfig({ provider: 'Steadfast' }).provider, 'steadfast');
  assert.equal(normalizeCourierConfig({ provider: 'dhl' }).provider, 'dhl');
  assert.equal(normalizeCourierConfig({ provider: 'unknown_courier' }).provider, '');
  const config = normalizeCourierConfig({ provider: 'pathao', api_key: '  k  ', store_id: ' 42 ' });
  assert.equal(config.api_key, 'k');
  assert.equal(config.store_id, '42');
});

test('missing credentials are reported per provider and never become a fake booking', () => {
  assert.deepEqual(missingCourierCredentials({ provider: 'steadfast', api_key: 'k' }), ['secret_key']);
  assert.deepEqual(missingCourierCredentials({ provider: 'pathao', access_token: 't' }), ['store_id']);
  assert.deepEqual(missingCourierCredentials({ provider: 'redx', access_token: 't' }), ['delivery_area_id']);
  assert.deepEqual(missingCourierCredentials({}), ['provider']);

  const blocked = buildCourierRequest({ provider: 'steadfast', api_key: 'k' }, PARCEL);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'courier_credentials_missing');
  assert.deepEqual(blocked.missing, ['secret_key']);
});

test('steadfast, pathao and redx requests use the real endpoints and payloads', () => {
  const steadfast = buildCourierRequest({ provider: 'steadfast', api_key: 'ak', secret_key: 'sk' }, PARCEL);
  assert.equal(steadfast.ok, true);
  assert.equal(steadfast.url, 'https://portal.packzy.com/api/v1/create_order');
  assert.equal(steadfast.headers['api-key'], 'ak');
  assert.equal(steadfast.headers['secret-key'], 'sk');
  assert.equal(steadfast.body.cod_amount, 1450);
  assert.equal(steadfast.body.recipient_phone, '01700000000');

  const pathao = buildCourierRequest({ provider: 'pathao', access_token: 'tok', store_id: '99' }, PARCEL);
  assert.equal(pathao.url, 'https://api-hermes.pathao.com/aladdin/api/v1/orders');
  assert.equal(pathao.headers.authorization, 'Bearer tok');
  assert.equal(pathao.body.store_id, 99);
  assert.equal(pathao.body.amount_to_collect, 1450);

  const redx = buildCourierRequest({ provider: 'redx', access_token: 'tok', delivery_area_id: '1' }, PARCEL);
  assert.equal(redx.url, 'https://openapi.redx.com.bd/v1.0.0-beta/parcel');
  assert.equal(redx.headers['API-ACCESS-TOKEN'], 'Bearer tok');
  assert.equal(redx.body.parcel_weight, 800);
  assert.equal(redx.body.merchant_invoice_id, 'INV-1001');
  assert.equal(redx.body.cash_collection_amount, 1450);
});

test('an incomplete parcel is rejected before any network call', () => {
  const result = buildCourierRequest(
    { provider: 'steadfast', api_key: 'ak', secret_key: 'sk' },
    { order_id: 'INV-1' },
  );
  assert.equal(result.ok, false);
  assert.equal(result.error, 'courier_parcel_incomplete');
  assert.deepEqual(result.missing, ['recipient_name', 'recipient_phone', 'recipient_address']);
});

test('tracking codes come from the provider response, never from a local generator', () => {
  assert.deepEqual(
    readTracking({ consignment: { consignment_id: 123, tracking_code: 'STDF-999' } }, 'steadfast'),
    { tracking_code: 'STDF-999', tracking_url: 'https://steadfast.com.bd/t/STDF-999', consignment_id: '123' },
  );
  assert.equal(readTracking({ data: { consignment_id: 'PTH-77' } }, 'pathao').tracking_code, 'PTH-77');
  assert.equal(readTracking({ tracking_id: 'REDX-5' }, 'redx').tracking_code, 'REDX-5');
  assert.equal(readTracking({}, 'steadfast').tracking_code, '');
});

test('bookCourier returns the real tracking code and surfaces provider errors', async () => {
  const okFetch = async () => new Response(JSON.stringify({ status: 200, consignment: { consignment_id: 55, tracking_code: 'STDF-55' } }), { status: 200 });
  const booked = await bookCourier({ provider: 'steadfast', api_key: 'ak', secret_key: 'sk' }, PARCEL, { fetchImpl: okFetch });
  assert.equal(booked.ok, true);
  assert.equal(booked.tracking_code, 'STDF-55');
  assert.match(booked.tracking_url, /steadfast\.com\.bd/);

  const failFetch = async () => new Response(JSON.stringify({ message: 'Invalid api key' }), { status: 401 });
  const rejected = await bookCourier({ provider: 'steadfast', api_key: 'ak', secret_key: 'sk' }, PARCEL, { fetchImpl: failFetch });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'courier_api_error');
  assert.equal(rejected.message, 'Invalid api key');
  assert.equal(rejected.tracking_code, undefined);

  const emptyFetch = async () => new Response(JSON.stringify({ status: 200 }), { status: 200 });
  const noTracking = await bookCourier({ provider: 'redx', access_token: 't', delivery_area_id: '1' }, PARCEL, { fetchImpl: emptyFetch });
  assert.equal(noTracking.ok, false);
  assert.equal(noTracking.error, 'courier_tracking_missing');
});

test('the per-product-type switches decide auto-booking', () => {
  assert.deepEqual(shouldAutoBook('physical_cod', { full_cod: true }), { auto: true, switch: 'full_cod', reason: 'auto_on' });
  assert.deepEqual(shouldAutoBook('physical_advance', { full_cod: true }), { auto: false, switch: 'partial_cod', reason: 'auto_off' });
  assert.deepEqual(shouldAutoBook('physical_full_payment', { prepaid: true }), { auto: true, switch: 'prepaid', reason: 'auto_on' });
  assert.equal(shouldAutoBook('digital', { prepaid: true }).auto, false);
  assert.equal(shouldAutoBook('physical_cod', { full_cod: 'false' }).auto, false);
});

test('the internal auto-book signature is HMAC-SHA256 verified', async () => {
  const fields = { brand: '12-000800', orderId: 'INV-1', productType: 'physical_cod', ts: '1766563200' };
  const signature = await signCourierAuto(SECRET, fields);
  assert.equal(await verifyCourierAuto(SECRET, fields, signature), true);
  assert.equal(await verifyCourierAuto(SECRET, { ...fields, orderId: 'INV-2' }, signature), false);
  assert.equal(await verifyCourierAuto('', fields, signature), false);
  assert.match(courierAutoSignatureText(fields), /^courier-auto\|12-000800\|INV-1\|physical_cod\|1766563200$/);
});

test('courierStatusView never leaks the stored keys', () => {
  const view = courierStatusView({ provider: 'steadfast', api_key: 'ak', secret_key: 'sk' });
  assert.equal(view.ready, true);
  assert.equal(view.has_api_key, true);
  assert.equal(view.has_secret_key, true);
  assert.equal(JSON.stringify(view).includes('"ak"'), false);
  assert.equal(JSON.stringify(view).includes('"sk"'), false);
});

test('low stock alert + threshold drive the dashboard warning', () => {
  assert.equal(normalizeLowStockThreshold(''), 5);
  assert.equal(normalizeLowStockThreshold('3'), 3);
  assert.equal(normalizeLowStockThreshold(0), 5);

  const low = lowStockState({ stock: 2, low_stock_threshold: 3 });
  assert.equal(low.enabled, true);
  assert.equal(low.low, true);
  assert.equal(low.threshold, 3);

  const off = lowStockState({ stock: 2, low_stock_threshold: 3, low_stock_alert: false });
  assert.equal(off.enabled, false);
  assert.equal(off.low, false);

  const unlimited = lowStockState({ stock: -1 });
  assert.equal(unlimited.low, false);

  const view = stockView({ stock: 1, low_stock_threshold: 2 });
  assert.equal(view.low_stock, true);
  assert.equal(view.low_stock_alert, true);
  assert.equal(view.low_stock_threshold, 2);
});

test('stock_block_when_zero blocks checkout only at zero', () => {
  assert.equal(stockBlocksCheckout({ stock: 0, stock_block_when_zero: true }), true);
  assert.equal(stockBlocksCheckout({ stock: 0, stock_block_when_zero: false }), false);
  assert.equal(stockBlocksCheckout({ stock: 4, stock_block_when_zero: true }), false);
  assert.equal(stockBlocksCheckout({ stock: -1, stock_block_when_zero: true }), false);
});

test('gadget authenticity accepts exactly original / master_copy / copy', () => {
  assert.deepEqual([...AUTHENTICITY_TYPES], ['original', 'master_copy', 'copy']);
  assert.equal(normalizeAuthenticityType('Master Copy'), 'master_copy');
  assert.equal(normalizeAuthenticityType('ORIGINAL'), 'original');
  assert.equal(normalizeAuthenticityType('copy'), 'copy');
  assert.equal(normalizeAuthenticityType('refurbished'), '');

  assert.deepEqual(authenticityView({ product_type: 'gadget', authenticity_type: 'copy' }), {
    required: true,
    type: 'copy',
    label: 'Copy',
  });
  assert.deepEqual(authenticityView({ product_type: 'physical', authenticity_type: 'copy' }), {
    required: false,
    type: '',
    label: '',
  });
});
