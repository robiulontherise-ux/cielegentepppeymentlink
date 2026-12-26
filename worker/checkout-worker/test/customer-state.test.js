// CustomerStateObject core — the 15-minute auto-cancel, the manual Cancel (Customer DO +
// Invoice DO sync), the never-cancel-a-paid-order rule, the course access list and the
// Admin-controlled category features / join_live_class access.
//
// `node --test test/customer-state.test.js` (the DO class itself is covered by the
// checkoutworker deploy; its pure state machine is what these tests pin down).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_CANCEL_REASON,
  CUSTOMER_PENDING_TTL_MS,
  cancelCustomerOrder,
  createCustomerState,
  customerObjectName,
  customerOrderView,
  expireDueCustomerOrders,
  grantCourseAccess,
  isPermanentOrder,
  listCustomerAccess,
  listCustomerOrders,
  markCustomerOrderPaid,
  nextCustomerAlarmAt,
  normalizeCustomerIdentity,
  sanitizeCustomerState,
  upsertCustomerOrder,
} from '../src/customer-state-core.js';
import { applyStockRelease, planStockRelease } from '../src/inventory-release.js';
import {
  customerFeatureView,
  isFeatureEnabled,
  liveClassAccess,
  normalizeCategoryFeatures,
} from '../../shared/sectionStore.js';

const BRAND = 'brand-1';
const CLIENT = 'client-1';
const BRAND_CODE = '12-000800';
const T0 = Date.parse('2026-12-26T10:00:00.000Z');

function seedState() {
  return sanitizeCustomerState(createCustomerState({
    brand_id: BRAND,
    brand_unique_code: BRAND_CODE,
    client_id: CLIENT,
    identity: 'email:buyer@example.com',
    email: 'buyer@example.com',
  }));
}

