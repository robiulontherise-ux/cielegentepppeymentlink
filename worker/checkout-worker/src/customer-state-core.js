// Pure CustomerStateObject state machine (no `cloudflare:workers` import, so
// `node --test` covers the 15-minute auto-cancel, the manual cancel and the access list).
//
// One Durable Object per `${brand_id}:${identity}` where identity is `email:<addr>` or
// `tg:<chat_id>`. It owns:
//   - every order of that customer for that brand
//   - the 15-minute auto-cancel alarm for an unpaid pending order
//   - the course / class access list (EdTech)
//
// A verified / paid / permanent order is NEVER auto-cancelled.

export const CUSTOMER_PENDING_TTL_MS = 15 * 60 * 1000;
export const MAX_CUSTOMER_ORDERS = 500;
export const MAX_CUSTOMER_ACCESS = 500;
export const AUTO_CANCEL_REASON = 'auto_15m_timeout';

export const CUSTOMER_ORDER_STATUSES = Object.freeze([
  'pending',
  'paid',
  'verified',
  'permanent',
  'confirmed',
  'completed',
  'cancelled',
  'expired',
  'refunded',
]);

// Once an order reaches one of these it can never be cancelled again.
export const PERMANENT_ORDER_STATUSES = Object.freeze(['paid', 'verified', 'permanent', 'confirmed', 'completed']);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const IDENTITY_RE = /^(email|tg):[A-Za-z0-9@._:+-]{3,200}$/;
const ORDER_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function text(value, max = 160) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function money(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

function stamp(value, fallback = '') {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

export function normalizeCustomerIdentity({ email = '', telegramChatId = '' } = {}) {
  const chat = text(telegramChatId, 32);
  if (/^-?\d{1,20}$/.test(chat)) return `tg:${chat}`;
  const mail = text(email, 200).toLowerCase();
  if (EMAIL_RE.test(mail)) return `email:${mail}`;
  return '';
}

export function isValidCustomerIdentity(value) {
  return IDENTITY_RE.test(text(value, 220));
}

export function customerObjectName(brandId, identity) {
  const brand = text(brandId, 120);
  const id = text(identity, 220);
  if (!brand || !isValidCustomerIdentity(id)) return '';
  return `${brand}:${id}`;
}

export function isPermanentOrder(order) {
  return PERMANENT_ORDER_STATUSES.includes(String(order?.status || '').toLowerCase());
}

export function normalizeCustomerOrder(order = {}, now = Date.now()) {
  const orderId = text(order.order_id || order.invoice_no || order.id, 128);
  const createdAt = stamp(order.created_at, new Date(now).toISOString());
  const status = CUSTOMER_ORDER_STATUSES.includes(String(order.status || '').toLowerCase())
    ? String(order.status).toLowerCase()
    : 'pending';
  const expiresAt = status === 'pending'
    ? stamp(order.auto_cancel_at || order.expires_at, new Date(Date.parse(createdAt) + CUSTOMER_PENDING_TTL_MS).toISOString())
    : '';
  return {
    order_id: orderId,
    invoice_no: text(order.invoice_no || orderId, 128),
    product_name: text(order.product_name, 160),
    product_type: text(order.product_type, 32),
    course_id: text(order.course_id, 120),
    amount: money(order.amount),
    currency: text(order.currency, 8).toUpperCase() || 'BDT',
    status,
    cancel_reason: text(order.cancel_reason, 80),
    customer_name: text(order.customer_name, 120),
    customer_phone: text(order.customer_phone, 32),
    customer_address: text(order.customer_address, 400),
    channel: text(order.channel, 16),
    items: Array.isArray(order.items) ? order.items.slice(0, 50) : [],
    created_at: createdAt,
    updated_at: stamp(order.updated_at, new Date(now).toISOString()),
    paid_at: stamp(order.paid_at, ''),
    auto_cancel_at: expiresAt,
    expires_at: expiresAt,
  };
}

export function createCustomerState(seed = {}) {
  return {
    brand_id: text(seed.brand_id, 120),
    brand_unique_code: text(seed.brand_unique_code, 80),
    client_id: text(seed.client_id, 120).toLowerCase(),
    identity: text(seed.identity, 220),
    email: text(seed.email, 200).toLowerCase(),
    telegram_chat_id: text(seed.telegram_chat_id, 32),
    orders: {},
    access: {},
    updated_at: new Date().toISOString(),
  };
}

export function sanitizeCustomerState(raw, seed = {}) {
  const base = createCustomerState(seed);
  if (!raw || typeof raw !== 'object') return base;
  const orders = {};
  for (const [key, value] of Object.entries(raw.orders && typeof raw.orders === 'object' ? raw.orders : {})) {
    if (!ORDER_ID_RE.test(String(key || ''))) continue;
    if (!value || typeof value !== 'object') continue;
    orders[key] = normalizeCustomerOrder({ ...value, order_id: key });
  }
  const access = {};
  for (const [key, value] of Object.entries(raw.access && typeof raw.access === 'object' ? raw.access : {})) {
    const courseId = text(key, 120);
    if (!courseId || !value || typeof value !== 'object') continue;
    access[courseId] = {
      course_id: courseId,
      order_id: text(value.order_id, 128),
      granted_at: stamp(value.granted_at, new Date().toISOString()),
    };
  }
  return {
    ...base,
    ...raw,
    brand_id: text(raw.brand_id, 120) || base.brand_id,
    brand_unique_code: text(raw.brand_unique_code, 80) || base.brand_unique_code,
    client_id: text(raw.client_id, 120).toLowerCase() || base.client_id,
    identity: text(raw.identity, 220) || base.identity,
    email: text(raw.email, 200).toLowerCase() || base.email,
    telegram_chat_id: text(raw.telegram_chat_id, 32) || base.telegram_chat_id,
    orders: trimOrders(orders),
    access: trimAccess(access),
    updated_at: stamp(raw.updated_at, base.updated_at),
  };
}

function trimOrders(orders) {
  const entries = Object.entries(orders)
    .sort((a, b) => String(b[1].created_at || '').localeCompare(String(a[1].created_at || '')))
    .slice(0, MAX_CUSTOMER_ORDERS);
  return Object.fromEntries(entries);
}

function trimAccess(access) {
  const entries = Object.entries(access)
    .sort((a, b) => String(b[1].granted_at || '').localeCompare(String(a[1].granted_at || '')))
    .slice(0, MAX_CUSTOMER_ACCESS);
  return Object.fromEntries(entries);
}

// Creates or refreshes a pending order. An existing permanent order keeps its status,
// so a late duplicate create can never downgrade a paid order.
export function upsertCustomerOrder(state, order, now = Date.now()) {
  const current = sanitizeCustomerState(state);
  const normalized = normalizeCustomerOrder(order, now);
  if (!ORDER_ID_RE.test(normalized.order_id)) {
    return { ok: false, error: 'invalid_order_id', state: current, order: null };
  }
  const existing = current.orders[normalized.order_id] || null;
  const merged = {
    ...(existing || {}),
    ...normalized,
    status: isPermanentOrder(existing) ? existing.status : normalized.status,
    created_at: existing?.created_at || normalized.created_at,
    paid_at: existing?.paid_at || normalized.paid_at,
    updated_at: new Date(now).toISOString(),
  };
  if (isPermanentOrder(merged)) {
    merged.auto_cancel_at = '';
    merged.expires_at = '';
  }
  const orders = { ...current.orders, [merged.order_id]: merged };
  const next = { ...current, orders: trimOrders(orders), updated_at: new Date(now).toISOString() };
  return { ok: true, state: next, order: merged, created: !existing };
}

export function markCustomerOrderPaid(state, orderId, patch = {}, now = Date.now()) {
  const current = sanitizeCustomerState(state);
  const key = text(orderId, 128);
  const existing = current.orders[key];
  if (!existing) return { ok: false, error: 'order_not_found', state: current, order: null };
  const order = {
    ...existing,
    ...(patch && typeof patch === 'object' ? patch : {}),
    status: 'paid',
    paid_at: stamp(patch.paid_at, new Date(now).toISOString()),
    auto_cancel_at: '',
    expires_at: '',
    updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    state: { ...current, orders: { ...current.orders, [key]: order }, updated_at: order.updated_at },
    order,
  };
}


// Manual cancel (customer Cancel button). A verified/paid/permanent order is refused.
export function cancelCustomerOrder(state, orderId, { reason = 'customer_cancelled', now = Date.now() } = {}) {
  const current = sanitizeCustomerState(state);
  const key = text(orderId, 128);
  const existing = current.orders[key];
  if (!existing) return { ok: false, error: 'order_not_found', state: current, order: null, already: false };
  if (isPermanentOrder(existing)) {
    return { ok: false, error: 'order_not_cancellable', state: current, order: existing, already: false };
  }
  if (existing.status === 'cancelled') {
    return { ok: true, error: '', state: current, order: existing, already: true };
  }
  const order = {
    ...existing,
    status: 'cancelled',
    cancel_reason: text(reason, 80) || 'customer_cancelled',
    auto_cancel_at: '',
    expires_at: '',
    updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    error: '',
    state: { ...current, orders: { ...current.orders, [key]: order }, updated_at: order.updated_at },
    order,
    already: false,
  };
}

// DO alarm: every pending order whose 15-minute window passed becomes `cancelled`.
// A paid/verified/permanent order has no `auto_cancel_at`, so it can never match.
export function expireDueCustomerOrders(state, now = Date.now()) {
  const current = sanitizeCustomerState(state);
  const cancelled = [];
  const orders = { ...current.orders };
  for (const [key, order] of Object.entries(current.orders)) {
    if (isPermanentOrder(order)) continue;
    if (order.status !== 'pending') continue;
    const dueAt = Date.parse(order.auto_cancel_at || '');
    if (!Number.isFinite(dueAt) || dueAt > now) continue;
    orders[key] = {
      ...order,
      status: 'cancelled',
      cancel_reason: AUTO_CANCEL_REASON,
      auto_cancel_at: '',
      expires_at: '',
      updated_at: new Date(now).toISOString(),
    };
    cancelled.push(orders[key]);
  }
  return {
    state: cancelled.length ? { ...current, orders, updated_at: new Date(now).toISOString() } : current,
    cancelled,
  };
}

export function nextCustomerAlarmAt(state) {
  const current = sanitizeCustomerState(state);
  let earliest = 0;
  for (const order of Object.values(current.orders)) {
    if (isPermanentOrder(order) || order.status !== 'pending') continue;
    const dueAt = Date.parse(order.auto_cancel_at || '');
    if (!Number.isFinite(dueAt)) continue;
    if (!earliest || dueAt < earliest) earliest = dueAt;
  }
  return earliest;
}

export function grantCourseAccess(state, { courseId = '', orderId = '', now = Date.now() } = {}) {
  const current = sanitizeCustomerState(state);
  const id = text(courseId, 120);
  if (!id) return { ok: false, error: 'invalid_course_id', state: current, access: null };
  const access = {
    course_id: id,
    order_id: text(orderId, 128),
    granted_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    state: {
      ...current,
      access: trimAccess({ ...current.access, [id]: access }),
      updated_at: access.granted_at,
    },
    access,
  };
}

export function customerOrderView(order = {}) {
  const safe = normalizeCustomerOrder(order);
  return {
    ...safe,
    is_pending: safe.status === 'pending',
    is_permanent: isPermanentOrder(safe),
    cancellable: !isPermanentOrder(safe) && safe.status === 'pending',
  };
}

export function listCustomerOrders(state, { status = '', limit = 200 } = {}) {
  const current = sanitizeCustomerState(state);
  const wanted = String(status || '').trim().toLowerCase();
  const max = Math.min(Math.max(Number(limit) || 200, 1), 500);
  return Object.values(current.orders)
    .filter((order) => !wanted || order.status === wanted)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .slice(0, max)
    .map(customerOrderView);
}

export function listCustomerAccess(state) {
  const current = sanitizeCustomerState(state);
  return Object.values(current.access).sort((a, b) => String(b.granted_at || '').localeCompare(String(a.granted_at || '')));
}

export default {
  CUSTOMER_PENDING_TTL_MS,
  MAX_CUSTOMER_ORDERS,
  MAX_CUSTOMER_ACCESS,
  AUTO_CANCEL_REASON,
  CUSTOMER_ORDER_STATUSES,
  PERMANENT_ORDER_STATUSES,
  normalizeCustomerIdentity,
  isValidCustomerIdentity,
  customerObjectName,
  isPermanentOrder,
  normalizeCustomerOrder,
  createCustomerState,
  sanitizeCustomerState,
  upsertCustomerOrder,
  markCustomerOrderPaid,
  cancelCustomerOrder,
  expireDueCustomerOrders,
  nextCustomerAlarmAt,
  grantCourseAccess,
  customerOrderView,
  listCustomerOrders,
  listCustomerAccess,
};

