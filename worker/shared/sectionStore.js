// KV document store + pure normalizers for the eight section Workers.
//
// Every dashboard record that used to live in Supabase is now a KV document:
//
//   section:pay:{client_id}:{kind}            payment_numbers, payment_links,
//                                             courier_settings, courier_bookings,
//                                             notifications, full_cod, digital_telegram
//   section:my:{client_id}:{kind}             profile, settings, services, summary
//   section:site:{client_id}:{brand_id}:{kind}  mode, domain, tracking, catalog, courses
//
// A document is `{ rows: [...] }` for collections or a plain object for settings. The
// only global document is `platform:category-features` (Admin Panel -> which
// ecommerce / digital buttons a customer portal shows).
//
// Pure module: no Cloudflare imports, so `node --test` covers every normalizer.

export const SECTION_ROW_LIMIT = 500;
export const CATEGORY_FEATURES_KEY = 'platform:category-features';
import { resolveCanonicalFieldKey } from './canonicalSchema.js';
import { normalizeSuccessPage } from './successPage.js';

export const SECTION_SCOPES = Object.freeze(['my', 'pay', 'site', 'customer']);

export const PAY_KINDS = Object.freeze([
  'payment_numbers',
  'payment_links',
  'courier_settings',
  'courier_bookings',
  'notifications',
  'full_cod',
  'digital_telegram',
]);

export const MY_KINDS = Object.freeze(['profile', 'settings', 'services', 'summary']);

export const SITE_KINDS = Object.freeze(['mode', 'domain', 'tracking', 'catalog', 'courses']);

// Site-Builder documents (Mother Dashboard -> Website Builder). One document per brand:
//   section:site:{client_id}:{brand_id}:settings          site_settings row
//   section:site:{client_id}:{brand_id}:posts             posts collection
//   section:site:{client_id}:{brand_id}:categories        nav categories collection
//   section:site:{client_id}:{brand_id}:pages             custom pages collection
//   section:site:{client_id}:{brand_id}:tracking_settings Server-Side Tracking (multi platform)
//   section:site:{client_id}:{brand_id}:agent_social      Social Custom Agent config
//   section:site:{client_id}:{brand_id}:agent_web         Web Custom Agent config
export const SITE_DOCUMENT_KINDS = Object.freeze([
  'settings',
  'posts',
  'categories',
  'pages',
  'tracking_settings',
  'agent_social',
  'agent_web',
]);

// Which collection a `/posts`-style request writes to (`posts` | `categories` | `pages`).
export const SITE_ROW_KINDS = Object.freeze(['posts', 'categories', 'pages']);

export const CUSTOMER_SITE_TYPES = Object.freeze(['ecommerce', 'digital']);

export const COURIER_PROVIDERS = Object.freeze(['steadfast', 'pathao', 'redx', 'dhl', 'fedex', 'ups', 'aramex', 'custom']);

export const MFS_PROVIDER_IDS = Object.freeze([
  'bkash',
  'nagad',
  'upay',
  'rocket',
  'tap',
  'mcash',
  'cellfin',
  'pathao_pay',
  'ok_wallet',
  'islamic_wallet',
]);

const ROW_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}$/;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,119}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function text(value, max = 160) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function lower(value, max = 160) {
  return text(value, max).toLowerCase();
}

function money(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

function int(value, fallback = 0, max = 1000000000) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.trunc(numeric), max);
}

function flag(value, fallback = false) {
  if (value === undefined || value === null) return fallback;
  return value === true || value === 'true' || value === 1 || value === '1' || value === 'on';
}

function safeUrl(value) {
  const raw = text(value, 2048);
  if (!raw) return '';
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function safeHttpsUrl(value, max = 500) {
  const raw = text(value, max);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString().slice(0, max) : '';
  } catch {
    return '';
  }
}

const BANNER_INTERVALS = [2, 3, 5, 7, 10];
const CATEGORY_DISPLAY_MODES = ['text', 'icon', 'image', 'icon_text', 'image_text'];
const FEATURED_DISPLAY_MODES = ['icon', 'icon_text', 'image', 'image_text'];
const NOTICE_MODES = ['text', 'image', 'both'];
const NOTICE_WEIGHTS = [400, 500, 600, 700, 800];

function safeAdBannerInterval(value, fallback = 5) {
  const n = Math.trunc(Number(value));
  return BANNER_INTERVALS.includes(n) ? n : fallback;
}

function safeAdBannerDirection(value, fallback = 'ltr') {
  const raw = lower(value, 16);
  if (raw === 'rtl' || raw === 'right-to-left' || raw === 'right') return 'rtl';
  if (raw === 'ltr' || raw === 'left-to-right' || raw === 'left') return 'ltr';
  return fallback;
}

function safeAdBannersList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const imageUrl = safeHttpsUrl(item.image_url ?? item.imageUrl ?? '', 500);
    if (!imageUrl) continue;
    const linkUrl = safeHttpsUrl(item.link_url ?? item.linkUrl ?? '', 500);
    const id = String(item.id || `banner_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `banner_${i + 1}`;
    const rawOrder = Number(item.order_index ?? item.order);
    const orderIndex = Number.isFinite(rawOrder) && rawOrder >= 1 ? Math.trunc(rawOrder) : i + 1;
    out.push({
      id,
      image_url: imageUrl,
      ...(linkUrl ? { link_url: linkUrl } : {}),
      ...(text(item.alt, 120) ? { alt: text(item.alt, 120) } : {}),
      order_index: orderIndex,
    });
  }
  return out
    .sort((a, b) => a.order_index - b.order_index)
    .map((b, idx) => ({ ...b, order_index: idx + 1 }));
}

function safeCategoryMax(value, minValue, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minValue, n);
}

function safeCategoryFontSize(value, fallback = 14) {
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 12) return n > 0 ? 12 : fallback;
  return Math.min(20, n);
}

function safeIconPosition(value, fallback = 'left') {
  const raw = lower(value, 16);
  if (raw === 'top' || raw === 'bottom' || raw === 'left' || raw === 'right') return raw;
  return fallback;
}

function safeIconSize(value, minVal, maxVal, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(minVal, Math.min(maxVal, n));
}

function safeHomepageRowsList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || `row_${i + 1}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48) || `row_${i + 1}`;
    const title = text(item.title, 100);
    const rawIds = Array.isArray(item.post_ids ?? item.postIds) ? (item.post_ids ?? item.postIds) : [];
    const seen = new Set();
    const postIds = [];
    for (const pid of rawIds) {
      const cleanPid = String(pid || '').trim().slice(0, 128);
      if (!cleanPid || seen.has(cleanPid)) continue;
      seen.add(cleanPid);
      postIds.push(cleanPid);
      if (postIds.length >= 60) break;
    }
    const mode = lower(item.mode, 16) === 'slider' ? 'slider' : 'grid';
    const rawInterval = Math.trunc(Number(item.interval_sec ?? item.intervalSec));
    const intervalSec = [3, 5, 7].includes(rawInterval) ? rawInterval : 5;
    out.push({
      id,
      title,
      post_ids: postIds,
      mode,
      auto_slide: flag(item.auto_slide ?? item.autoSlide, false),
      interval_sec: intervalSec,
      enabled: flag(item.enabled, true),
    });
    if (out.length >= 30) break;
  }
  return out;
}

function safeEnum(value, allowed, fallback) {
  const raw = lower(value, 24);
  return allowed.includes(raw) ? raw : fallback;
}

function safeNoticeWeight(value, fallback = 500) {
  const n = Math.trunc(Number(value));
  return NOTICE_WEIGHTS.includes(n) ? n : fallback;
}

function deriveFeaturedDisplayMode(row = {}) {
  const raw = lower(row.featured_display_mode ?? row.featuredDisplayMode, 24);
  if (FEATURED_DISPLAY_MODES.includes(raw)) return raw;
  const hasImg = Boolean(safeHttpsUrl(row.featured_image || row.icon_image || ''));
  const showName = flag(row.featured_show_name, true);
  if (hasImg) return showName ? 'image_text' : 'image';
  return showName ? 'icon_text' : 'icon';
}

export function newRowId(prefix = 'row') {
  const random = typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `${prefix}_${String(random).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40)}`;
}

export function normalizeRowId(value) {
  const id = text(value, 128);
  return ROW_ID_RE.test(id) ? id : '';
}

export function sectionKey(scope, clientId, kind, brandId = '') {
  const safeScope = SECTION_SCOPES.includes(String(scope || '')) ? String(scope) : 'my';
  const client = text(clientId, 120).toLowerCase();
  const safeKind = text(kind, 60);
  const brand = text(brandId, 120);
  if (!client || !safeKind) return '';
  return brand
    ? `section:${safeScope}:${client}:${brand}:${safeKind}`
    : `section:${safeScope}:${client}:${safeKind}`;
}

// ---------------------------------------------------------------------------
// Document helpers
// ---------------------------------------------------------------------------

export function emptyDocument() {
  return { rows: [], updated_at: '' };
}