function pendingOrder(overrides = {}) {
  return {
    order_id: 'ORD-1',
    invoice_no: 'ORD-1',
    product_name: 'Physics Course',
    product_type: 'digital',
    course_id: 'course-1',
    amount: 500,
    currency: 'BDT',
    customer_name: 'Buyer',
    created_at: new Date(T0).toISOString(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// identity + object naming
// ---------------------------------------------------------------------------

test('identity is email:<addr> or tg:<chat_id>, and the DO name is brand:identity', () => {
  assert.equal(normalizeCustomerIdentity({ email: 'Buyer@Example.com' }), 'email:buyer@example.com');
  assert.equal(normalizeCustomerIdentity({ telegramChatId: '123456' }), 'tg:123456');
  assert.equal(normalizeCustomerIdentity({ email: 'bad' }), '');
  assert.equal(customerObjectName(BRAND, 'email:buyer@example.com'), `${BRAND}:email:buyer@example.com`);
  assert.equal(customerObjectName(BRAND, 'tg:98765'), `${BRAND}:tg:98765`);
  assert.equal(customerObjectName('', 'email:buyer@example.com'), '');
  assert.equal(customerObjectName(BRAND, 'nonsense'), '');
});

// ---------------------------------------------------------------------------
// 15-minute auto-cancel alarm
// ---------------------------------------------------------------------------

test('a pending order is scheduled exactly 15 minutes out and arms the alarm', () => {
  const result = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  assert.equal(result.ok, true);
  assert.equal(result.created, true);
  assert.equal(result.order.status, 'pending');
  const expected = new Date(T0 + CUSTOMER_PENDING_TTL_MS).toISOString();
  assert.equal(result.order.auto_cancel_at, expected);
  assert.equal(nextCustomerAlarmAt(result.state), Date.parse(expected));
});

test('an unpaid order is auto-cancelled after 15 minutes (cancel_reason auto_15m_timeout)', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const fourteen = expireDueCustomerOrders(created.state, T0 + 14 * 60 * 1000);
  assert.equal(fourteen.cancelled.length, 0, 'not before the window');

  const fifteen = expireDueCustomerOrders(created.state, T0 + CUSTOMER_PENDING_TTL_MS);
  assert.equal(fifteen.cancelled.length, 1);
  assert.equal(fifteen.cancelled[0].status, 'cancelled');
  assert.equal(fifteen.cancelled[0].cancel_reason, AUTO_CANCEL_REASON);
  assert.equal(fifteen.cancelled[0].auto_cancel_at, '');
  assert.equal(nextCustomerAlarmAt(fifteen.state), 0, 'the alarm is cleared');
});

test('a verified / paid / permanent order is NEVER auto-cancelled', () => {
  for (const status of ['paid', 'verified', 'permanent', 'confirmed', 'completed']) {
    const created = upsertCustomerOrder(seedState(), pendingOrder({ status }), T0);
    assert.equal(created.order.status, status);
    assert.equal(created.order.auto_cancel_at, '', `${status} has no auto-cancel window`);
    assert.equal(nextCustomerAlarmAt(created.state), 0);
    const later = expireDueCustomerOrders(created.state, T0 + 10 * 24 * 60 * 60 * 1000);
    assert.equal(later.cancelled.length, 0, `${status} survives the alarm`);
    assert.equal(later.state.orders['ORD-1'].status, status);
  }
});

test('markCustomerOrderPaid clears the window and keeps the order paid', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const paid = markCustomerOrderPaid(created.state, 'ORD-1', { paid_at: new Date(T0 + 60_000).toISOString() }, T0 + 60_000);
  assert.equal(paid.ok, true);
  assert.equal(paid.order.status, 'paid');
  assert.equal(paid.order.auto_cancel_at, '');
  assert.equal(nextCustomerAlarmAt(paid.state), 0);
  const later = expireDueCustomerOrders(paid.state, T0 + 60 * 60 * 1000);
  assert.equal(later.cancelled.length, 0);
  assert.equal(later.state.orders['ORD-1'].status, 'paid');
});

test('a late duplicate create can never downgrade a paid order', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const paid = markCustomerOrderPaid(created.state, 'ORD-1', {}, T0 + 1000);
  const again = upsertCustomerOrder(paid.state, pendingOrder(), T0 + 2000);
  assert.equal(again.order.status, 'paid');
  assert.equal(again.created, false);
});

// ---------------------------------------------------------------------------
// manual Cancel (Customer DO + InvoiceStoreObject sync)
// ---------------------------------------------------------------------------

test('a manual cancel cancels the pending order and reports the invoice sync', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const cancelled = cancelCustomerOrder(created.state, 'ORD-1', { reason: 'customer_cancelled', now: T0 + 5 * 60 * 1000 });
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.already, false);
  assert.equal(cancelled.order.status, 'cancelled');
  assert.equal(cancelled.order.cancel_reason, 'customer_cancelled');
  assert.equal(cancelled.order.auto_cancel_at, '');
  assert.equal(nextCustomerAlarmAt(cancelled.state), 0);
  // The DO syncs this exact order into InvoiceStoreObject / BrandInvoiceObject.
  assert.equal(cancelled.order.invoice_no, 'ORD-1');
});

test('a paid order can not be cancelled by the customer', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder({ status: 'paid' }), T0);
  const cancelled = cancelCustomerOrder(created.state, 'ORD-1', { reason: 'customer_cancelled', now: T0 + 1000 });
  assert.equal(cancelled.ok, false);
  assert.equal(cancelled.error, 'order_not_cancellable');
  assert.equal(cancelled.state.orders['ORD-1'].status, 'paid');
});

test('cancelling twice is idempotent and never re-cancels', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const first = cancelCustomerOrder(created.state, 'ORD-1', { now: T0 + 1000 });
  const second = cancelCustomerOrder(first.state, 'ORD-1', { now: T0 + 2000 });
  assert.equal(second.ok, true);
  assert.equal(second.already, true);
  assert.equal(second.state.orders['ORD-1'].status, 'cancelled');
});

