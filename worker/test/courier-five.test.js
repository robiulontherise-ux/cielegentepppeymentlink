import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COURIER_ENDPOINTS,
  COURIER_PROVIDERS,
  COURIER_SETUP_GUIDES,
  buildCourierRequest,
  courierStatusView,
  missingCourierCredentials,
  normalizeCourierConfig,
  normalizeCourierProvider,
  readTracking,
} from '../middle-worker/src/courier.js';

const PARCEL = {
  order_id: 'INV-500',
  recipient_name: 'Karim Rahman',
  recipient_phone: '01700000000',
  recipient_address: 'House 12, Road 5, Dhanmondi, Dhaka',
  cod_amount: 1200,
  weight: 0.8,
};

test('all five Bangladesh couriers are registered', () => {
  assert.deepEqual([...COURIER_PROVIDERS], ['steadfast', 'pathao', 'redx', 'paperfly', 'ecourier']);
  assert.equal(normalizeCourierProvider('Paperfly'), 'paperfly');
  assert.equal(normalizeCourierProvider('ECOURIER'), 'ecourier');
  assert.ok(COURIER_SETUP_GUIDES.paperfly.bn.includes('paperflykey'));
  assert.ok(COURIER_SETUP_GUIDES.ecourier.bn.includes('API'));
});

test('paperfly needs paperflykey + merchant username/password', () => {
  assert.deepEqual(
    missingCourierCredentials({ provider: 'paperfly', paperfly_key: 'k' }),
    ['merchant_username', 'merchant_password'],
  );
  const request = buildCourierRequest(
    { provider: 'paperfly', paperfly_key: 'pk', merchant_username: 'user', merchant_password: 'pass', store_id: 'Store' },
    PARCEL,
  );
  assert.equal(request.ok, true);
  assert.equal(request.url, COURIER_ENDPOINTS.paperfly);
  assert.equal(request.headers.paperflykey, 'pk');
  assert.equal(request.headers.username, 'user');
  assert.equal(request.headers.password, 'pass');
  assert.equal(request.body.orderRef, 'INV-500');
  assert.equal(request.body.recipientName, 'Karim Rahman');
  assert.equal(request.body.packagePrice, 1200);
});

test('ecourier uses API-USER / API-KEY / API-SECRET headers', () => {
  assert.deepEqual(
    missingCourierCredentials({ provider: 'ecourier', api_key: 'k', secret_key: 's' }),
    ['store_id'],
  );
  const request = buildCourierRequest(
    { provider: 'ecourier', store_id: 'user-1', api_key: 'akey', secret_key: 'asecret' },
    PARCEL,
  );
  assert.equal(request.ok, true);
  assert.equal(request.url, 'https://api.ecourier.com.bd/api/order/add-order');
  assert.equal(request.headers['API-USER'], 'user-1');
  assert.equal(request.headers['API-KEY'], 'akey');
  assert.equal(request.headers['API-SECRET'], 'asecret');
  assert.equal(request.body.recipient_mobile, '01700000000');
});

test('paperfly + ecourier tracking ids are read from the real response shapes', () => {
  const pf = readTracking({ success: true, data: { tracking_number: 'PF-7788', orderRef: 'INV-500' } }, 'paperfly');
  assert.equal(pf.tracking_code, 'PF-7788');
  assert.match(pf.tracking_url, /PF-7788/);

  const ec = readTracking({ success: true, data: [{ id: 42, tracking_id: 'EC-9900' }] }, 'ecourier');
  assert.equal(ec.tracking_code, 'EC-9900');
  assert.equal(ec.consignment_id, '42');
});

test('missing paperfly/ecourier credentials never produce a fake tracking code', () => {
  const blocked = buildCourierRequest({ provider: 'paperfly', paperfly_key: 'pk' }, PARCEL);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.error, 'courier_credentials_missing');
  assert.deepEqual(blocked.missing, ['merchant_username', 'merchant_password']);

  const view = courierStatusView({ provider: 'ecourier', store_id: 'u', api_key: 'k' });
  assert.equal(view.ready, false);
  assert.deepEqual(view.missing, ['secret_key']);
  assert.equal(view.setup_guide.label, 'eCourier');
});

test('courier config keeps the new paperfly credentials trimmed', () => {
  const config = normalizeCourierConfig({
    provider: 'paperfly',
    paperfly_key: '  pk  ',
    merchant_username: '  user ',
    merchant_password: ' pass ',
  });
  assert.equal(config.paperfly_key, 'pk');
  assert.equal(config.merchant_username, 'user');
  assert.equal(config.merchant_password, 'pass');
});