export function sanitizeDocument(raw) {
  if (!raw || typeof raw !== 'object') return emptyDocument();
  const rows = (Array.isArray(raw.rows) ? raw.rows : [])
    .filter((row) => row && typeof row === 'object' && normalizeRowId(row.id))
    .slice(0, SECTION_ROW_LIMIT);
  return {
    ...raw,
    rows,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

// Newest `updated_at` first; `created_at` breaks the tie so a fresh row is never hidden.
export function sortRows(rows) {
  return [...rows].sort((a, b) => {
    const left = String(b?.updated_at || b?.created_at || '');
    const right = String(a?.updated_at || a?.created_at || '');
    return left.localeCompare(right);
  });
}

export function findRow(rows, id) {
  const wanted = normalizeRowId(id);
  if (!wanted) return null;
  return (Array.isArray(rows) ? rows : []).find((row) => String(row?.id || '') === wanted) || null;
}

export function upsertRowIn(rows, row, now = new Date().toISOString()) {
  const id = normalizeRowId(row?.id) || newRowId();
  const list = Array.isArray(rows) ? rows : [];
  const existing = list.find((entry) => String(entry?.id || '') === id) || null;
  const merged = {
    ...(existing || {}),
    ...row,
    id,
    created_at: existing?.created_at || text(row?.created_at, 40) || now,
    updated_at: now,
  };
  const next = existing
    ? list.map((entry) => (String(entry?.id || '') === id ? merged : entry))
    : [merged, ...list];
  return { rows: next.slice(0, SECTION_ROW_LIMIT), row: merged };
}

export function patchRowIn(rows, id, patch, now = new Date().toISOString()) {
  const list = Array.isArray(rows) ? rows : [];
  const wanted = normalizeRowId(id);
  const existing = list.find((entry) => String(entry?.id || '') === wanted);
  if (!existing) return { ok: false, error: 'row_not_found', rows: list, row: null };
  const merged = { ...existing, ...(patch || {}), id: wanted, updated_at: now };
  return { ok: true, rows: list.map((entry) => (String(entry?.id || '') === wanted ? merged : entry)), row: merged };
}

export function deleteRowIn(rows, id) {
  const wanted = normalizeRowId(id);
  const list = Array.isArray(rows) ? rows : [];
  const next = list.filter((entry) => String(entry?.id || '') !== wanted);
  return { removed: next.length !== list.length, rows: next };
}


// ---------------------------------------------------------------------------
// Pay section normalizers (Payment Hub)
// ---------------------------------------------------------------------------

export function normalizePaymentNumber(row = {}) {
  const provider = lower(row.provider, 32);
  const type = ['personal', 'merchant'].includes(lower(row.type, 16)) ? lower(row.type, 16) : 'personal';
  const additional = (Array.isArray(row.additional_numbers) ? row.additional_numbers : [])
    .slice(0, 2)
    .map((entry) => {
      if (typeof entry === 'string') return { number: text(entry, 32) };
      return {
        number: text(entry?.number, 32),
        device_name: text(entry?.device_name, 80) || null,
        daily_limit: int(entry?.daily_limit, 0),
        monthly_limit: int(entry?.monthly_limit, 0),
        ...(entry?._meta_type ? { _meta_type: text(entry._meta_type, 16) } : {}),
      };
    })
    .filter((entry) => entry.number || entry._meta_type);
  return {
    id: normalizeRowId(row.id) || newRowId('pn'),
    brand_id: text(row.brand_id, 120),
    provider: MFS_PROVIDER_IDS.includes(provider) || ['bkash_merchant', 'nagad_merchant', 'sslcommerz', 'shurjopay', 'aamarpay'].includes(provider) ? provider : '',
    type,
    number: text(row.number, 64),
    number_2: text(row.number_2, 64) || null,
    additional_numbers: additional,
    device_name: text(row.device_name, 80) || null,
    device_name_2: text(row.device_name_2, 80) || null,
    min_amount: money(row.min_amount) || 1,
    max_amount: money(row.max_amount) || 100000,
    daily_limit: int(row.daily_limit, 0),
    monthly_limit: int(row.monthly_limit, 0),
    number_2_daily_limit: int(row.number_2_daily_limit, 0),
    number_2_monthly_limit: int(row.number_2_monthly_limit, 0),
    monthly_volume: int(row.monthly_volume, 0),
    status: lower(row.status, 16) === 'off' ? 'off' : 'on',
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export function paymentLinkSlug(title, suffix = '') {
  const base = lower(title, 80).replace(/[^a-z0-9]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  const tail = text(suffix, 8).toLowerCase().replace(/[^a-z0-9]/g, '') || Math.random().toString(36).slice(2, 6);
  const slug = `${base || 'link'}-${tail}`;
  return SLUG_RE.test(slug) ? slug : `link-${tail}`;
}

export function normalizePaymentLink(row = {}) {
  const fields = (Array.isArray(row.custom_fields) ? row.custom_fields : [])
    .slice(0, 10)
    .map((field) => {
      const rawInternal = text(field?.key || field?.field_key || field?.name, 60);
      const canonicalKey = resolveCanonicalFieldKey(rawInternal);
      const safeExtra = lower(rawInternal, 40).replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '').replace(/^_+|_+$/g, '');
      const fixedKey = canonicalKey || safeExtra;
      const displayLabel = text(field?.label || field?.display_label || field?.name, 80);
      return {
        key: fixedKey || displayLabel,
        name: fixedKey || displayLabel,
        label: displayLabel || fixedKey,
        type: ['text', 'email', 'tel', 'number', 'textarea', 'select'].includes(lower(field?.type, 10)) ? lower(field?.type, 10) : 'text',
        required: flag(field?.required, true),
      };
    })
    .filter((field) => field.name);
  const allowedProductTypes = ['digital', 'physical_advance', 'physical_full_payment', 'physical_cod'];
  const rawProductType = lower(row.product_type, 32);
  const productType = allowedProductTypes.includes(rawProductType) ? rawProductType : 'digital';
  const rawCategory = lower(row.product_category, 16);
  const productCategory = rawCategory === 'edtech' ? 'edtech' : 'ecommerce';
  const rawZone = lower(row.delivery_zone, 24);
  const allowedZones = ['inside_dhaka', 'sub_dhaka', 'outside_dhaka', 'free'];
  const deliveryZone = allowedZones.includes(rawZone) ? rawZone : '';
  const rawLinkId = text(row.link_id, 64);
  const safeLinkId = /^[A-Za-z0-9_-]{4,64}$/.test(rawLinkId) ? rawLinkId : '';
  const id = normalizeRowId(row.id) || newRowId('pl');
  const effectiveLinkId = safeLinkId || (/^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : '');
  const description = text(row.description || row.payment_note, 1000);
  const successUrl = safeUrl(row.success_url || row.redirect_link);

  return {
    id,
    link_id: effectiveLinkId,
    brand_id: text(row.brand_id, 120),
    brand_unique_code: text(row.brand_unique_code, 40),
    client_id: text(row.client_id, 120),
    product_name: text(row.product_name || row.title, 160),
    description,
    price: money(row.price ?? row.payable_amount),
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    product_image: safeUrl(row.product_image || row.image_url),
    redirect_link: successUrl,
    success_url: successUrl,
    payment_note: text(row.payment_note || row.description, 500),
    product_category: productCategory,
    product_type: productType,
    delivery_zone: deliveryZone,
    delivery_fees: row.delivery_fees && typeof row.delivery_fees === 'object' ? row.delivery_fees : undefined,
    coupon_enabled: flag(row.coupon_enabled, true),
    sync_to_social_agent: flag(row.sync_to_social_agent, true),
    require_login: flag(row.require_login, false),
    verify_phone: flag(row.verify_phone, false),
    verify_trx_id: flag(row.verify_trx_id, false),
    course_id: lower(row.course_id, 60),
    pay_url: safeUrl(row.pay_url),
    sig: text(row.sig, 200),
    ts: text(row.ts, 32),
    custom_fields: fields,
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : paymentLinkSlug(row.product_name || row.title),
    ...(row.success_page && typeof row.success_page === 'object'
      ? { success_page: normalizeSuccessPage(row.success_page) }
      : {}),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeCourierSettings(row = {}) {
  const provider = lower(row.provider, 24);
  return {
    provider: COURIER_PROVIDERS.includes(provider) ? provider : 'steadfast',
    api_endpoint: safeUrl(row.api_endpoint),
    api_key: text(row.api_key, 300),
    secret_key: text(row.secret_key, 300),
    sandbox: flag(row.sandbox, false),
    config: row.config && typeof row.config === 'object' ? row.config : {},
    auto_courier_on_full_cod: flag(row.auto_courier_on_full_cod, false),
    auto_courier_on_advance: flag(row.auto_courier_on_advance, false),
    auto_courier_on_prepaid: flag(row.auto_courier_on_prepaid, false),
    updated_at: text(row.updated_at, 40),
  };
}

// A dashboard view must never leak a stored courier key back to the browser.
export function courierSettingsView(row = {}) {
  const safe = normalizeCourierSettings(row);
  return {
    provider: safe.provider,
    api_endpoint: safe.api_endpoint,
    sandbox: safe.sandbox,
    has_api_key: Boolean(safe.api_key),
    has_secret_key: Boolean(safe.secret_key),
    config: safe.config,
    auto_courier_on_full_cod: safe.auto_courier_on_full_cod,
    auto_courier_on_advance: safe.auto_courier_on_advance,
    auto_courier_on_prepaid: safe.auto_courier_on_prepaid,
    updated_at: safe.updated_at,
  };
}

function normalizeCourierStatus(rawStatus, rawCourierStatus) {
  const value = lower(rawCourierStatus || rawStatus, 32);
  if (value === 'delivered' || value === 'completed') return 'delivered';
  if (value === 'in_transit' || value === 'shipped' || value === 'picked_up' || value === 'transit') return 'in_transit';
  if (value === 'booked' || value === 'sent' || value === 'dispatched' || value === 'created') return 'booked';
  return 'pending';
}

function weightKg(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric * 1000) / 1000 : 0;
}

export function normalizeCourierBooking(row = {}) {
  const status = lower(row.status, 32) || (lower(row.courier_status, 32) || 'pending');
  const courierStatus = normalizeCourierStatus(status, row.courier_status);
  return {
    id: normalizeRowId(row.id) || newRowId('cb'),
    brand_id: text(row.brand_id, 120),
    invoice_id: text(row.invoice_id, 128),
    consignment_id: text(row.consignment_id, 128),
    courier: lower(row.courier || row.provider, 24),
    product_type: lower(row.product_type, 40) || 'physical',
    recipient_name: text(row.recipient_name, 120),
    recipient_phone: text(row.recipient_phone, 32),
    recipient_address: text(row.recipient_address, 400),
    cod_amount: money(row.cod_amount),
    advance_paid: money(row.advance_paid),
    weight: weightKg(row.weight),
    note: text(row.note, 300),
    order_items_summary: text(row.order_items_summary, 400),
    status,
    courier_status: courierStatus,
    tracking_url: safeUrl(row.tracking_url),
    tracking_sent: flag(row.tracking_sent, false),
    tracking_sent_at: text(row.tracking_sent_at, 40),
    printed: flag(row.printed, false),
    printed_at: text(row.printed_at, 40),
    manual_booking: flag(row.manual_booking ?? row.is_manual_booking, false),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}


export function normalizeNotificationSettings(row = {}) {
  const validStrategies = ['whatsapp_first', 'telegram_first', 'email_first', 'send_all'];
  const rawRouting = lower(row.routing_strategy, 24);
  const routing = validStrategies.includes(rawRouting) ? rawRouting : 'telegram_first';
  const defaultPriority = routing === 'whatsapp_first'
    ? ['whatsapp', 'email', 'telegram']
    : (routing === 'email_first' ? ['email', 'whatsapp', 'telegram'] : ['telegram', 'email', 'whatsapp']);
  const priority = [];
  if (Array.isArray(row.channel_priority)) {
    for (const item of row.channel_priority) {
      const ch = lower(item, 24);
      if (['whatsapp', 'email', 'telegram'].includes(ch) && !priority.includes(ch)) priority.push(ch);
    }
  }
  for (const ch of defaultPriority) {
    if (!priority.includes(ch)) priority.push(ch);
  }
  const templates = row.templates && typeof row.templates === 'object' ? row.templates : {};
  const alertChatId = text(row.alert_telegram_chat_id || row.telegram_chat_id, 40);
  return {
    telegram_enabled: flag(row.telegram_enabled, true),
    telegram_bot_username: text(row.telegram_bot_username, 80),
    telegram_chat_id: alertChatId,
    alert_telegram_chat_id: alertChatId,
    email_notification_enabled: flag(row.email_notification_enabled, true),
    // Customer order notification switches (OFF unless the merchant turns them ON).
    // When ON, checkoutworker sends order updates per `routing_strategy` / `channel_priority`.
    order_notification_email: flag(row.order_notification_email, false),
    order_notification_telegram: flag(row.order_notification_telegram, false),
    // Independent Baileys WhatsApp toggles sharing the brand's single session.
    whatsapp_notifications_enabled: flag(row.whatsapp_notifications_enabled, false),
    whatsapp_social_agent_enabled: row.whatsapp_social_agent_enabled === undefined
      ? true
      : flag(row.whatsapp_social_agent_enabled, true),
    email_subject: text(row.email_subject, 200),
    email_html_body: text(row.email_html_body, 40000),
    routing_strategy: routing,
    channel_priority: priority,
    send_all_channels: routing === 'send_all',
    // Legacy WhatsApp Cloud API / SMS stay permanently off — a stale row can never re-enable them.
    whatsapp_enabled: false,
    fallback_to_sms: false,
    international_sms_enabled: false,
    templates: {
      payment_success: text(templates.payment_success, 2000),
      order_created: text(templates.order_created, 2000),
      digital_delivery: text(templates.digital_delivery, 2000),
    },
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeFullCod(row = {}) {
  return {
    brand_id: text(row.brand_id, 120),
    full_cod_active: flag(row.full_cod_active, false),
    full_cod_expires_at: text(row.full_cod_expires_at, 40) || null,
    auto_courier_on_full_cod: flag(row.auto_courier_on_full_cod, false),
    auto_courier_on_advance: flag(row.auto_courier_on_advance, false),
    auto_courier_on_prepaid: flag(row.auto_courier_on_prepaid, false),
    personal_api: flag(row.personal_api, false),
    merchant_api: flag(row.merchant_api, false),
    international_api: flag(row.international_api, false),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeDigitalTelegram(row = {}) {
  return {
    brand_id: text(row.brand_id, 120),
    telegram_active: flag(row.telegram_active, false),
    telegram_group_id: text(row.telegram_group_id, 64) || null,
    telegram_expires_at: text(row.telegram_expires_at, 40) || null,
    updated_at: text(row.updated_at, 40),
  };
}

// The invoice record stored in `InvoiceStoreObject` (checkoutworker DO).
export const INVOICE_STATUSES = Object.freeze([
  'pending',
  'paid',
  'confirmed',
  'completed',
  'expired',
  'cancelled',
  'refunded',
  'verified',
]);

export function normalizeInvoiceRecord(row = {}) {
  const status = lower(row.status, 20);
  const invoiceNo = text(row.invoice_no || row.invoice_number || row.order_id || row.id, 128);
  return {
    id: normalizeRowId(row.id) || normalizeRowId(invoiceNo) || newRowId('inv'),
    invoice_no: invoiceNo,
    order_id: text(row.order_id, 128) || invoiceNo,
    brand_id: text(row.brand_id, 120),
    brand_unique_code: text(row.brand_unique_code, 80),
    client_id: text(row.client_id, 120),
    status: INVOICE_STATUSES.includes(status) ? status : 'pending',
    channel: lower(row.channel, 16),
    product_type: lower(row.product_type, 32),
    product_name: text(row.product_name, 160),
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    amount: money(row.amount ?? row.payable_amount),
    payable_amount: money(row.payable_amount ?? row.amount),
    paid_amount: money(row.paid_amount),
    advance_amount: money(row.advance_amount),
    customer_name: text(row.customer_name, 120),
    customer_email: lower(row.customer_email, 160),
    customer_phone: text(row.customer_phone || row.sender_number, 32),
    sender_number: text(row.sender_number, 32),
    trx_id: text(row.trx_id, 80),
    gateway_used: lower(row.gateway_used || row.provider, 32),
    payment_link_id: normalizeRowId(row.payment_link_id) || '',
    course_id: lower(row.course_id, 60),
    consignment_id: text(row.consignment_id, 128),
    courier_name: lower(row.courier_name, 24),
    courier_status: lower(row.courier_status, 32),
    tracking_url: safeUrl(row.tracking_url),
    redirect_link: safeUrl(row.redirect_link),
    verify_trx_id: flag(row.verify_trx_id, false),
    verify_phone: flag(row.verify_phone, false),
    require_login: flag(row.require_login, false),
    cancel_reason: text(row.cancel_reason, 80),
    metadata: row.metadata && typeof row.metadata === 'object' ? row.metadata : {},
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
    paid_at: text(row.paid_at, 40),
  };
}

// A dashboard row for the invoice list (never a customer token / webhook secret).
export function invoiceView(row = {}) {
  const safe = normalizeInvoiceRecord(row);
  return {
    ...safe,
    amount: safe.payable_amount,
    customer_address: text(row.customer_address, 400),
    is_permanent: ['paid', 'confirmed', 'completed', 'verified'].includes(safe.status),
  };
}


// ---------------------------------------------------------------------------
// My section normalizers (profile, webhook/alert settings, service ON/OFF)
// ---------------------------------------------------------------------------

export function normalizeProfilePreferences(row = {}) {
  return {
    display_name: text(row.display_name || row.name, 120),
    company_name: text(row.company_name, 160),
    phone: text(row.phone, 32),
    country: text(row.country, 8).toUpperCase(),
    timezone: text(row.timezone, 64) || 'Asia/Dhaka',
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    language: ['bn', 'en'].includes(lower(row.language, 4)) ? lower(row.language, 4) : 'bn',
    avatar_url: safeUrl(row.avatar_url),
    dashboard_theme: ['dark', 'light'].includes(lower(row.dashboard_theme, 8)) ? lower(row.dashboard_theme, 8) : 'dark',
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeWebhookSettings(row = {}) {
  return {
    webhook_url: safeUrl(row.webhook_url),
    webhook_enabled: flag(row.webhook_enabled, false),
    webhook_events: (Array.isArray(row.webhook_events) ? row.webhook_events : [])
      .map((event) => lower(event, 60))
      .filter(Boolean)
      .slice(0, 20),
    alert_telegram_enabled: flag(row.alert_telegram_enabled, false),
    alert_email_enabled: flag(row.alert_email_enabled, true),
    low_stock_alert: flag(row.low_stock_alert, true),
    low_stock_threshold: int(row.low_stock_threshold, 5, 100000),
    order_alert: flag(row.order_alert, true),
    payment_alert: flag(row.payment_alert, true),
    updated_at: text(row.updated_at, 40),
  };
}

// `client:{client_id}:services` (billingworker) + the section overlay share one shape:
// { services: { "<service-id>": { status: "on"|"off", expires_at: "" } } }
export function normalizeServiceStates(row = {}) {
  const source = row.services && typeof row.services === 'object' ? row.services : row;
  const services = {};
  for (const [id, value] of Object.entries(source || {})) {
    const key = lower(id, 60);
    if (!key || !value || typeof value !== 'object') continue;
    services[key] = {
      status: lower(value.status, 8) === 'off' ? 'off' : 'on',
      expires_at: text(value.expires_at, 40),
      updated_at: text(value.updated_at, 40),
    };
  }
  return { services, updated_at: text(row.updated_at, 40) };
}

export function toggleServiceState(row, serviceId, status, now = new Date().toISOString()) {
  const current = normalizeServiceStates(row);
  const id = lower(serviceId, 60);
  if (!id) return { ok: false, error: 'invalid_service_id', state: current };
  const next = {
    ...current,
    services: {
      ...current.services,
      [id]: {
        ...(current.services[id] || {}),
        status: status === 'off' ? 'off' : 'on',
        updated_at: now,
      },
    },
    updated_at: now,
  };
  return { ok: true, state: next, service: next.services[id] };
}


// ---------------------------------------------------------------------------
// Site section normalizers (mode, domain/CNAME, CAPI/tracking, catalog, courses)
// ---------------------------------------------------------------------------

export const SITE_MODES = Object.freeze(['nocode', 'external_site']);

export function normalizeSiteModeConfig(row = {}) {
  const mode = SITE_MODES.includes(lower(row.mode || row.site_mode, 24))
    ? lower(row.mode || row.site_mode, 24)
    : 'nocode';
  return {
    brand_id: text(row.brand_id, 120),
    mode,
    site_type: CUSTOMER_SITE_TYPES.includes(lower(row.site_type, 16)) ? lower(row.site_type, 16) : 'ecommerce',
    external_site_url: safeUrl(row.external_site_url),
    published: flag(row.published, false),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeDomainConfig(row = {}) {
  const hostname = lower(row.hostname || row.domain, 253).replace(/^https?:\/\//, '').split('/')[0];
  return {
    brand_id: text(row.brand_id, 120),
    hostname,
    cname_target: lower(row.cname_target, 253) || 'cname.socialagent.site',
    status: lower(row.status, 32) || 'pending',
    ssl_status: lower(row.ssl_status, 32) || 'pending',
    hostname_id: text(row.hostname_id, 80),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeTrackingConfig(row = {}) {
  return {
    brand_id: text(row.brand_id, 120),
    capi_enabled: flag(row.capi_enabled, false),
    capi_provider: ['meta', 'tiktok', 'google', 'none'].includes(lower(row.capi_provider, 16))
      ? lower(row.capi_provider, 16)
      : 'none',
    // The CAPI access token itself never leaves the Worker.
    has_capi_token: Boolean(text(row.capi_token, 400)),
    meta_pixel_id: text(row.meta_pixel_id, 64),
    tiktok_pixel_id: text(row.tiktok_pixel_id, 64),
    ga4_measurement_id: text(row.ga4_measurement_id, 64),
    server_side_tracking: flag(row.server_side_tracking, false),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeProduct(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('prd'),
    brand_id: text(row.brand_id, 120),
    name: text(row.name || row.title, 160),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    price: money(row.price),
    compare_at_price: money(row.compare_at_price),
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    stock: int(row.stock, 0, 1000000),
    category_id: normalizeRowId(row.category_id) || '',
    image_url: safeUrl(row.image_url),
    description: text(row.description, 4000),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeCategory(row = {}) {
  const featuredDisplayMode = deriveFeaturedDisplayMode(row);
  const featuredShowName = row.featured_show_name !== undefined
    ? flag(row.featured_show_name, true)
    : (featuredDisplayMode === 'icon_text' || featuredDisplayMode === 'image_text');
  return {
    id: normalizeRowId(row.id) || newRowId('cat'),
    brand_id: text(row.brand_id, 120),
    name: text(row.name, 120),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    order_index: int(row.order_index, 0, 10000),
    parent_id: row.parent_id ? normalizeRowId(row.parent_id) || null : null,
    description: text(row.description, 500),
    display_mode: CATEGORY_DISPLAY_MODES.includes(lower(row.display_mode, 24)) ? lower(row.display_mode, 24) : undefined,
    icon_name: text(row.icon_name, 40) || undefined,
    icon_image: safeHttpsUrl(row.icon_image, 500) || undefined,
    custom_badge: text(row.custom_badge, 24) || undefined,
    featured: flag(row.featured, false),
    featured_order: Math.max(1, int(row.featured_order, 1, 999) || 1),
    featured_image: safeHttpsUrl(row.featured_image, 500) || undefined,
    featured_show_name: featuredShowName,
    featured_display_mode: featuredDisplayMode,
    featured_text_color: optionalHexColor(row.featured_text_color, '') || undefined,
    featured_text_size: ['small', 'normal', 'large'].includes(lower(row.featured_text_size, 16)) ? lower(row.featured_text_size, 16) : 'normal',
    featured_text_bold: flag(row.featured_text_bold, false),
    featured_label: text(row.featured_label ?? row.featuredLabel, 80) || undefined,
    featured_icon_position: safeIconPosition(row.featured_icon_position ?? row.featuredIconPosition, 'top'),
    featured_icon_size: safeIconSize(row.featured_icon_size ?? row.featuredIconSize, 24, 120, 64),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizePage(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('pg'),
    brand_id: text(row.brand_id, 120),
    title: text(row.title, 160),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    body: text(row.body, 60000),
    published: flag(row.published, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}


// ---------------------------------------------------------------------------
// EdTech / courses
// ---------------------------------------------------------------------------

export const LESSON_TYPES = Object.freeze(['video', 'live']);

export function normalizeCourse(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('crs'),
    brand_id: text(row.brand_id, 120),
    title: text(row.title || row.name, 160),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    price: money(row.price),
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    description: text(row.description, 4000),
    cover_url: safeUrl(row.cover_url),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export function normalizeClass(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('cls'),
    brand_id: text(row.brand_id, 120),
    course_id: normalizeRowId(row.course_id) || '',
    title: text(row.title, 160),
    type: LESSON_TYPES.includes(lower(row.type, 8)) ? lower(row.type, 8) : 'video',
    video_url: safeUrl(row.video_url),
    duration_minutes: int(row.duration_minutes, 0, 100000),
    order_index: int(row.order_index, 0, 10000),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

// A live class session is created by `nocode-middle-worker` (RealtimeKit). Until a
// session exists the customer portal shows the `clean_setup` state instead of a
// broken join button.
export function normalizeLiveClass(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('lvc'),
    brand_id: text(row.brand_id, 120),
    course_id: normalizeRowId(row.course_id) || '',
    title: text(row.title, 160),
    status: ['scheduled', 'live', 'ended'].includes(lower(row.status, 12)) ? lower(row.status, 12) : 'scheduled',
    starts_at: text(row.starts_at, 40),
    ends_at: text(row.ends_at, 40),
    join_url: safeUrl(row.join_url),
    session_id: text(row.session_id, 120),
    meeting_token: text(row.meeting_token, 400),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

// `join_live_class` for one customer:
//   locked       -> the customer does not own the course
//   live         -> a RealtimeKit session is running, the join URL/token is returned
//   clean_setup  -> no session yet, the portal shows the "class not started" state
export function liveClassAccess({ ownsCourse = false, liveClass = null, now = Date.now() } = {}) {
  if (!ownsCourse) return { allowed: false, mode: 'locked', join_url: '', token: '', starts_at: '', ends_at: '' };
  if (!liveClass) return { allowed: true, mode: 'clean_setup', join_url: '', token: '', starts_at: '', ends_at: '' };
  const session = normalizeLiveClass(liveClass);
  const startsAt = Date.parse(session.starts_at || '');
  const endsAt = Date.parse(session.ends_at || '');
  const running = session.status === 'live'
    && (!Number.isFinite(endsAt) || endsAt > now)
    && (!Number.isFinite(startsAt) || startsAt <= now + 5 * 60 * 1000);
  if (!running) {
    return {
      allowed: true,
      mode: 'clean_setup',
      join_url: '',
      token: '',
      starts_at: session.starts_at,
      ends_at: session.ends_at,
    };
  }
  return {
    allowed: true,
    mode: 'live',
    join_url: session.join_url,
    token: session.meeting_token,
    starts_at: session.starts_at,
    ends_at: session.ends_at,
    session_id: session.session_id,
  };
}


// ---------------------------------------------------------------------------
// Admin-controlled category features (`platform:category-features`)
// ---------------------------------------------------------------------------

// Which buttons / modules each category shows. The Admin Panel flips these and the
// customer portal returns ONLY the enabled ones.
export const CATEGORY_FEATURE_CATALOG = Object.freeze({
  ecommerce: Object.freeze([
    'orders',
    'invoices',
    'order_moderator',
    'cancel_order',
    'courier_tracking',
    'payment_link',
    'support',
  ]),
  digital: Object.freeze([
    'courses',
    'recorded_classes',
    'live_classes',
    'join_live_class',
    'invoices',
    'order_moderator',
    'cancel_order',
    'certificates',
    'support',
  ]),
});

export const CATEGORY_FEATURE_LABELS = Object.freeze({
  orders: 'My Orders',
  invoices: 'Invoices',
  order_moderator: 'Order Moderator',
  cancel_order: 'Cancel Order',
  courier_tracking: 'Courier Tracking',
  payment_link: 'Payment Link',
  support: 'Support',
  courses: 'My Courses',
  recorded_classes: 'Recorded Classes',
  live_classes: 'Live Classes',
  join_live_class: 'Join Live Class',
  certificates: 'Certificates',
});

export function defaultCategoryFeatures() {
  const out = {};
  for (const [category, keys] of Object.entries(CATEGORY_FEATURE_CATALOG)) {
    out[category] = Object.fromEntries(keys.map((key) => [key, true]));
  }
  return out;
}

export function normalizeCategoryFeatures(raw) {
  const base = defaultCategoryFeatures();
  if (!raw || typeof raw !== 'object') return base;
  const source = raw.features && typeof raw.features === 'object' ? raw.features : raw;
  const out = {};
  for (const [category, keys] of Object.entries(CATEGORY_FEATURE_CATALOG)) {
    const entry = source?.[category] && typeof source[category] === 'object' ? source[category] : {};
    out[category] = Object.fromEntries(keys.map((key) => [key, flag(entry[key], true)]));
  }
  return out;
}

export function normalizeSiteType(value, fallback = 'ecommerce') {
  const type = lower(value, 16);
  if (CUSTOMER_SITE_TYPES.includes(type)) return type;
  if (['edtech', 'course', 'courses', 'lms'].includes(type)) return 'digital';
  if (['shop', 'store', 'physical'].includes(type)) return 'ecommerce';
  return fallback;
}

// The customer portal asks: "which buttons do I render?" — this is the single answer.
export function customerFeatureView({ siteType = 'ecommerce', features = null } = {}) {
  const type = normalizeSiteType(siteType);
  const normalized = normalizeCategoryFeatures(features);
  const enabledKeys = Object.keys(normalized[type] || {}).filter((key) => normalized[type][key] === true);
  return {
    site_type: type,
    buttons: enabledKeys.map((key) => ({
      key,
      label: CATEGORY_FEATURE_LABELS[key] || key,
      enabled: true,
    })),
    enabled: enabledKeys,
    hidden: Object.keys(normalized[type] || {}).filter((key) => normalized[type][key] !== true),
  };
}

export function isFeatureEnabled(features, siteType, key) {
  const type = normalizeSiteType(siteType);
  const normalized = normalizeCategoryFeatures(features);
  return normalized?.[type]?.[lower(key, 40)] === true;
}


// ---------------------------------------------------------------------------
// Site-Builder documents (site_settings / posts / categories / pages / tracking / agents)
// ---------------------------------------------------------------------------

const HOSTNAME_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const SIZE_VALUES = Object.freeze(['small', 'medium', 'large']);

// Accepts `https://Shop.Example.com/x?y`, `shop.example.com`, `:port` and a trailing dot.
export function normalizeHostnameValue(value) {
  const raw = String(value === null || value === undefined ? '' : value)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split('?')[0]
    .replace(/:\d+$/, '')
    .replace(/\.$/, '');
  return HOSTNAME_RE.test(raw) ? raw : '';
}

export function hexColor(value, fallback = '#3b82f6') {
  const raw = text(value, 16);
  return HEX_COLOR_RE.test(raw) ? raw : fallback;
}

function sizeValue(value, fallback = 'medium') {
  const raw = lower(value, 8);
  return SIZE_VALUES.includes(raw) ? raw : fallback;
}

// Product / course grid columns. Mobile: 1-3 (default 2), Desktop: 2-4 (default 3).
// Only these exact integers are stored, so a KV document can never inject a CSS class.
const MOBILE_GRID_COLS = Object.freeze([1, 2, 3]);
const DESKTOP_GRID_COLS = Object.freeze([2, 3, 4, 5, 6]);
const FONT_STYLE_VALUES = Object.freeze(['sans', 'geometric', 'display', 'serif', 'mono']);
const POST_STYLE_VALUES = Object.freeze(['seamless', 'boxed']);
const NOTICE_DIRECTION_VALUES = Object.freeze(['left', 'right']);
const NOTICE_SPEED_VALUES = Object.freeze(['slow', 'normal', 'fast']);

function gridCols(value, allowed, fallback) {
  const numeric = Math.trunc(Number(value));
  return allowed.includes(numeric) ? numeric : fallback;
}

// Deep-clamps a browser-supplied config object so a KV document can never be unbounded.
export function sanitizeConfig(value, depth = 0) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.slice(0, 4000);
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  if (typeof value === 'boolean') return value;
  if (depth >= 4) return null;
  if (Array.isArray(value)) return value.slice(0, 40).map((entry) => sanitizeConfig(entry, depth + 1));
  if (typeof value !== 'object') return null;
  const out = {};
  for (const [key, entry] of Object.entries(value).slice(0, 60)) {
    const safeKey = text(key, 60);
    if (!safeKey) continue;
    const next = sanitizeConfig(entry, depth + 1);
    if (next !== null && next !== undefined) out[safeKey] = next;
  }
  return out;
}

const UNSAFE_THEME_CSS_RE = /(@import\b|@charset\b|@namespace\b|@document\b|javascript\s*:|vbscript\s*:|expression\s*\(|-moz-binding\s*:|behavior\s*:|progid\s*:|data\s*:\s*(?:text\/html|application\/))/i;
const POSITION_VALUES = Object.freeze(['left', 'center', 'right']);
const GRADIENT_MODE_VALUES = Object.freeze(['solid', 'linear', 'radial']);
const NAME_MODE_VALUES = Object.freeze(['solid', 'gradient']);
const NAME_SIZE_VALUES = Object.freeze(['small', 'normal', 'medium', 'large']);

function optionalHexColor(value, fallback = '') {
  if (value === undefined || value === null) return fallback;
  const raw = text(value, 16);
  if (raw === '') return '';
  return HEX_COLOR_RE.test(raw) ? raw.toLowerCase() : fallback;
}

function positionValue(value, fallback = 'left') {
  const raw = lower(value, 12);
  return POSITION_VALUES.includes(raw) ? raw : fallback;
}

function gradientModeValue(value, fallback = 'solid') {
  const raw = lower(value, 16);
  if (raw === 'gradient') return 'linear';
  return GRADIENT_MODE_VALUES.includes(raw) ? raw : fallback;
}

function nameModeValue(value, fallback = 'solid') {
  const raw = lower(value, 16);
  return NAME_MODE_VALUES.includes(raw) ? raw : fallback;
}

function nameSizeValue(value, fallback = 'normal') {
  const raw = lower(value, 12);
  if (raw === 'medium') return 'normal';
  return NAME_SIZE_VALUES.includes(raw) ? raw : fallback;
}

function fontStyleValue(value, fallback = 'sans') {
  const raw = lower(value, 16);
  return FONT_STYLE_VALUES.includes(raw) ? raw : fallback;
}

function postStyleValue(value, fallback = 'seamless') {
  const raw = lower(value, 16);
  return POST_STYLE_VALUES.includes(raw) ? raw : fallback;
}

function noticeDirectionValue(value, fallback = 'left') {
  const raw = lower(value, 12);
  return NOTICE_DIRECTION_VALUES.includes(raw) ? raw : fallback;
}

function noticeSpeedValue(value, fallback = 'normal') {
  const raw = lower(value, 12);
  return NOTICE_SPEED_VALUES.includes(raw) ? raw : fallback;
}

function safeAngle(value, fallback = 135) {
  if (value === undefined || value === null || value === '') return fallback;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.max(0, Math.min(360, Math.round(numeric))) : fallback;
}

function safeGradientStops(raw, fallback = []) {
  const list = Array.isArray(raw)
    ? raw
    : (typeof raw === 'string' && raw.trim() ? raw.split(',') : fallback);
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const item of list) {
    const hex = String(item || '').trim().toLowerCase();
    if (HEX_COLOR_RE.test(hex)) out.push(hex);
    if (out.length >= 3) break;
  }
  return out;
}

export function safeGradientSpec(raw, fallback = { stops: [], angle: 135 }) {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  const stopsSource = obj ? obj.stops : raw;
  const stops = safeGradientStops(stopsSource, fallback.stops || []);
  const angle = obj ? safeAngle(obj.angle, fallback.angle ?? 135) : safeAngle(undefined, fallback.angle ?? 135);
  return { stops, angle };
}

export function safeCustomThemeCss(raw) {
  if (typeof raw !== 'string') return '';
  let css = raw.replace(/\0/g, '').slice(0, 4000);
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  css = css.replace(/[<>]/g, '');
  css = css.replace(/@(?:import|charset|namespace|document)\b[^;{}]*;?/gi, '');
  css = css.replace(/url\s*\(([^)]*)\)/gi, (_match, inner) => {
    const cleaned = String(inner || '').trim().replace(/^["']|["']$/g, '').trim();
    if (!cleaned || /[\s"'\\]/.test(cleaned)) return 'none';
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol === 'https:') return `url("${parsed.toString()}")`;
    } catch {
      return 'none';
    }
    return 'none';
  });
  const sanitizeDecls = (block) => String(block || '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => {
      if (!part) return false;
      const idx = part.indexOf(':');
      if (idx <= 0) return false;
      const prop = part.slice(0, idx).trim();
      const val = part.slice(idx + 1).trim();
      if (!prop || !val) return false;
      if (!/^(?:--[a-z0-9_-]+|[a-z-]+)$/i.test(prop)) return false;
      if (UNSAFE_THEME_CSS_RE.test(part)) return false;
      if (/[{}]/.test(part)) return false;
      return true;
    })
    .join(';');
  if (!css.includes('{') && !css.includes('}')) return sanitizeDecls(css);
  const rules = [];
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = blockRe.exec(css)) !== null) {
    const sel = String(match[1] || '').trim().replace(/\s+/g, ' ');
    if (!sel || UNSAFE_THEME_CSS_RE.test(sel) || sel.startsWith('@')) continue;
    const decls = sanitizeDecls(match[2]);
    if (decls) rules.push(`${sel}{${decls}}`);
  }
  return rules.join('');
}

// The single `site_settings` record the Website Builder edits. Everything the dashboard
// renders is stored here — never in Neon, never in a browser database.
export function normalizeSiteSettings(row = {}) {
  const source = row && typeof row === 'object' ? row : {};
  const domain = normalizeHostnameValue(source.domain);
  const subdomain = normalizeHostnameValue(source.subdomain);
  const siteMode = lower(source.site_mode || source.mode, 24);
  const appType = lower(source.app_type, 16);
  const footerButtons = (Array.isArray(source.footer_buttons) ? source.footer_buttons : [])
    .slice(0, 12)
    .map((entry) => {
      if (typeof entry === 'string') return { label: text(entry, 60), url: '', url_or_page: '', is_external: true };
      const resolvedUrl = safeUrl(entry?.url || entry?.href || entry?.url_or_page);
      return {
        label: text(entry?.label || entry?.name, 60),
        url: resolvedUrl,
        url_or_page: text(entry?.url_or_page || entry?.url || entry?.href, 500),
        is_external: flag(entry?.is_external, true),
      };
    })
    .filter((entry) => entry.label || entry.url || entry.url_or_page);
  const socialLinksRaw = Array.isArray(source.social_links)
    ? source.social_links
    : footerButtons.map((entry) => ({ label: entry.label, url: entry.url || entry.url_or_page }));
  const socialLinks = socialLinksRaw
    .slice(0, 12)
    .map((entry) => ({
      label: text(entry?.label || entry?.name, 40),
      url: safeUrl(entry?.url || entry?.href),
    }))
    .filter((entry) => entry.label && entry.url);

  const pageBgMode = gradientModeValue(source.page_bg_mode ?? source.bg_mode ?? source.bgMode, 'solid');
  const pageGradient = source.page_gradient
    ? safeGradientSpec(source.page_gradient, { stops: ['#050505', '#0f172a'], angle: 135 })
    : {
        stops: safeGradientStops(source.bg_gradient_stops ?? source.bgGradientStops, ['#050505', '#0f172a']),
        angle: safeAngle(source.bg_gradient_angle ?? source.bgGradientAngle, 135),
      };
  const headerBgMode = gradientModeValue(source.header_bg_mode ?? source.headerBgMode, 'solid');
  const headerGradient = source.header_gradient
    ? safeGradientSpec(source.header_gradient, { stops: [], angle: 90 })
    : {
        stops: safeGradientStops(source.header_bg_gradient_stops ?? source.headerBgGradientStops, []),
        angle: safeAngle(source.header_bg_gradient_angle ?? source.headerBgGradientAngle, 90),
      };
  const footerBgMode = gradientModeValue(source.footer_bg_mode ?? source.footerBgMode, 'solid');
  const footerGradient = source.footer_gradient
    ? safeGradientSpec(source.footer_gradient, { stops: [], angle: 90 })
    : {
        stops: safeGradientStops(source.footer_bg_gradient_stops ?? source.footerBgGradientStops, []),
        angle: safeAngle(source.footer_bg_gradient_angle ?? source.footerBgGradientAngle, 90),
      };
  const siteNameMode = nameModeValue(source.site_name_mode ?? source.siteNameMode, 'solid');
  const siteNameGradient = source.site_name_gradient
    ? safeGradientSpec(source.site_name_gradient, { stops: ['#34d399', '#38bdf8'], angle: 90 })
    : {
        stops: safeGradientStops(source.site_name_gradient_stops ?? source.siteNameGradientStops, ['#34d399', '#38bdf8']),
        angle: safeAngle(source.site_name_gradient_angle ?? source.siteNameGradientAngle, 90),
      };

  const brandLogoUrl = safeUrl(source.brand_logo_url || source.site_logo || '');
  const hasExplicitSiteName = Object.prototype.hasOwnProperty.call(source, 'site_name');
  const normalizedSiteName = hasExplicitSiteName ? text(source.site_name, 120) : text(source.site_name, 120);

  return {
    id: normalizeRowId(source.id) || normalizeRowId(source.brand_id) || '',
    client_id: lower(source.client_id, 120),
    brand_id: text(source.brand_id, 120),
    brand_unique_code: text(source.brand_unique_code, 80),
    owner_email: lower(source.owner_email, 160),
    site_name: normalizedSiteName,
    tagline: text(source.tagline, 160),
    site_logo: safeUrl(source.site_logo || brandLogoUrl),
    brand_logo_url: brandLogoUrl,
    show_logo: flag(source.show_logo ?? source.showLogo, true),
    show_favicon: flag(source.show_favicon ?? source.showFavicon, true),
    show_site_name: flag(source.show_site_name ?? source.showSiteName, true),
    show_hero_heading: flag(source.show_hero_heading ?? source.showHeroHeading, false),
    logo_position: positionValue(source.logo_position ?? source.logoPosition, 'left'),
    account_icon_position: positionValue(source.account_icon_position ?? source.accountIconPosition, 'right'),
    account_icon_color: optionalHexColor(source.account_icon_color ?? source.accountIconColor, ''),
    account_icon_bg_color: optionalHexColor(source.account_icon_bg_color ?? source.accountIconBgColor, ''),
    site_name_color: optionalHexColor(source.site_name_color ?? source.siteNameColor, '#ffffff'),
    site_name_mode: siteNameMode,
    site_name_gradient: siteNameGradient,
    site_name_size: nameSizeValue(source.site_name_size ?? source.siteNameSize, 'normal'),
    site_name_bold: flag(source.site_name_bold ?? source.siteNameBold, true),
    site_name_font_style: fontStyleValue(source.site_name_font_style ?? source.siteNameFontStyle, 'sans'),
    notice_enabled: flag(source.notice_enabled ?? source.noticeEnabled, false),
    notice_mode: safeEnum(source.notice_mode ?? source.noticeMode, NOTICE_MODES, 'text'),
    notice_text: text(source.notice_text ?? source.noticeText, 300),
    notice_link: safeHttpsUrl(source.notice_link ?? source.noticeLink, 500),
    notice_image_url: safeHttpsUrl(source.notice_image_url ?? source.noticeImageUrl, 500),
    notice_image_width: Math.max(16, Math.min(1200, Math.trunc(Number(source.notice_image_width ?? source.noticeImageWidth) || 120))),
    notice_image_height: Math.max(16, Math.min(160, Math.trunc(Number(source.notice_image_height ?? source.noticeImageHeight) || 32))),
    notice_direction: noticeDirectionValue(source.notice_direction ?? source.noticeDirection, 'left'),
    notice_speed: noticeSpeedValue(source.notice_speed ?? source.noticeSpeed, 'normal'),
    notice_bg_color: hexColor(source.notice_bg_color ?? source.noticeBgColor, '#0f172a'),
    notice_text_color: hexColor(source.notice_text_color ?? source.noticeTextColor, '#f8fafc'),
    notice_size: nameSizeValue(source.notice_size ?? source.noticeSize, 'normal'),
    notice_font_size: Math.max(10, Math.min(28, Math.trunc(Number(source.notice_font_size ?? source.noticeFontSize) || 14))),
    notice_bold: flag(source.notice_bold ?? source.noticeBold, false),
    notice_font_weight: safeNoticeWeight(source.notice_font_weight ?? source.noticeFontWeight, flag(source.notice_bold ?? source.noticeBold, false) ? 700 : 500),
    notice_font_style: fontStyleValue(source.notice_font_style ?? source.noticeFontStyle, 'sans'),
    category_display_mode: safeEnum(source.category_display_mode ?? source.categoryDisplayMode, CATEGORY_DISPLAY_MODES, 'text'),
    category_desktop_max: safeCategoryMax(source.category_desktop_max ?? source.categoryDesktopMax, 1, 8),
    category_mobile_max: safeCategoryMax(source.category_mobile_max ?? source.categoryMobileMax, 0, 3),
    category_show_names_desktop: flag(source.category_show_names_desktop ?? source.categoryShowNamesDesktop, true),
    category_show_names_mobile: flag(source.category_show_names_mobile ?? source.categoryShowNamesMobile, true),
    category_text_color: optionalHexColor(source.category_text_color ?? source.categoryTextColor, ''),
    category_font_size: safeCategoryFontSize(source.category_font_size ?? source.categoryFontSize, 14),
    category_icon_position: safeIconPosition(source.category_icon_position ?? source.categoryIconPosition, 'left'),
    category_icon_size: safeIconSize(source.category_icon_size ?? source.categoryIconSize, 12, 48, 18),
    ad_banners_enabled: flag(source.ad_banners_enabled ?? source.adBannersEnabled, false),
    ad_banners: safeAdBannersList(source.ad_banners ?? source.adBanners),
    ad_banners_direction: safeAdBannerDirection(source.ad_banners_direction ?? source.adBannersDirection, 'ltr'),
    ad_banners_interval_sec: safeAdBannerInterval(source.ad_banners_interval_sec ?? source.adBannersIntervalSec, 5),
    ad_banners_pause_on_hover: flag(source.ad_banners_pause_on_hover ?? source.adBannersPauseOnHover, true),
    featured_categories_enabled: flag(source.featured_categories_enabled ?? source.featuredCategoriesEnabled, true),
    featured_categories_title: text(source.featured_categories_title ?? source.featuredCategoriesTitle, 80) || 'Featured Categories',
    featured_categories_auto_slide: flag(source.featured_categories_auto_slide ?? source.featuredCategoriesAutoSlide, false),
    homepage_rows: safeHomepageRowsList(source.homepage_rows ?? source.homepageRows),
    post_style: postStyleValue(source.post_style ?? source.postStyle, 'seamless'),
    edtech_carousel: flag(source.edtech_carousel ?? source.edtechCarousel, false),
    primary_color: hexColor(source.primary_color ?? source.primaryColor, '#10b981'),
    bg_color: hexColor(source.bg_color ?? source.bgColor, '#050505'),
    page_bg_mode: pageBgMode,
    page_gradient: pageGradient,
    header_bg_color: optionalHexColor(source.header_bg_color ?? source.headerBgColor, ''),
    header_bg_mode: headerBgMode,
    header_gradient: headerGradient,
    card_bg_color: hexColor(source.card_bg_color ?? source.cardBgColor, '#111113'),
    footer_bg_color: optionalHexColor(source.footer_bg_color ?? source.footerBgColor, ''),
    footer_bg_mode: footerBgMode,
    footer_gradient: footerGradient,
    text_color: hexColor(source.text_color ?? source.textColor, '#f4f4f5'),
    btn_text_color: hexColor(source.btn_text_color ?? source.btnTextColor, '#050505'),
    custom_theme_css: safeCustomThemeCss(source.custom_theme_css ?? source.customThemeCss ?? ''),
    footer_note: text(source.footer_note ?? source.footerNote, 120),
    social_links: socialLinks,
    text_size: sizeValue(source.text_size ?? source.textSize),
    mobile_cols: gridCols(source.mobile_cols ?? source.mobileCols, MOBILE_GRID_COLS, 2),
    desktop_cols: gridCols(source.desktop_cols ?? source.desktopCols, DESKTOP_GRID_COLS, 3),
    show_default_home: flag(source.show_default_home, false),
    default_home_content: text(source.default_home_content, 4000),
    default_home_format_type: lower(source.default_home_format_type, 16) || 'standard',
    footer_buttons: footerButtons,
    subdomain,
    domain,
    origin_url: safeUrl(source.origin_url),
    domain_status: lower(source.domain_status, 32) || (domain ? 'pending_validation' : 'none'),
    custom_hostname_id: text(source.custom_hostname_id, 80),
    ssl_status: lower(source.ssl_status, 32),
    app_type: ['wordpress', 'laravel', 'no_code', 'nocode', 'external_site'].includes(appType) ? appType : '',
    project_type: lower(source.project_type, 32),
    site_type: normalizeSiteType(source.site_type),
    site_mode: SITE_MODES.includes(siteMode) ? siteMode : 'nocode',
    website_url: safeUrl(source.website_url),
    website_service_active: flag(source.website_service_active, false),
    website_service_expires_at: text(source.website_service_expires_at, 40),
    service_status: lower(source.service_status, 24) || 'inactive',
    created_at: text(source.created_at, 40),
    updated_at: text(source.updated_at, 40),
  };
}

// What an anonymous visitor of a live site may see. Owner email is included because the
// dashboard preview uses it for the admin check (it is never a credential).
export function publicSiteSettings(row = {}) {
  const settings = normalizeSiteSettings(row);
  return {
    id: settings.id,
    client_id: settings.client_id,
    brand_id: settings.brand_id,
    brand_unique_code: settings.brand_unique_code,
    owner_email: settings.owner_email,
    site_name: settings.site_name,
    tagline: settings.tagline,
    site_logo: settings.site_logo,
    brand_logo_url: settings.brand_logo_url,
    show_logo: settings.show_logo,
    show_favicon: settings.show_favicon,
    show_site_name: settings.show_site_name,
    show_hero_heading: settings.show_hero_heading,
    logo_position: settings.logo_position,
    account_icon_position: settings.account_icon_position,
    account_icon_color: settings.account_icon_color,
    account_icon_bg_color: settings.account_icon_bg_color,
    site_name_color: settings.site_name_color,
    site_name_mode: settings.site_name_mode,
    site_name_gradient: settings.site_name_gradient,
    site_name_size: settings.site_name_size,
    site_name_bold: settings.site_name_bold,
    site_name_font_style: settings.site_name_font_style,
    notice_enabled: settings.notice_enabled,
    notice_mode: settings.notice_mode,
    notice_text: settings.notice_text,
    notice_link: settings.notice_link,
    notice_image_url: settings.notice_image_url,
    notice_image_width: settings.notice_image_width,
    notice_image_height: settings.notice_image_height,
    notice_direction: settings.notice_direction,
    notice_speed: settings.notice_speed,
    notice_bg_color: settings.notice_bg_color,
    notice_text_color: settings.notice_text_color,
    notice_size: settings.notice_size,
    notice_font_size: settings.notice_font_size,
    notice_bold: settings.notice_bold,
    notice_font_weight: settings.notice_font_weight,
    notice_font_style: settings.notice_font_style,
    category_display_mode: settings.category_display_mode,
    category_desktop_max: settings.category_desktop_max,
    category_mobile_max: settings.category_mobile_max,
    category_show_names_desktop: settings.category_show_names_desktop,
    category_show_names_mobile: settings.category_show_names_mobile,
    category_text_color: settings.category_text_color,
    category_font_size: settings.category_font_size,
    category_icon_position: settings.category_icon_position,
    category_icon_size: settings.category_icon_size,
    ad_banners_enabled: settings.ad_banners_enabled,
    ad_banners: settings.ad_banners,
    ad_banners_direction: settings.ad_banners_direction,
    ad_banners_interval_sec: settings.ad_banners_interval_sec,
    ad_banners_pause_on_hover: settings.ad_banners_pause_on_hover,
    featured_categories_enabled: settings.featured_categories_enabled,
    featured_categories_title: settings.featured_categories_title,
    featured_categories_auto_slide: settings.featured_categories_auto_slide,
    homepage_rows: settings.homepage_rows,
    post_style: settings.post_style,
    edtech_carousel: settings.edtech_carousel === true,
    primary_color: settings.primary_color,
    bg_color: settings.bg_color,
    page_bg_mode: settings.page_bg_mode,
    page_gradient: settings.page_gradient,
    header_bg_color: settings.header_bg_color,
    header_bg_mode: settings.header_bg_mode,
    header_gradient: settings.header_gradient,
    card_bg_color: settings.card_bg_color,
    footer_bg_color: settings.footer_bg_color,
    footer_bg_mode: settings.footer_bg_mode,
    footer_gradient: settings.footer_gradient,
    text_color: settings.text_color,
    btn_text_color: settings.btn_text_color,
    custom_theme_css: settings.custom_theme_css,
    footer_note: settings.footer_note,
    social_links: settings.social_links,
    text_size: settings.text_size,
    mobile_cols: settings.mobile_cols,
    desktop_cols: settings.desktop_cols,
    show_default_home: settings.show_default_home,
    default_home_content: settings.default_home_content,
    default_home_format_type: settings.default_home_format_type,
    footer_buttons: settings.footer_buttons,
    subdomain: settings.subdomain,
    domain: settings.domain,
    site_type: settings.site_type,
    site_mode: settings.site_mode,
    app_type: settings.app_type,
  };
}

// A `posts` document row (Admin CMS post / custom page).
export function normalizePostRow(row = {}) {
  const digital = row?.digital_settings && typeof row.digital_settings === 'object' ? row.digital_settings : {};
  const keywords = Array.isArray(row?.seo_keywords)
    ? row.seo_keywords
    : String(row?.seo_keywords || '').split(',');
  return {
    id: normalizeRowId(row.id) || newRowId('post'),
    brand_id: text(row.brand_id, 120),
    title: text(row.title, 160),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    category_id: text(row.category_id, 120),
    category_slug: SLUG_RE.test(text(row.category_slug, 120)) ? text(row.category_slug, 120) : 'general',
    content: text(row.content ?? row.body, 60000),
    thumbnail: safeUrl(row.thumbnail || row.thumb_url),
    product_type: lower(row.product_type, 16) || 'physical',
    price: money(row.price),
    serial: int(row.serial, 0, 100000),
    course_id: lower(row.course_id, 60),
    views_count: int(row.views_count, 0),
    is_hidden: flag(row.is_hidden ?? row.isHidden, false),
    is_custom_page: flag(row.is_custom_page, false),
    summary: text(row.summary, 400),
    tags: (Array.isArray(row.tags) ? row.tags : []).slice(0, 20).map((tag) => text(tag, 40)).filter(Boolean),
    seo_title: text(row.seo_title || row.seoTitle, 70),
    seo_description: text(row.seo_description || row.seoDescription, 180),
    seo_keywords: keywords.slice(0, 20).map((tag) => text(tag, 40)).filter(Boolean),
    og_image: safeUrl(row.og_image),
    format_type: lower(row.format_type, 16) || 'standard',
    video_url: safeUrl(row.video_url ?? digital.video_url),
    video_thumbnail: safeUrl(row.video_thumbnail ?? digital.video_thumbnail),
    video_radius: int(row.video_radius ?? digital.video_radius, 0, 40),
    card_animation: ['none', 'fade-up', 'slide-left', 'slide-right', 'hover-lift', 'zoom-soft', 'glow-border'].includes(lower(row.card_animation ?? digital.card_animation, 24))
      ? lower(row.card_animation ?? digital.card_animation, 24)
      : 'none',
    card_aspect: ['1:1', '4:3', '4:5', 'auto'].includes(text(row.card_aspect, 12)) ? text(row.card_aspect, 12) : '4:3',
    card_fit: lower(row.card_fit, 12) === 'contain' ? 'contain' : 'cover',
    show_card_title: flag(row.show_card_title, true),
    card_action_mode: ['none', 'buy_now', 'enroll_now', 'custom'].includes(lower(row.card_action_mode, 16))
      ? lower(row.card_action_mode, 16)
      : 'none',
    card_action_label: text(row.card_action_label, 40),
    digital_settings: sanitizeConfig(digital) || {},
    // Prompt 6 Designer structured blocks ride along on the post row (and in
    // digital_settings for older readers). Sanitized by designerCore before
    // they reach here; absent on ordinary Website Builder posts.
    design_blocks: Array.isArray(row.design_blocks) ? row.design_blocks.slice(0, 24) : [],
    design_seo: row.design_seo && typeof row.design_seo === 'object' ? row.design_seo : null,
    shape: row.shape && typeof row.shape === 'object' ? row.shape : { shape: 'none', radius_pct: 0 },
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

// A nav-category row (`categories` document).
export function normalizeNavCategory(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('cat'),
    brand_id: text(row.brand_id, 120),
    name: text(row.name, 120) || 'General',
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    description: text(row.description, 400),
    icon_name: text(row.icon_name, 60),
    icon_image: safeUrl(row.icon_image),
    custom_badge: text(row.custom_badge, 40),
    parent_id: normalizeRowId(row.parent_id) || '',
    order_index: int(row.order_index, 0, 10000),
    active: flag(row.active, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

// A custom page row (`pages` document).
export function normalizeSitePage(row = {}) {
  return {
    id: normalizeRowId(row.id) || newRowId('pg'),
    brand_id: text(row.brand_id, 120),
    title: text(row.title, 160),
    slug: SLUG_RE.test(text(row.slug, 120)) ? text(row.slug, 120) : '',
    body: text(row.body ?? row.content, 60000),
    published: flag(row.published, true),
    created_at: text(row.created_at, 40),
    updated_at: text(row.updated_at, 40),
  };
}

export const SITE_ROW_BUILDERS = Object.freeze({
  posts: normalizePostRow,
  categories: normalizeNavCategory,
  pages: normalizeSitePage,
});

// Server-Side Tracking (6 CAPI channels). Tokens stay inside the authenticated route —
// the anonymous tracking document (`tracking`) only ever exposes booleans.
export const TRACKING_PLATFORMS = Object.freeze([
  ['meta', ['pixel_id', 'access_token', 'test_code']],
  ['ga4', ['measurement_id', 'api_secret']],
  ['tiktok', ['pixel_id', 'access_token']],
  ['twitter', ['pixel_id', 'token']],
  ['linkedin', ['partner_id', 'access_token']],
  ['pinterest', ['tag_id', 'access_token', 'ad_account_id']],
]);

export function normalizeTrackingSettings(row = {}) {
  const out = {
    brand_id: text(row.brand_id, 120),
    client_id: lower(row.client_id, 120),
    domain: normalizeHostnameValue(row.domain) || lower(row.domain, 253) || 'default',
    track_page_view: flag(row.track_page_view, true),
    track_time_spent: flag(row.track_time_spent, true),
    track_checkout: flag(row.track_checkout, true),
    track_purchase: flag(row.track_purchase, true),
    updated_at: text(row.updated_at, 40),
  };
  for (const [platform, fields] of TRACKING_PLATFORMS) {
    out[`${platform}_enabled`] = flag(row[`${platform}_enabled`], true);
    out[`${platform}_expires_at`] = text(row[`${platform}_expires_at`], 40) || null;
    for (const field of fields) {
      out[`${platform}_${field}`] = text(row[`${platform}_${field}`], 500);
    }
  }
  return out;
}

// The CAPI config gatewayworker reads from the hostname record (`record.capi`), in the
// nested per-channel shape `buildCapiRequests()` expects. Server-side only — a browser
// never receives this object.
export function trackingGatewayView(row = {}) {
  const settings = normalizeTrackingSettings(row);
  const now = Date.now();
  const active = (platform) => {
    if (settings[`${platform}_enabled`] !== true) return false;
    const expiresAt = settings[`${platform}_expires_at`];
    if (!expiresAt) return true;
    const parsed = Date.parse(expiresAt);
    return !Number.isFinite(parsed) || parsed > now;
  };
  const view = {};
  if (active('meta') && settings.meta_pixel_id && settings.meta_access_token) {
    view.meta = { pixel_id: settings.meta_pixel_id, access_token: settings.meta_access_token, test_event_code: settings.meta_test_code };
  }
  if (active('ga4') && settings.ga4_measurement_id && settings.ga4_api_secret) {
    view.ga4 = { measurement_id: settings.ga4_measurement_id, api_secret: settings.ga4_api_secret };
  }
  if (active('tiktok') && settings.tiktok_pixel_id && settings.tiktok_access_token) {
    view.tiktok = { pixel_id: settings.tiktok_pixel_id, access_token: settings.tiktok_access_token };
  }
  if (active('twitter') && settings.twitter_pixel_id && settings.twitter_token) {
    view.x = { pixel_id: settings.twitter_pixel_id, access_token: settings.twitter_token };
  }
  if (active('linkedin') && settings.linkedin_partner_id && settings.linkedin_access_token) {
    view.linkedin = { conversion_id: settings.linkedin_partner_id, access_token: settings.linkedin_access_token };
  }
  if (active('pinterest') && settings.pinterest_ad_account_id && settings.pinterest_access_token) {
    view.pinterest = { ad_account_id: settings.pinterest_ad_account_id, access_token: settings.pinterest_access_token };
  }
  return view;
}

// Social / Web Custom Agent configuration (KV only; no AI worker is called).
export function normalizeAgentConfig(row = {}) {
  const agentType = lower(row.agent_type, 12);
  return {
    client_id: lower(row.client_id, 120),
    brand_id: text(row.brand_id, 120),
    agent_type: agentType === 'social' ? 'social' : 'web',
    config: sanitizeConfig(row.config && typeof row.config === 'object' ? row.config : {}) || {},
    updated_at: text(row.updated_at, 40),
  };
}

// ---------------------------------------------------------------------------
// KV document access (kv is injected, so this stays testable)
// ---------------------------------------------------------------------------

async function kvGetJson(kv, key) {
  if (!kv || typeof kv.get !== 'function' || !key) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

async function kvPutJson(kv, key, value) {
  if (!kv || typeof kv.put !== 'function' || !key) return false;
  try {
    await kv.put(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export async function readDocument(kv, key) {
  return sanitizeDocument(await kvGetJson(kv, key));
}

export async function writeDocument(kv, key, document, now = new Date().toISOString()) {
  const safe = sanitizeDocument({ ...document, updated_at: now });
  const ok = await kvPutJson(kv, key, safe);
  return { ok, document: safe };
}

export async function listDocumentRows(kv, key) {
  const document = await readDocument(kv, key);
  return { rows: sortRows(document.rows), updated_at: document.updated_at };
}

export async function upsertDocumentRow(kv, key, row, now = new Date().toISOString()) {
  const document = await readDocument(kv, key);
  const { rows, row: saved } = upsertRowIn(document.rows, row, now);
  await writeDocument(kv, key, { ...document, rows }, now);
  return saved;
}

export async function patchDocumentRow(kv, key, id, patch, now = new Date().toISOString()) {
  const document = await readDocument(kv, key);
  const result = patchRowIn(document.rows, id, patch, now);
  if (!result.ok) return result;
  await writeDocument(kv, key, { ...document, rows: result.rows }, now);
  return result;
}

export async function deleteDocumentRow(kv, key, id, now = new Date().toISOString()) {
  const document = await readDocument(kv, key);
  const result = deleteRowIn(document.rows, id);
  if (!result.removed) return { removed: false };
  await writeDocument(kv, key, { ...document, rows: result.rows }, now);
  return { removed: true };
}

export async function deleteDocumentRows(kv, key, ids, now = new Date().toISOString()) {
  const document = await readDocument(kv, key);
  const wanted = new Set((Array.isArray(ids) ? ids : []).map(normalizeRowId).filter(Boolean));
  const rows = document.rows.filter((row) => !wanted.has(String(row.id || '')));
  const removed = document.rows.length - rows.length;
  if (removed > 0) await writeDocument(kv, key, { ...document, rows }, now);
  return { removed };
}

export async function readSettings(kv, key, defaults = {}) {
  const stored = await kvGetJson(kv, key);
  return { ...defaults, ...(stored && typeof stored === 'object' ? stored : {}) };
}

export async function patchSettings(kv, key, patch, defaults = {}, now = new Date().toISOString()) {
  const current = await readSettings(kv, key, defaults);
  const next = {
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
    updated_at: now,
  };
  const ok = await kvPutJson(kv, key, next);
  return { ok, settings: next };
}

export async function readCategoryFeatures(kv) {
  return normalizeCategoryFeatures(await kvGetJson(kv, CATEGORY_FEATURES_KEY));
}

export async function writeCategoryFeatures(kv, raw, now = new Date().toISOString()) {
  const features = normalizeCategoryFeatures(raw);
  const ok = await kvPutJson(kv, CATEGORY_FEATURES_KEY, {
    features,
    updated_at: now,
    updated_by: text(raw?.updated_by, 120),
  });
  return { ok, features };
}

export default {
  SECTION_ROW_LIMIT,
  CATEGORY_FEATURES_KEY,
  SECTION_SCOPES,
  PAY_KINDS,
  MY_KINDS,
  SITE_KINDS,
  SITE_DOCUMENT_KINDS,
  SITE_ROW_KINDS,
  CUSTOMER_SITE_TYPES,
  COURIER_PROVIDERS,
  MFS_PROVIDER_IDS,
  SITE_MODES,
  LESSON_TYPES,
  INVOICE_STATUSES,
  CATEGORY_FEATURE_CATALOG,
  CATEGORY_FEATURE_LABELS,
  newRowId,
  normalizeRowId,
  sectionKey,
  emptyDocument,
  sanitizeDocument,
  sortRows,
  findRow,
  upsertRowIn,
  patchRowIn,
  deleteRowIn,
  normalizePaymentNumber,
  paymentLinkSlug,
  normalizePaymentLink,
  normalizeCourierSettings,
  courierSettingsView,
  normalizeCourierBooking,
  normalizeNotificationSettings,
  normalizeFullCod,
  normalizeDigitalTelegram,
  normalizeInvoiceRecord,
  invoiceView,
  normalizeProfilePreferences,
  normalizeWebhookSettings,
  normalizeServiceStates,
  toggleServiceState,
  normalizeSiteModeConfig,
  normalizeDomainConfig,
  normalizeTrackingConfig,
  normalizeProduct,
  normalizeCategory,
  normalizePage,
  normalizeCourse,
  normalizeClass,
  normalizeLiveClass,
  liveClassAccess,
  defaultCategoryFeatures,
  normalizeCategoryFeatures,
  normalizeSiteType,
  customerFeatureView,
  isFeatureEnabled,
  readDocument,
  writeDocument,
  listDocumentRows,
  upsertDocumentRow,
  patchDocumentRow,
  deleteDocumentRow,
  deleteDocumentRows,
  readSettings,
  patchSettings,
  readCategoryFeatures,
  writeCategoryFeatures,
  normalizeHostnameValue,
  hexColor,
  sanitizeConfig,
  normalizeSiteSettings,
  publicSiteSettings,
  normalizePostRow,
  normalizeNavCategory,
  normalizeSitePage,
  SITE_ROW_BUILDERS,
  TRACKING_PLATFORMS,
  normalizeTrackingSettings,
  trackingGatewayView,
  normalizeAgentConfig,
};