test('cancelling an unknown order is order_not_found', () => {
  const result = cancelCustomerOrder(seedState(), 'NOPE', {});
  assert.equal(result.ok, false);
  assert.equal(result.error, 'order_not_found');
});

test('order views expose the cancellable flag the portal renders', () => {
  const created = upsertCustomerOrder(seedState(), pendingOrder(), T0);
  const orders = listCustomerOrders(created.state);
  assert.equal(orders.length, 1);
  assert.equal(orders[0].cancellable, true);
  assert.equal(orders[0].is_permanent, false);

  const paid = markCustomerOrderPaid(created.state, 'ORD-1', {}, T0 + 1000);
  const paidView = customerOrderView(paid.order);
  assert.equal(paidView.cancellable, false);
  assert.equal(paidView.is_permanent, true);
  assert.equal(isPermanentOrder(paid.order), true);
});

// ---------------------------------------------------------------------------
// course access
// ---------------------------------------------------------------------------

test('course access is granted once and listed newest-first', () => {
  let state = seedState();
  const first = grantCourseAccess(state, { courseId: 'course-1', orderId: 'ORD-1', now: T0 });
  assert.equal(first.ok, true);
  state = first.state;
  const second = grantCourseAccess(state, { courseId: 'course-2', orderId: 'ORD-2', now: T0 + 1000 });
  state = second.state;
  const access = listCustomerAccess(state);
  assert.equal(access.length, 2);
  assert.equal(access[0].course_id, 'course-2');
  assert.equal(access[1].course_id, 'course-1');
  assert.equal(grantCourseAccess(state, { courseId: '' }).ok, false);
});

// ---------------------------------------------------------------------------
// stock release on cancel
// ---------------------------------------------------------------------------

test('a reserved invoice releases its stock; an unreserved one does not', () => {
  const reserved = planStockRelease({
    stock_reserved: true,
    items: [{ inventory_id: 'inv-1', qty: 2 }],
  });
  assert.equal(reserved.reserved, true);
  assert.equal(reserved.items.length, 1);
  assert.equal(reserved.items[0].qty, 2);

  const plain = planStockRelease({ items: [{ inventory_id: 'inv-1', qty: 2 }] });
  assert.equal(plain.reserved, false);
});

test('applyStockRelease is the exact inverse of the decrement', () => {
  const released = applyStockRelease({ stock: 3, stock_block_when_zero: true }, 2, T0);
  assert.equal(released.ok, true);
  assert.equal(released.changed, true);
  assert.equal(released.record.stock, 5);
  assert.equal(released.record.stock_blocked, false);

  const unlimited = applyStockRelease({ stock: -1 }, 2, T0);
  assert.equal(unlimited.changed, false);
  assert.equal(unlimited.reason, 'unlimited');

  const autoOff = applyStockRelease({ stock: 3, stock_auto_decrement: false }, 2, T0);
  assert.equal(autoOff.changed, false);
  assert.equal(autoOff.reason, 'auto_decrement_off');
});


// ---------------------------------------------------------------------------
// Admin-controlled category features (ecommerce vs digital)
// ---------------------------------------------------------------------------

test('defaults enable every feature for both categories', () => {
  const features = normalizeCategoryFeatures(null);
  assert.equal(features.ecommerce.orders, true);
  assert.equal(features.digital.join_live_class, true);
  assert.equal(features.digital.courses, true);
});

test('an Admin-disabled feature is hidden from the customer view', () => {
  const features = normalizeCategoryFeatures({
    digital: { courses: true, join_live_class: false, order_moderator: false, certificates: false },
  });
  const view = customerFeatureView({ siteType: 'digital', features });
  assert.ok(view.enabled.includes('courses'));
  assert.ok(!view.enabled.includes('join_live_class'));
  assert.ok(!view.enabled.includes('order_moderator'));
  assert.ok(view.hidden.includes('join_live_class'));
  assert.equal(isFeatureEnabled(features, 'digital', 'join_live_class'), false);
  assert.equal(isFeatureEnabled(features, 'digital', 'courses'), true);
});

