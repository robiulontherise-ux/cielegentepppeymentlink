import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BULK_PRINT_MAX_ORDERS,
  isPhysicalFulfillmentOrder,
} from '../shared/courierAuto.js';
import {
  buildCourierRequest,
  buildCustomCourierPayload,
  normalizeCourierConfig,
  normalizeParcel,
} from '../middle-worker/src/courier.js';
import {
  consumeNotificationCredit,
  sendOrderNotification,
} from '../shared/orderNotification.js';
import {
  handleOrderNotifyQueue,
  handleSocialPaidConfirm,
} from '../checkout-worker/src/order-notify-queue.js';
import {
  PAY_READ_ROUTES,
  PAY_WRITE_ROUTES,
  courierParcelRows,
  toMiddleCourierConfig,
} from '../shared/sectionPay.js';
import { normalizeCourierBooking } from '../shared/sectionStore.js';
import { encryptSecret, socialConfigKey } from '../shared/socialAgent.js';

function memoryKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      return {
        keys: Array.from(store.keys()).filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
      };
    },
    dump() {
      return store;
    },
  };
}

function mockCreditsDo(initialBalance = 1) {
  let balance = initialBalance;
  const calls = [];
  return {
    get balance() {
      return balance;
    },
    calls,
    idFromName(name) {
      return name;
    },
    get(id) {
      return {
        async fetch(req) {
          const url = new URL(req.url);
          const body = await req.json().catch(() => ({}));
          calls.push({ id, path: url.pathname, body });
          if (url.pathname === '/consume') {
            const amount = Number(body.amount || 1);
            if (balance < amount) {
              return new Response(JSON.stringify({ ok: false, error: 'insufficient_credits', credits: balance }), {
                status: 402,
                headers: { 'content-type': 'application/json' },
              });
            }
            balance -= amount;
            return new Response(JSON.stringify({ ok: true, credits: balance }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ ok: true, credits: balance }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        },
      };
    },
  };
}

function buildSectionEnv({ credits = null, invoices = [], seedPay = {}, seedBrand = {} } = {}) {
  const brandId = 'brand_phys_1';
  const clientId = 'client_1';
  const payKv = memoryKv(seedPay);
  const brandKv = memoryKv({
    [`brand:${clientId}:${brandId}`]: {
      id: brandId,
      client_id: clientId,
      name: 'RSG Shop',
      brand_unique_code: '2-000001',
      currency: 'BDT',
      whatsapp_notifications_enabled: true,
      order_notification_telegram: true,
      order_notification_email: true,
    },
    'brand:2-000001': {
      brand_unique_code: '2-000001',
      name: 'RSG Shop',
      hostname: 'rsg.socialagent.site',
      whatsapp_notifications_enabled: true,
      order_notification_telegram: true,
      order_notification_email: true,
    },
    ...seedBrand,
  });

  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: payKv,
    BRAND_KV: brandKv,
    HMAC_SECRET: 'test-hmac-secret-0123456789abcdef0123456789',
    AI_CREDITS_DO: credits || undefined,
    BAILEYS_BRIDGE_WORKER: {
      async fetch() {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
    CHECKOUT_WORKER: {
      async fetch(req) {
        const url = new URL(req.url);
        if (url.pathname === '/internal/section/invoices/list') {
          return new Response(JSON.stringify({ ok: true, rows: invoices }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    },
  };
  return {
    env,
    payKv,
    brandKv,
    clientId,
    brandId,
    auth: { clientId, client_id: clientId, user_id: clientId, role: 'client' },
  };
}

function findRoute(routes, method, path) {
  const route = routes.find((r) => r.method === method && r.path === path);
  assert.ok(route, `Route ${method} ${path} should exist`);
  return route;
}

test('isPhysicalFulfillmentOrder strictly includes physical orders and blocks digital/courses/links', () => {
  // Allowed physical types
  for (const product_type of ['physical', 'physical_cod', 'physical_advance', 'physical_full_payment', 'full_cod', 'partial_cod', 'just_form']) {
    assert.equal(isPhysicalFulfillmentOrder({ product_type }), true, `${product_type} must be allowed`);
  }
  assert.equal(isPhysicalFulfillmentOrder({ product_category: 'ecommerce' }), true);
  assert.equal(isPhysicalFulfillmentOrder({ consignment_id: 'SF-123' }), true);

  // Blocked digital / course / link orders (even if consignment_id is set)
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'digital' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'digital_download', consignment_id: 'BAD-1' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'course' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'edtech_live' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'physical', course_id: 'course_99' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'physical', drive_url: 'https://drive.google.com/file/d/abc' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'physical', telegram_invite_link: 'https://t.me/+xyz' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_type: 'physical', digital_access_url: 'https://example.com/dl' }), false);
  assert.equal(isPhysicalFulfillmentOrder({ product_category: 'digital', consignment_id: 'BAD-2' }), false);
});

test('courier payloads match Steadfast, Pathao, RedX (grams + pickup_store_id), international dimensions, and Custom Courier specs', () => {
  const baseParcel = normalizeParcel({
    order_id: 'INV-1001',
    recipient_name: 'Rahim Ahmed',
    recipient_phone: '01711223344',
    recipient_address: 'House 12, Dhanmondi, Dhaka',
    recipient_city: 'Dhaka',
    recipient_postal_code: '1209',
    recipient_country: 'GB',
    cod_amount: 1450,
    declared_value: 1450,
    weight: 0.75,
    length: 25,
    width: 15,
    height: 12,
    note: 'Fragile item',
    order_items: [
      { name: 'Shirt', quantity: 2 },
      { name: 'Cap', quantity: 1 },
    ],
  });

  // 1. Steadfast
  const sfReq = buildCourierRequest(normalizeCourierConfig({ provider: 'steadfast', api_key: 'k', secret_key: 's' }), baseParcel);
  assert.equal(sfReq.body.invoice, 'INV-1001');
  assert.equal(sfReq.body.recipient_name, 'Rahim Ahmed');
  assert.equal(sfReq.body.recipient_phone, '01711223344');
  assert.equal(sfReq.body.cod_amount, 1450);
  assert.equal(sfReq.body.note, 'Fragile item');

  // 2. Pathao (item_quantity sums order_items quantities = 3)
  const pathaoReq = buildCourierRequest(normalizeCourierConfig({ provider: 'pathao', access_token: 'tok', store_id: '99' }), baseParcel);
  assert.equal(pathaoReq.body.store_id, 99);
  assert.equal(pathaoReq.body.merchant_order_id, 'INV-1001');
  assert.equal(pathaoReq.body.item_quantity, 3);
  assert.equal(pathaoReq.body.item_weight, 0.75);
  assert.equal(pathaoReq.body.amount_to_collect, 1450);

  // 3. RedX (weight in GRAMS = 750, pickup_store_id, instruction)
  const redxCfg = normalizeCourierConfig({ provider: 'redx', access_token: 'tok', delivery_area_id: '1', pickup_store_id: '8821' });
  const redxReq = buildCourierRequest(redxCfg, baseParcel);
  assert.equal(redxReq.body.parcel_weight, 750);
  assert.equal(redxReq.body.delivery_area_id, 1);
  assert.equal(redxReq.body.pickup_store_id, 8821);
  assert.equal(redxReq.body.instruction, 'Fragile item');
  assert.equal(redxReq.body.cash_collection_amount, 1450);
  assert.equal(redxReq.body.merchant_invoice_id, 'INV-1001');

  // 4. International couriers send configurable L×W×H dimensions
  const shipper = {
    shipper_name: 'RSG',
    shipper_phone: '+8801711000000',
    shipper_street: 'Road 1',
    shipper_city: 'Dhaka',
    shipper_postal_code: '1212',
    shipper_country_code: 'BD',
  };
  const dhlReq = buildCourierRequest(normalizeCourierConfig({ provider: 'dhl', api_key: 'k', secret_key: 's', account_number: '1', ...shipper }), baseParcel);
  assert.deepEqual(dhlReq.body.content.packages[0].dimensions, { length: 25, width: 15, height: 12 });

  const fedexReq = buildCourierRequest(normalizeCourierConfig({ provider: 'fedex', access_token: 'tok', account_number: '1', ...shipper }), baseParcel);
  assert.deepEqual(fedexReq.body.requestedShipment.requestedPackageLineItems[0].dimensions, { length: 25, width: 15, height: 12, units: 'CM' });

  const upsReq = buildCourierRequest(normalizeCourierConfig({ provider: 'ups', access_token: 'tok', account_number: '1', ...shipper }), baseParcel);
  assert.deepEqual(upsReq.body.ShipmentRequest.Shipment.Package[0].Dimensions, {
    UnitOfMeasurement: { Code: 'CM' },
    Length: '25',
    Width: '15',
    Height: '12',
  });

  const aramexReq = buildCourierRequest(normalizeCourierConfig({
    provider: 'aramex',
    merchant_username: 'u',
    merchant_password: 'p',
    account_number: '1',
    account_pin: '2',
    account_entity: 'DAC',
    account_country_code: 'BD',
    ...shipper,
  }), baseParcel);
  assert.deepEqual(aramexReq.body.Shipments[0].Details.Dimensions, { Length: 25, Width: 15, Height: 12, Unit: 'CM' });

  // 5. Custom Courier dot-path payload with weight_grams
  const customPayload = buildCustomCourierPayload(baseParcel, {
    invoice_id: 'meta.invoice',
    customer_name: 'receiver.full_name',
    weight_grams: 'parcel.grams',
    cod_due: 'parcel.cod',
  });
  assert.deepEqual(customPayload, {
    meta: { invoice: 'INV-1001' },
    receiver: { full_name: 'Rahim Ahmed' },
    parcel: { grams: 750, cod: 1450 },
  });

  // toMiddleCourierConfig preserves pickup_store_id for RedX
  const syncedRedx = toMiddleCourierConfig({ provider: 'redx', config: { pickup_store_id: '8821' } }, {}, {});
  assert.equal(syncedRedx.pickup_store_id, '8821');
});

test('GET /courier-bookings and courierParcelRows exclude digital, course, Drive, and Telegram orders', async () => {
  const seedClientId = 'client_1';
  const seedBrandId = 'brand_phys_1';
  const { env, clientId, brandId, auth } = buildSectionEnv({
    seedPay: {
      [`section:pay:${seedClientId}:courier_bookings`]: {
        rows: [
          normalizeCourierBooking({ id: 'cb_phys', brand_id: seedBrandId, product_type: 'physical_cod', recipient_name: 'Buyer 1', recipient_phone: '01700000001' }),
          normalizeCourierBooking({ id: 'cb_dig', brand_id: seedBrandId, product_type: 'digital', recipient_name: 'Buyer 2', recipient_phone: '01700000002', consignment_id: 'LEAK-1' }),
        ],
      },
    },
    invoices: [
      { id: 'inv_cod', product_type: 'physical_cod', customer_name: 'COD User', customer_phone: '01711111111', amount: 800 },
      { id: 'inv_adv', product_type: 'physical_advance', customer_name: 'Adv User', customer_phone: '01722222222', amount: 1200 },
      { id: 'inv_course', product_type: 'course', course_id: 'c1', customer_name: 'Student', customer_phone: '01733333333', amount: 500 },
      { id: 'inv_drive', product_type: 'physical', drive_url: 'https://drive.google.com/x', customer_name: 'Drive Buyer', customer_phone: '01744444444' },
      { id: 'inv_tg', product_type: 'physical', telegram_invite_link: 'https://t.me/+abc', customer_name: 'TG Buyer', customer_phone: '01755555555' },
    ],
  });

  const route = findRoute(PAY_READ_ROUTES, 'GET', '/courier-bookings');
  const res = await route.handler({ env, auth, clientId, query: { brand_id: brandId } });
  assert.equal(res.ok, true);
  assert.deepEqual(res.rows.map((r) => r.id), ['cb_phys']);
  assert.deepEqual(res.invoices.map((r) => r.id), ['inv_cod', 'inv_adv']);

  const merged = courierParcelRows(res.rows, res.invoices);
  assert.equal(merged.some((r) => r.id === 'cb_dig' || r.id === 'inv_course' || r.id === 'inv_drive' || r.id === 'inv_tg'), false);
});

test('POST /courier-bookings manual_book persists fields, rejects digital orders, and respects credit balance', async () => {
  const zeroCredits = mockCreditsDo(0);
  const { env, clientId, brandId, auth } = buildSectionEnv({ credits: zeroCredits });
  const writeRoute = findRoute(PAY_WRITE_ROUTES, 'POST', '/courier-bookings');

  // Reject digital order
  const digitalRes = await writeRoute.handler({
    env,
    auth,
    clientId,
    body: {
      op: 'manual_book',
      brand_id: brandId,
      product_type: 'digital',
      courier: 'steadfast',
      consignment_id: 'SF-DIGITAL',
      recipient_name: 'Digital User',
      recipient_phone: '01711223344',
    },
  });
  assert.equal(digitalRes.status, 400);

  // Manual booking with send_tracking_notification when credits = 0
  const bookedRes = await writeRoute.handler({
    env,
    auth,
    clientId,
    body: {
      op: 'manual_book',
      brand_id: brandId,
      id: 'inv_m1',
      invoice_id: 'INV-M1',
      product_type: 'physical_cod',
      courier: 'redx',
      consignment_id: 'REDX-9901',
      weight: 1.25,
      note: 'Leave at reception',
      tracking_url: 'https://redx.com.bd/track/REDX-9901',
      recipient_name: 'Karim',
      recipient_phone: '01799887766',
      recipient_address: 'Banani, Dhaka',
      cod_amount: 1500,
      send_tracking_notification: true,
    },
  });
  assert.equal(bookedRes.ok, true);
  assert.equal(bookedRes.row.courier_status, 'booked');
  assert.equal(bookedRes.row.manual_booking, true);
  assert.equal(bookedRes.row.weight, 1.25);
  assert.equal(bookedRes.row.note, 'Leave at reception');
  assert.equal(bookedRes.row.consignment_id, 'REDX-9901');
  // Blocked cleanly at 0 credits — tracking_sent stays false!
  assert.equal(bookedRes.row.tracking_sent, false);
  assert.equal(bookedRes.notification.whatsapp.error, 'insufficient_credits');

  // Now retry with 2 credits available -> deducts credit & marks tracking_sent: true
  const twoCredits = mockCreditsDo(2);
  const envWithCredits = { ...env, AI_CREDITS_DO: twoCredits };
  const sentRes = await writeRoute.handler({
    env: envWithCredits,
    auth,
    clientId,
    body: {
      op: 'manual_book',
      brand_id: brandId,
      id: 'inv_m1',
      invoice_id: 'INV-M1',
      product_type: 'physical_cod',
      courier: 'redx',
      consignment_id: 'REDX-9901',
      recipient_name: 'Karim',
      recipient_phone: '01799887766',
      send_tracking_notification: true,
    },
  });
  assert.equal(sentRes.ok, true);
  assert.equal(sentRes.row.tracking_sent, true);
  assert.ok(sentRes.row.tracking_sent_at);
  assert.equal(twoCredits.balance, 1);
});

test('notification credit check blocks WhatsApp, Telegram, Messenger, and Instagram DM at 0 credits', async () => {
  const zero = mockCreditsDo(0);
  const envZero = {
    AI_CREDITS_DO: zero,
    INTERNAL_AI_SECRET: 'sec',
    TELEGRAM_BOT_TOKEN: 'bot-tok',
    BAILEYS_BRIDGE_WORKER: { async fetch() { throw new Error('Should not send when credits=0'); } },
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: memoryKv(),
  };

  for (const ch of ['whatsapp', 'telegram', 'messenger', 'instagram']) {
    const res = await consumeNotificationCredit(envZero, '2-000001', ch, { requireCredits: true });
    assert.equal(res.ok, false, `${ch} must be blocked at 0 credits`);
    assert.equal(res.error, 'insufficient_credits');
  }

  // Email stays free
  const emailRes = await consumeNotificationCredit(envZero, '2-000001', 'email', { requireCredits: true });
  assert.equal(emailRes.ok, true);
  assert.equal(emailRes.charged, false);

  // sendOrderNotification blocks WhatsApp + Telegram when balance is 0
  const notifRes = await sendOrderNotification(envZero, {
    invoice: {
      invoice_no: 'INV-ZERO',
      brand_unique_code: '2-000001',
      product_type: 'physical_cod',
      customer_phone: '01711223344',
      customer_telegram_chat_id: '999888',
    },
    brand: { name: 'Shop', brandUniqueCode: '2-000001' },
    settings: {
      whatsapp_notifications_enabled: true,
      order_notification_telegram: true,
      routing_strategy: 'send_all',
    },
    requireCredits: true,
  });
  assert.equal(notifRes.whatsapp.error, 'insufficient_credits');
  assert.equal(notifRes.telegram.error, 'insufficient_credits');

  // Social DM confirmation (Messenger + Instagram) blocks at 0 credits & queue acks cleanly
  const encKey = '0123456789abcdef0123456789abcdef01234567';
  const brandKv = memoryKv();
  const socialEnv = {
    ...envZero,
    BRAND_KV: brandKv,
    HMAC_SECRET: encKey,
  };
  const encryptedToken = await encryptSecret(socialEnv, 'page-token-live');
  await brandKv.put(socialConfigKey('2-000001'), JSON.stringify({
    brand_unique_code: '2-000001',
    webhook_code: 'wh_test_code_0123456789abcd',
    channels: {
      messenger: { page_access_token: encryptedToken },
      instagram: { page_access_token: encryptedToken },
    },
  }));

  const socialBlocked = await handleSocialPaidConfirm(socialEnv, {
    brand_unique_code: '2-000001',
    invoice_no: 'INV-SOC-1',
    channel: 'messenger',
    chat_id: 'psid_123',
  });
  assert.equal(socialBlocked.ok, false);
  assert.equal(socialBlocked.error, 'insufficient_credits');

  let acked = false;
  await handleOrderNotifyQueue({
    messages: [{
      body: {
        kind: 'social_paid_confirm',
        brand_unique_code: '2-000001',
        invoice_no: 'INV-SOC-2',
        channel: 'instagram',
        chat_id: 'igsid_123',
      },
      attempts: 1,
      ack() { acked = true; },
      retry() { throw new Error('Should ack rather than DLQ-retry when credits=0'); },
    }],
  }, socialEnv);
  assert.equal(acked, true);
});

test('POST /courier-bookings bulk_print enforces max-100 cap and persists printed + printed_at', async () => {
  const { env, clientId, brandId, auth } = buildSectionEnv();
  const writeRoute = findRoute(PAY_WRITE_ROUTES, 'POST', '/courier-bookings');
  const readRoute = findRoute(PAY_READ_ROUTES, 'GET', '/courier-bookings');

  // 101 orders -> 400 bulk_print_limit_exceeded
  const tooManyIds = Array.from({ length: BULK_PRINT_MAX_ORDERS + 1 }, (_, i) => `ord_${i + 1}`);
  const blockedRes = await writeRoute.handler({
    env,
    auth,
    clientId,
    body: { op: 'bulk_print', brand_id: brandId, ids: tooManyIds },
  });
  assert.equal(blockedRes.status, 400);
  const blockedJson = await blockedRes.json();
  assert.equal(blockedJson.error, 'bulk_print_limit_exceeded');

  // 100 orders -> succeeds & persists printed: true + printed_at
  const validRows = Array.from({ length: BULK_PRINT_MAX_ORDERS }, (_, i) => ({
    id: `ord_${i + 1}`,
    invoice_id: `INV-${i + 1}`,
    product_type: 'physical_cod',
    recipient_name: `Customer ${i + 1}`,
    recipient_phone: `0170000${String(i).padStart(4, '0')}`,
    recipient_address: 'Dhaka',
    cod_amount: 500,
  }));
  const printRes = await writeRoute.handler({
    env,
    auth,
    clientId,
    body: {
      op: 'bulk_print',
      brand_id: brandId,
      ids: validRows.map((r) => r.id),
      rows: validRows,
    },
  });
  assert.equal(printRes.ok, true);
  assert.equal(printRes.printed_count, 100);
  assert.ok(printRes.printed_at);
  assert.equal(printRes.max_limit, 100);

  // Persisted across subsequent GET /courier-bookings
  const fetched = await readRoute.handler({ env, auth, clientId, query: { brand_id: brandId } });
  assert.equal(fetched.rows.length, 100);
  assert.equal(fetched.rows.every((r) => r.printed === true && Boolean(r.printed_at)), true);
});