test('ecommerce and digital expose different button sets', () => {
  const features = normalizeCategoryFeatures(null);
  const ecommerce = customerFeatureView({ siteType: 'ecommerce', features });
  const digital = customerFeatureView({ siteType: 'digital', features });
  assert.ok(ecommerce.enabled.includes('orders'));
  assert.ok(ecommerce.enabled.includes('courier_tracking'));
  assert.ok(!ecommerce.enabled.includes('courses'));
  assert.ok(!ecommerce.enabled.includes('join_live_class'));
  assert.ok(digital.enabled.includes('courses'));
  assert.ok(digital.enabled.includes('recorded_classes'));
  assert.ok(digital.enabled.includes('join_live_class'));
  assert.ok(!digital.enabled.includes('courier_tracking'));
  assert.equal(digital.buttons.find((button) => button.key === 'join_live_class').label, 'Join Live Class');
});

test('site_type aliases map onto ecommerce / digital', () => {
  assert.equal(customerFeatureView({ siteType: 'edtech' }).site_type, 'digital');
  assert.equal(customerFeatureView({ siteType: 'shop' }).site_type, 'ecommerce');
  assert.equal(customerFeatureView({ siteType: 'unknown' }).site_type, 'ecommerce');
});

// ---------------------------------------------------------------------------
// join_live_class access
// ---------------------------------------------------------------------------

test('join_live_class is locked without course ownership', () => {
  const access = liveClassAccess({ ownsCourse: false, liveClass: null });
  assert.equal(access.allowed, false);
  assert.equal(access.mode, 'locked');
});

test('join_live_class is clean_setup when no RealtimeKit session is running', () => {
  const none = liveClassAccess({ ownsCourse: true, liveClass: null });
  assert.equal(none.allowed, true);
  assert.equal(none.mode, 'clean_setup');
  assert.equal(none.join_url, '');

  const scheduled = liveClassAccess({
    ownsCourse: true,
    liveClass: { status: 'scheduled', starts_at: new Date(T0 + 3600_000).toISOString(), join_url: 'https://x' },
    now: T0,
  });
  assert.equal(scheduled.mode, 'clean_setup');

  const ended = liveClassAccess({
    ownsCourse: true,
    liveClass: { status: 'ended', starts_at: new Date(T0 - 7200_000).toISOString(), join_url: 'https://x' },
    now: T0,
  });
  assert.equal(ended.mode, 'clean_setup');
});

test('join_live_class is live while the session runs', () => {
  const access = liveClassAccess({
    ownsCourse: true,
    liveClass: {
      id: 'live-1',
      status: 'live',
      session_id: 'session-1',
      starts_at: new Date(T0 - 60_000).toISOString(),
      ends_at: new Date(T0 + 30 * 60_000).toISOString(),
      join_url: 'https://rtk.example.com/room/1',
      meeting_token: 'token-abc',
    },
    now: T0,
  });
  assert.equal(access.allowed, true);
  assert.equal(access.mode, 'live');
  assert.equal(access.join_url, 'https://rtk.example.com/room/1');
  assert.equal(access.token, 'token-abc');
  assert.equal(access.session_id, 'session-1');
});

test('an expired live session falls back to clean_setup', () => {
  const access = liveClassAccess({
    ownsCourse: true,
    liveClass: {
      status: 'live',
      starts_at: new Date(T0 - 3600_000).toISOString(),
      ends_at: new Date(T0 - 60_000).toISOString(),
      join_url: 'https://rtk.example.com/room/1',
    },
    now: T0,
  });
  assert.equal(access.mode, 'clean_setup');
  assert.equal(access.join_url, '');
});

