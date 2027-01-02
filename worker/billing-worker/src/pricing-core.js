// Pure billing state machine for billingworker (no `cloudflare:workers` import, so it
// is unit-testable with plain `node --test`).
//
// Platform prices are ALWAYS read from SOCIAL_AGENT_WEBSITE_SERVICE_KV
// `platform:pricing` on the server. The browser never sends a price.
//
// A service subscription is bought for 30 days. Each purchased service keeps its own
// `expires_at`, so when one expires only that service is switched OFF in the service
// KV — every other active service stays untouched.
//
// Invoices: pending -> (paid | cancelled | expired). A pending invoice can be
// cancelled by the customer for 15 minutes; afterwards the DO alarm expires it.
// Paid / cancelled / expired invoices are retained for 30 days.

import { hmacSha256Hex, timingSafeEqualHex } from '../../shared/checkoutSignature.js';

export const SERVICE_PERIOD_DAYS = 30;
export const SERVICE_PERIOD_MS = SERVICE_PERIOD_DAYS * 24 * 60 * 60 * 1000;
export const PENDING_INVOICE_TTL_MS = 15 * 60 * 1000;
export const INVOICE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_INVOICES = 500;

// 4-step alarm: 7-day, 3-day and 1-day reminders, then the 30-day OFF switch.
export const REMINDER_STAGES = Object.freeze([7, 3, 1]);
export const REMINDER_STAGE_KEYS = Object.freeze({ 7: 'd7', 3: 'd3', 1: 'd1' });

// Which KV namespace holds each service's ON/OFF flag.
//   `service` -> SOCIAL_AGENT_WEBSITE_SERVICE_KV (website + CAPI + custom domain)
//   `brand`   -> BRAND_KV (payments, notifications, courier, inventory)
export const SERVICE_KV_TARGETS = Object.freeze({
  'no-code-website': 'service',
  'custom-domain': 'service',
  capi: 'service',
  'business-email': 'service',
  'personal-mfs': 'brand',
  'local-gateway': 'brand',
  'international-gateway': 'brand',
  notifications: 'brand',
  courier: 'brand',
  inventory: 'brand',
  // Split CAPI + the CNAME edge cache (dashboard feature names). Kept here so the KV
  // ON/OFF map routes them correctly as soon as `platform:pricing` lists them.
  site_capi: 'service',
  extra_capi_events_100k: 'service',
  cname_edge_cache: 'service',
  social_capi: 'brand',
  // Unified pricingCatalog.js plan & add-on IDs.
  social_bot_base: 'brand',
  order_mode_full_cod: 'brand',
  order_mode_payment_link: 'brand',
  extra_channel: 'brand',
  extra_ai_credits_3k: 'brand',
  extra_notify_credits_1k: 'brand',
  extra_courier_credits_500: 'brand',
  site_payment: 'brand',
  nocode_website: 'service',
  web_ai_agent_widget: 'service',
  ai_ad_guard: 'brand',
  digital_social_base: 'brand',
  edtech_r2_storage_10gb: 'service',
  edtech_r2_storage_50gb: 'service',
  edtech_r2_storage_100gb: 'service',
  course_chat: 'service',
  edtech_mcq_extra_exam: 'brand',
  edtech_omr_page: 'brand',
  edtech_cq_page: 'brand',
  verified_reviews: 'service',
});

// Phase 2 dependency rules (enforced server-side, never in the browser):
//   `site_capi`     -> server-side events for the client's OWN website, served through
//                      the CNAME edge cache -> requires `cname_edge_cache` (`cname_required`).
//   `social_capi`   -> Social section tracking -> NO CNAME requirement, requires active
//                      Base Plan (`social_bot_base` or `digital_social_base`, `base_plan_required`).
//   Channels are unlimited — `extra_channel` is legacy only and never required or paused.
export const BASE_PLAN_IDS = Object.freeze(['social_bot_base', 'digital_social_base']);
export const PAUSABLE_WITH_BASE_IDS = Object.freeze([]);

export const SERVICE_REQUIREMENTS = Object.freeze({
  site_capi: Object.freeze(['cname_edge_cache']),
  social_capi: Object.freeze(['social_bot_base']),
});

// The dashboard still sells these under their short catalogue ids, so a requirement is
// satisfied by either spelling: `capi` == Site CAPI, `custom-domain` == CNAME edge cache,
// and either `social_bot_base` or `digital_social_base` satisfies the Base Plan requirement.
export const SERVICE_REQUIREMENT_ALIASES = Object.freeze({
  site_capi: Object.freeze(['site_capi', 'capi']),
  cname_edge_cache: Object.freeze(['cname_edge_cache', 'custom-domain']),
  social_bot_base: Object.freeze(['social_bot_base', 'digital_social_base']),
  social_capi: Object.freeze(['social_capi']),
});

function requirementAliases(serviceId) {
  const list = SERVICE_REQUIREMENT_ALIASES[serviceId];
  return Array.isArray(list) && list.length ? list : [serviceId];
}

function idSet(ids) {
  const out = new Set();
  for (const id of Array.isArray(ids) ? ids : []) {
    const normalized = text(id, 64).toLowerCase();
    if (normalized) out.add(normalized);
  }
  return out;
}

// `requestedIds` = services on the invoice being bought/paid, `activeIds` = services the
// client already has ON and unexpired. Returns `{ ok:false, error:'cname_required' }` for
// Site CAPI without CNAME, or `{ ok:false, error:'base_plan_required' }` for Extra Channel
// / Social CAPI without an active Social Bot Base / Digital Social Base plan.
export function checkServiceRequirements(requestedIds = [], activeIds = []) {
  const requested = idSet(requestedIds);
  const active = idSet(activeIds);
  for (const [serviceId, required] of Object.entries(SERVICE_REQUIREMENTS)) {
    if (!requirementAliases(serviceId).some((id) => requested.has(id))) continue;
    const missing = required.filter((requiredId) => !requirementAliases(requiredId)
      .some((id) => requested.has(id) || active.has(id)));
    if (missing.length) {
      const error = missing.includes('social_bot_base') ? 'base_plan_required' : 'cname_required';
      return { ok: false, error, service_id: serviceId, missing };
    }
  }
  return { ok: true, error: '', service_id: '', missing: [] };
}

// Services the client currently has ON and not yet expired (paused services excluded).
export function activeServiceIds(services, now = Date.now()) {
  const source = services && typeof services === 'object' ? services : {};
  const out = [];
  for (const [serviceId, entry] of Object.entries(source)) {
    if (!entry || typeof entry !== 'object' || entry.status !== 'on') continue;
    const expires = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(expires) || expires <= now) continue;
    out.push(serviceId);
  }
  return out;
}

export function hasActiveBasePlan(services, now = Date.now()) {
  const active = new Set(activeServiceIds(services, now));
  return BASE_PLAN_IDS.some((id) => active.has(id));
}

function pauseBaseDependentServices(services, now = Date.now()) {
  const paused = [];
  if (hasActiveBasePlan(services, now)) return paused;
  const nowIso = new Date(now).toISOString();
  for (const serviceId of PAUSABLE_WITH_BASE_IDS) {
    const entry = services[serviceId];
    if (!entry || entry.status !== 'on') continue;
    const expiresMs = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(expiresMs) || expiresMs <= now) continue;
    const remainingMs = Math.max(expiresMs - now, 0);
    services[serviceId] = {
      ...entry,
      status: 'paused',
      paused_at: nowIso,
      remaining_ms: remainingMs,
      pause_reason: 'base_plan_expired',
      updated_at: nowIso,
    };
    paused.push({
      service_id: serviceId,
      status: 'paused',
      expires_at: entry.expires_at,
      paused_at: nowIso,
      remaining_ms: remainingMs,
      pause_reason: 'base_plan_expired',
      invoice_no: entry.invoice_no || '',
    });
  }
  return paused;
}

function resumeBaseDependentServices(services, now = Date.now()) {
  const resumed = [];
  if (!hasActiveBasePlan(services, now)) return resumed;
  const nowIso = new Date(now).toISOString();
  for (const serviceId of PAUSABLE_WITH_BASE_IDS) {
    const entry = services[serviceId];
    if (!entry || entry.status !== 'paused') continue;
    const remainingMs = Math.max(Number(entry.remaining_ms) || 0, 0);
    if (remainingMs <= 0) continue;
    const expiresAt = new Date(now + remainingMs).toISOString();
    services[serviceId] = {
      ...entry,
      status: 'on',
      expires_at: expiresAt,
      paused_at: '',
      remaining_ms: 0,
      pause_reason: '',
      updated_at: nowIso,
    };
    resumed.push({
      service_id: serviceId,
      status: 'on',
      expires_at: expiresAt,
      invoice_no: entry.invoice_no || '',
      resumed: true,
    });
  }
  return resumed;
}

export const PRICING_KV_KEY = 'platform:pricing';
export const TOPUP_KV_KEY = 'platform:edtech-topup';
export const USD_TO_BDT = 125;

export function roundMoney(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

export function roundPlainBdt(raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return 0;
  // Guard floating-point artifacts such as 4.00 * 125 = 500.00000000000006
  const clean = Math.round(value * 1e6) / 1e6;
  return Math.ceil(clean / 5) * 5;
}

export function usdToBdt(usd) {
  const value = Number(usd);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return roundPlainBdt(value * USD_TO_BDT);
}

export function bdtToUsd(bdt) {
  const value = Number(bdt);
  if (!Number.isFinite(value) || value <= 0) return 0;
  return Math.round((value / USD_TO_BDT) * 100) / 100;
}

// Unified two-category catalogue mirrored from `src/lib/pricingCatalog.js`.
// USD base * 125 -> plain rounded BDT (multiples of 5, never *99).
export const UNIFIED_PLATFORM_SERVICES = Object.freeze([
  { id: 'social_bot_base', name: 'Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 500, price_usd: 4.0, price_bdt: 500, currency: 'BDT', category: 'common', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'order_mode_full_cod', name: 'Full COD Order Mode', price: 0, price_usd: 0, price_bdt: 0, currency: 'BDT', category: 'ecommerce', available: true, visible: true, global_enabled: true },
  { id: 'order_mode_payment_link', name: 'Payment Link Order Mode', price: 400, price_usd: 3.2, price_bdt: 400, currency: 'BDT', category: 'common', available: true, visible: true, global_enabled: true },
  { id: 'social_capi', name: 'Social CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, price_usd: 4.8, price_bdt: 600, currency: 'BDT', category: 'common', billing_unit: 'monthly_credits', included_credits: 100000, event_quota: 100000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'extra_channel', name: 'Extra Channel (Legacy — Channels Unlimited)', price: 0, price_usd: 0, price_bdt: 0, currency: 'BDT', category: 'common', available: false, visible: false, global_enabled: false, legacy: true },
  { id: 'extra_ai_credits_3k', name: 'Extra 3K AI Reply Credits (Top-Up Pack)', price: 200, price_usd: 1.6, price_bdt: 200, currency: 'BDT', category: 'common', billing_unit: 'credit_pack', included_credits: 3000, available: true, visible: true, global_enabled: true },
  { id: 'extra_notify_credits_1k', name: 'Extra 1K Notification Credits (Top-Up Pack)', price: 150, price_usd: 1.2, price_bdt: 150, currency: 'BDT', category: 'common', billing_unit: 'credit_pack', included_credits: 1000, available: true, visible: true, global_enabled: true },
  { id: 'extra_courier_credits_500', name: 'Extra 500 Courier Credits (Top-Up Pack)', price: 200, price_usd: 1.6, price_bdt: 200, currency: 'BDT', category: 'ecommerce', billing_unit: 'credit_pack', included_credits: 500, available: true, visible: true, global_enabled: true },
  { id: 'site_payment', name: 'Site Payment', price: 500, price_usd: 4.0, price_bdt: 500, currency: 'BDT', category: 'common', available: true, visible: true, global_enabled: true },
  { id: 'nocode_website', name: 'No-Code Website', price: 500, price_usd: 4.0, price_bdt: 500, currency: 'BDT', category: 'common', available: true, visible: true, global_enabled: true },
  { id: 'web_ai_agent_widget', name: 'Web AI Agent Widget (Unlimited Channels)', price: 400, price_usd: 3.2, price_bdt: 400, currency: 'BDT', category: 'common', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'cname_edge_cache', name: 'CNAME Edge Cache', price: 300, price_usd: 2.4, price_bdt: 300, currency: 'BDT', category: 'common', available: true, visible: true, global_enabled: true },
  { id: 'site_capi', name: 'Site CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, price_usd: 4.8, price_bdt: 600, currency: 'BDT', category: 'common', billing_unit: 'monthly_credits', included_credits: 100000, event_quota: 100000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'extra_capi_events_100k', name: 'Extra CAPI Events (+100K Credits / 30 Days)', price: 300, price_usd: 2.4, price_bdt: 300, currency: 'BDT', category: 'common', billing_unit: 'credit_pack', included_credits: 100000, event_quota: 100000, available: true, visible: true, global_enabled: true },
  { id: 'ai_ad_guard', name: 'AI Ad Guard (6-hr audit + Telegram alert)', price: 300, price_usd: 2.4, price_bdt: 300, currency: 'BDT', category: 'common', available: true, visible: true, global_enabled: true },
  { id: 'digital_social_base', name: 'Digital & Course Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 800, price_usd: 6.4, price_bdt: 800, currency: 'BDT', category: 'edtech', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'edtech_r2_storage_10gb', name: 'Recorded Video Upload Storage (10 GB)', price: 2000, price_usd: 16.0, price_bdt: 2000, currency: 'BDT', category: 'edtech', available: true, visible: true, global_enabled: true },
  { id: 'edtech_r2_storage_50gb', name: 'Recorded Video Upload Storage (50 GB)', price: 10000, price_usd: 80.0, price_bdt: 10000, currency: 'BDT', category: 'edtech', available: true, visible: true, global_enabled: true },
  { id: 'edtech_r2_storage_100gb', name: 'Recorded Video Upload Storage (100 GB)', price: 20000, price_usd: 160.0, price_bdt: 20000, currency: 'BDT', category: 'edtech', available: true, visible: true, global_enabled: true },
  { id: 'course_chat', name: 'Course Group Chat (per course)', price: 250, price_usd: 2.0, price_bdt: 250, currency: 'BDT', category: 'edtech', billing_unit: 'monthly', available: true, visible: true, global_enabled: true },
  { id: 'courier', name: 'Courier Automation (500 Booking Credits / 30 Days)', price: 250, price_usd: 2.0, price_bdt: 250, currency: 'BDT', category: 'ecommerce', billing_unit: 'monthly_credits', included_credits: 500, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'notifications', name: 'Order Notifications (1,000 Credits / 30 Days · Email / WhatsApp / Telegram)', price: 250, price_usd: 2.0, price_bdt: 250, currency: 'BDT', category: 'common', billing_unit: 'monthly_credits', included_credits: 1000, unlimited_channels: true, available: true, visible: true, global_enabled: true },
  { id: 'edtech_mcq_extra_exam', name: 'EdTech Online MCQ Quota (10 free exams/mo, $1.00 / extra exam)', price: 125, price_usd: 1.0, price_bdt: 125, currency: 'BDT', category: 'edtech', billing_unit: 'per_extra_exam', free_quota: 10, available: true, visible: true, global_enabled: true },
  { id: 'edtech_omr_page', name: 'EdTech Offline OMR Evaluation (per submitted page)', price: 5, price_usd: 0.02, price_bdt: 5, exact_bdt: 2.5, currency: 'BDT', category: 'edtech', billing_unit: 'per_page', available: true, visible: true, global_enabled: true },
  { id: 'edtech_cq_page', name: 'EdTech Offline CQ / Written Evaluation (per submitted page)', price: 10, price_usd: 0.05, price_bdt: 10, exact_bdt: 6.25, currency: 'BDT', category: 'edtech', billing_unit: 'per_page', available: true, visible: true, global_enabled: true },
  { id: 'verified_reviews', name: 'Verified Reviews', price: 250, price_usd: 2.0, price_bdt: 250, currency: 'BDT', category: 'common', billing_unit: 'monthly', available: true, visible: true, global_enabled: true },
]);

// Legacy service keys retained strictly for backward-compatibility with existing
// active subscriptions and legacy `platform:pricing` KV entries.
// Prices are explicitly denominated in USD so they NEVER display or charge as ৳5 / ৳2.
export const LEGACY_PLATFORM_SERVICES = Object.freeze([
  { id: 'no-code-website', name: 'No-Code Website Builder', price: 5, price_usd: 5, price_bdt: 625, currency: 'USD', available: true, visible: true },
  { id: 'custom-domain', name: 'Custom Domain (2x Speed)', price: 0, price_usd: 0, price_bdt: 0, currency: 'USD', available: true, visible: true },
  { id: 'capi', name: 'Server-Side Tracking (CAPI)', price: 2, price_usd: 2, price_bdt: 250, currency: 'USD', available: true, visible: true },
  { id: 'personal-mfs', name: 'Personal MFS Automation (APK)', price: 2, price_usd: 2, price_bdt: 250, currency: 'USD', available: true, visible: true },
  { id: 'local-gateway', name: 'Local Payment Gateway', price: 2, price_usd: 2, price_bdt: 250, currency: 'USD', available: true, visible: true },
  { id: 'international-gateway', name: 'International Gateway', price: 3, price_usd: 3, price_bdt: 375, currency: 'USD', available: true, visible: true },
  { id: 'inventory', name: 'Inventory Automation (Stock Hook)', price: 2, price_usd: 2, price_bdt: 250, currency: 'USD', available: true, visible: true },
  { id: 'business-email', name: 'Business Email (Custom Domain)', price: 1, price_usd: 1, price_bdt: 125, currency: 'USD', available: true, visible: true },
]);

// Fallback catalogue used only when `platform:pricing` is missing. Includes every
// unified `pricingCatalog.js` ID plus legacy keys so checkout validation stays in sync.
export const DEFAULT_PLATFORM_PRICING = Object.freeze({
  currency: 'BDT',
  services: [...UNIFIED_PLATFORM_SERVICES, ...LEGACY_PLATFORM_SERVICES],
});

export const DEFAULT_LIVE_CLASS_RATE = Object.freeze({
  usd_per_participant_min: 0.0022,
  bdt_per_participant_min: 0.275,
  max_viewers: 5000,
  max_speakers: 20,
});

export function normalizeLiveClassRate(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const bdtCandidate = Number(
    src?.live_class_rate?.bdt_per_participant_min
    ?? src?.edtech_media?.rates_bdt_per_min?.live_av
    ?? DEFAULT_LIVE_CLASS_RATE.bdt_per_participant_min,
  );
  const bdtRate = Number.isFinite(bdtCandidate) && bdtCandidate > 0
    ? Math.round(bdtCandidate * 10000) / 10000
    : DEFAULT_LIVE_CLASS_RATE.bdt_per_participant_min;
  const usdCandidate = Number(src?.live_class_rate?.usd_per_participant_min);
  const usdRate = Number.isFinite(usdCandidate) && usdCandidate > 0
    ? Math.round(usdCandidate * 10000) / 10000
    : Math.round((bdtRate / USD_TO_BDT) * 10000) / 10000;
  return {
    usd_per_participant_min: usdRate,
    bdt_per_participant_min: bdtRate,
    max_viewers: DEFAULT_LIVE_CLASS_RATE.max_viewers,
    max_speakers: DEFAULT_LIVE_CLASS_RATE.max_speakers,
  };
}

export const LIVE_TOPUP_MIN_MINUTES = 100;
export const LIVE_TOPUP_MAX_MINUTES = 1000000;
export const DEFAULT_LIVE_TOPUP_PACK_MINUTES = Object.freeze([600, 2000, 6000]);

export function computeLiveTopupPrice(minutes, liveRate = DEFAULT_LIVE_CLASS_RATE) {
  const safeMins = Math.min(Math.max(Math.trunc(Number(minutes) || 0), 0), LIVE_TOPUP_MAX_MINUTES);
  const usdRate = Number.isFinite(Number(liveRate?.usd_per_participant_min)) && Number(liveRate?.usd_per_participant_min) > 0
    ? Number(liveRate.usd_per_participant_min)
    : DEFAULT_LIVE_CLASS_RATE.usd_per_participant_min;
  const bdtRate = Number.isFinite(Number(liveRate?.bdt_per_participant_min)) && Number(liveRate?.bdt_per_participant_min) > 0
    ? Number(liveRate.bdt_per_participant_min)
    : DEFAULT_LIVE_CLASS_RATE.bdt_per_participant_min;
  return {
    minutes: safeMins,
    price_usd: roundMoney(safeMins * usdRate),
    price_bdt: roundMoney(safeMins * bdtRate),
  };
}

export function buildDefaultLiveTopupPackages(liveRate = DEFAULT_LIVE_CLASS_RATE) {
  return DEFAULT_LIVE_TOPUP_PACK_MINUTES.map((mins) => {
    const priced = computeLiveTopupPrice(mins, liveRate);
    return {
      id: `live-${mins}`,
      name: `Live class ${mins.toLocaleString('en-US')} min`,
      minutes: mins,
      price: priced.price_usd,
      price_bdt: priced.price_bdt,
    };
  });
}

export const DEFAULT_TOPUP_PACKAGES = Object.freeze({
  video: [
    { id: 'video-300', name: 'Video 300 minutes', minutes: 300, price: 5 },
    { id: 'video-1000', name: 'Video 1000 minutes', minutes: 1000, price: 12 },
  ],
  live: buildDefaultLiveTopupPackages(DEFAULT_LIVE_CLASS_RATE),
});

const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;
const STATUSES = new Set(['pending', 'paid', 'cancelled', 'expired', 'revoked']);

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function stamp(value, fallback = '') {
  const parsed = Date.parse(String(value || ''));
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
}

function normalizeServiceEntry(entry, index = 0, catalogueCurrency = 'BDT') {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id || entry.service_id || entry.key, 64).toLowerCase();
  if (!SERVICE_ID_RE.test(id)) return null;
  // `visible:false` is the Super Admin Frontend Show OFF switch: a hidden
  // service never appears in the client catalogue and cannot be bought.
  const visible = entry.visible === false ? false : true;
  const targetCurrency = text(catalogueCurrency, 8).toUpperCase() || 'BDT';
  const entryCurrency = text(entry.currency, 8).toUpperCase() || targetCurrency;
  const rawAmount = entry.price ?? entry.amount ?? (targetCurrency === 'BDT' ? entry.price_bdt : undefined) ?? 0;

  let priceUsd = 0;
  let priceBdt = 0;
  let price = 0;

  if (entryCurrency === 'USD') {
    priceUsd = roundMoney(entry.price_usd ?? rawAmount);
    priceBdt = usdToBdt(priceUsd);
    price = targetCurrency === 'BDT' ? priceBdt : priceUsd;
  } else {
    // BDT (or other local) entries always normalize to plain rounded BDT (multiples of 5).
    priceBdt = roundPlainBdt(rawAmount);
    priceUsd = entry.price_usd !== undefined && Number.isFinite(Number(entry.price_usd)) && Number(entry.price_usd) >= 0
      ? roundMoney(entry.price_usd)
      : bdtToUsd(priceBdt);
    price = targetCurrency === 'USD' ? priceUsd : priceBdt;
  }

  // Logical global ON/OFF toggle (strictly separate from `visible` and per-brand grants).
  const globalEnabled = entry.global_enabled === false ? false : true;
  return {
    id,
    name: text(entry.name || entry.title, 120) || id,
    price,
    currency: targetCurrency,
    base_currency: entryCurrency,
    price_usd: priceUsd,
    price_bdt: priceBdt,
    ...(entry.exact_bdt !== undefined && Number.isFinite(Number(entry.exact_bdt)) ? { exact_bdt: roundMoney(entry.exact_bdt) } : {}),
    category: text(entry.category, 32).toLowerCase() || (id.startsWith('edtech_') || id === 'digital_social_base' ? 'edtech' : 'ecommerce'),
    billing_unit: text(entry.billing_unit, 32).toLowerCase() || 'monthly',
    ...(entry.included_credits !== undefined && Number.isFinite(Number(entry.included_credits)) ? { included_credits: Math.max(Math.trunc(Number(entry.included_credits)), 0) } : {}),
    ...(entry.event_quota !== undefined && Number.isFinite(Number(entry.event_quota)) ? { event_quota: Math.max(Math.trunc(Number(entry.event_quota)), 0) } : {}),
    ...(entry.unlimited_channels === true ? { unlimited_channels: true } : {}),
    ...(entry.legacy === true ? { legacy: true } : {}),
    ...(entry.free_quota !== undefined && Number.isFinite(Number(entry.free_quota)) ? { free_quota: Math.max(Math.trunc(Number(entry.free_quota)), 0) } : {}),
    global_enabled: globalEnabled,
    available: !globalEnabled || entry.available === false || !visible ? false : true,
    visible,
    days: Math.min(Math.max(Math.trunc(Number(entry.days) || SERVICE_PERIOD_DAYS), 1), 365),
    serial: Number.isFinite(Number(entry.serial)) ? Number(entry.serial) : index + 1,
  };
}

function extractServiceList(raw) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== 'object') return [];
  if (Array.isArray(raw.services)) return raw.services;
  if (raw.nocode) {
    if (Array.isArray(raw.nocode)) return raw.nocode;
    if (Array.isArray(raw.nocode.tier3)) return raw.nocode.tier3;
    if (Array.isArray(raw.nocode.tier1)) return raw.nocode.tier1;
  }
  const out = [];
  for (const [key, value] of Object.entries(raw)) {
    if (['currency', 'topup', 'edtech_topup', 'services', 'nocode', 'custom'].includes(key)) continue;
    if (!SERVICE_ID_RE.test(key)) continue;
    if (typeof value === 'number') out.push({ id: key, price: value });
    else if (value && typeof value === 'object') out.push({ id: key, ...value });
  }
  return out;
}

export function normalizePricing(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const currency = text(source.currency, 8).toUpperCase() || DEFAULT_PLATFORM_PRICING.currency;
  const services = extractServiceList(source)
    .map((entry, index) => normalizeServiceEntry(entry, index, currency))
    .filter(Boolean);
  const resolvedServices = services.length
    ? services
    : DEFAULT_PLATFORM_PRICING.services.map((entry, index) => normalizeServiceEntry(entry, index, currency));
  return {
    currency,
    usd_to_bdt: USD_TO_BDT,
    live_class_rate: normalizeLiveClassRate(source),
    services: resolvedServices,
    updated_at: text(source.updated_at, 40),
  };
}


function normalizePackage(entry, kind) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id || entry.package_id, 64).toLowerCase();
  const minutes = Math.trunc(Number(entry.minutes));
  if (!id || !Number.isFinite(minutes) || minutes <= 0) return null;
  return {
    id,
    kind,
    name: text(entry.name || entry.title, 120) || id,
    minutes: Math.min(minutes, 1000000),
    price: roundMoney(entry.price ?? 0),
  };
}

export function normalizeTopupPackages(raw, liveRate = null) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const video = (Array.isArray(source.video) ? source.video : [])
    .map((entry) => normalizePackage(entry, 'video')).filter(Boolean);
  const rawLive = (Array.isArray(source.live) ? source.live : [])
    .map((entry) => normalizePackage(entry, 'live')).filter(Boolean);
  const defaultLive = buildDefaultLiveTopupPackages(liveRate || DEFAULT_LIVE_CLASS_RATE)
    .map((entry) => ({ ...normalizePackage(entry, 'live'), price_bdt: entry.price_bdt }));
  const live = rawLive.length
    ? rawLive.map((entry) => {
      if (!liveRate) return entry;
      const priced = computeLiveTopupPrice(entry.minutes, liveRate);
      return { ...entry, price: priced.price_usd, price_bdt: priced.price_bdt };
    })
    : defaultLive;
  return {
    video: video.length ? video : DEFAULT_TOPUP_PACKAGES.video.map((entry) => normalizePackage(entry, 'video')),
    live,
  };
}

export function findTopupPackage(packages, kind, packageId) {
  const list = packages && Array.isArray(packages[kind]) ? packages[kind] : [];
  return list.find((entry) => entry.id === text(packageId, 64).toLowerCase()) || null;
}

// Server-side price calculation for a subscription invoice.
export function computeInvoiceTotals({ serviceIds = [], pricing } = {}) {
  const catalogue = normalizePricing(pricing);
  const wanted = Array.isArray(serviceIds)
    ? [...new Set(serviceIds.map((id) => text(id, 64).toLowerCase()))]
    : [];
  if (!wanted.length) {
    return { ok: false, error: 'no_services_selected', items: [], total: 0, currency: catalogue.currency };
  }
  const items = [];
  for (const id of wanted) {
    let service = catalogue.services.find((entry) => entry.id === id);
    if (!service && (id === 'edtech_r2_storage_10gb' || id === 'edtech_r2_storage_50gb' || id === 'edtech_r2_storage_100gb')) {
      // Fallback to canonical standalone Video Storage definition when legacy KV omits it.
      const canonical = UNIFIED_PLATFORM_SERVICES.find((entry) => entry.id === id);
      if (canonical) service = normalizeServiceEntry(canonical, catalogue.services.length, catalogue.currency);
    }
    if (!service) return { ok: false, error: 'unknown_service', items: [], total: 0, currency: catalogue.currency };
    if (service.global_enabled === false) {
      return { ok: false, error: 'service_disabled', service_id: service.id, items: [], total: 0, currency: catalogue.currency };
    }
    if (!service.available || service.visible === false) {
      return { ok: false, error: 'service_unavailable', service_id: service.id, items: [], total: 0, currency: catalogue.currency };
    }
    items.push({
      service_id: service.id,
      name: service.name,
      price: service.price,
      currency: service.currency,
      price_usd: service.price_usd,
      price_bdt: service.price_bdt,
      days: service.days,
    });
  }
  const sum = items.reduce((acc, item) => acc + item.price, 0);
  const total = catalogue.currency === 'BDT' ? roundPlainBdt(sum) : roundMoney(sum);
  return {
    ok: true,
    error: '',
    items,
    total,
    total_usd: roundMoney(items.reduce((acc, item) => acc + (Number(item.price_usd) || 0), 0)),
    total_bdt: roundPlainBdt(items.reduce((acc, item) => acc + (Number(item.price_bdt) || 0), 0)),
    currency: catalogue.currency,
    days: SERVICE_PERIOD_DAYS,
  };
}

export function createBillingState() {
  return { client_id: '', invoices: {}, services: {}, reminders: {} };
}

export function sanitizeBillingState(raw) {
  const base = createBillingState();
  if (!raw || typeof raw !== 'object') return base;
  const invoices = {};
  if (raw.invoices && typeof raw.invoices === 'object') {
    for (const [invoiceNo, invoice] of Object.entries(raw.invoices)) {
      if (!invoice || typeof invoice !== 'object') continue;
      const status = STATUSES.has(String(invoice.status || '').toLowerCase())
        ? String(invoice.status).toLowerCase()
        : 'pending';
      const normalizedCurrency = text(invoice.currency, 8).toUpperCase() || 'USD';
      const dual = resolveInvoiceAmounts({ ...invoice, currency: normalizedCurrency });
      invoices[invoiceNo] = {
        ...invoice,
        invoice_no: invoiceNo,
        status,
        currency: normalizedCurrency,
        amount: roundMoney(invoice.amount),
        amount_bdt: dual.amount_bdt,
        amount_usd: dual.amount_usd,
        items: Array.isArray(invoice.items) ? invoice.items : [],
      };
    }
  }
  const services = {};
  if (raw.services && typeof raw.services === 'object') {
    for (const [serviceId, entry] of Object.entries(raw.services)) {
      if (!entry || typeof entry !== 'object' || !SERVICE_ID_RE.test(serviceId)) continue;
      const rawStatus = String(entry.status || '').toLowerCase();
      const status = rawStatus === 'on' ? 'on' : (rawStatus === 'paused' ? 'paused' : 'off');
      const remainingMs = status === 'paused' ? Math.max(Math.trunc(Number(entry.remaining_ms) || 0), 0) : 0;
      services[serviceId] = {
        status,
        expires_at: stamp(entry.expires_at, ''),
        invoice_no: text(entry.invoice_no, 128),
        updated_at: stamp(entry.updated_at, ''),
        ...(status === 'paused' ? {
          paused_at: stamp(entry.paused_at, ''),
          remaining_ms: remainingMs,
          pause_reason: text(entry.pause_reason, 64) || 'base_plan_expired',
        } : {}),
      };
    }
  }
  const reminders = {};
  if (raw.reminders && typeof raw.reminders === 'object') {
    for (const [serviceId, entry] of Object.entries(raw.reminders)) {
      if (!SERVICE_ID_RE.test(serviceId) || !entry || typeof entry !== 'object') continue;
      reminders[serviceId] = {
        d7: entry.d7 === true,
        d3: entry.d3 === true,
        d1: entry.d1 === true,
      };
    }
  }
  return { client_id: text(raw.client_id, 120), invoices, services, reminders };
}

export function resolveInvoiceAmounts(invoice = {}) {
  const cur = text(invoice?.currency, 8).toUpperCase() || 'USD';
  const baseAmt = roundMoney(invoice?.amount ?? 0);
  const rawMeta = invoice?.meta && typeof invoice.meta === 'object' ? invoice.meta : {};
  const hasBdt = Number.isFinite(Number(invoice?.amount_bdt)) && Number(invoice?.amount_bdt) >= 0;
  const hasUsd = Number.isFinite(Number(invoice?.amount_usd)) && Number(invoice?.amount_usd) >= 0;
  const hasMetaBdt = Number.isFinite(Number(rawMeta?.price_bdt)) && Number(rawMeta?.price_bdt) >= 0;
  const hasMetaUsd = Number.isFinite(Number(rawMeta?.amount_usd)) && Number(rawMeta?.amount_usd) >= 0;

  let amountBdt = hasBdt
    ? roundMoney(invoice.amount_bdt)
    : (cur === 'BDT' ? baseAmt : (hasMetaBdt ? roundMoney(rawMeta.price_bdt) : roundMoney(baseAmt * USD_TO_BDT)));
  let amountUsd = hasUsd
    ? roundMoney(invoice.amount_usd)
    : (cur === 'USD' ? baseAmt : (hasMetaUsd ? roundMoney(rawMeta.amount_usd) : roundMoney(baseAmt / USD_TO_BDT)));

  if (baseAmt === 0) {
    amountBdt = 0;
    amountUsd = 0;
  }
  return { amount_bdt: amountBdt, amount_usd: amountUsd };
}

// Pending invoice created by the dashboard / EdTech top-up page. The amount is
// always the server-computed total; `items` carries the exact services purchased.
export function buildPendingInvoice({
  clientId,
  kind = 'services',
  items = [],
  amount = 0,
  amountBdt = undefined,
  amountUsd = undefined,
  currency = 'USD',
  meta = {},
  now = Date.now(),
} = {}) {
  const invoiceNo = createInvoiceNo(now);
  const normalizedKind = kind === 'edtech_topup' || kind === 'exam_wallet_topup' ? kind : 'services';
  const normalizedCurrency = text(currency, 8).toUpperCase() || 'USD';
  const safeAmount = roundMoney(amount);
  const safeMeta = meta && typeof meta === 'object' ? meta : {};
  const dual = resolveInvoiceAmounts({
    currency: normalizedCurrency,
    amount: safeAmount,
    amount_bdt: amountBdt,
    amount_usd: amountUsd,
    meta: safeMeta,
  });
  return {
    invoice_no: invoiceNo,
    client_id: text(clientId, 120),
    kind: normalizedKind,
    status: 'pending',
    currency: normalizedCurrency,
    amount: safeAmount,
    amount_bdt: dual.amount_bdt,
    amount_usd: dual.amount_usd,
    items: Array.isArray(items) ? items : [],
    meta: safeMeta,
    created_at: new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
    expires_at: new Date(now + PENDING_INVOICE_TTL_MS).toISOString(),
    cancel_deadline: new Date(now + PENDING_INVOICE_TTL_MS).toISOString(),
    paid_at: '',
    cancelled_at: '',
  };
}

export function createInvoiceNo(now = Date.now()) {
  const date = new Date(now);
  const day = `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, '0')}${String(date.getUTCDate()).padStart(2, '0')}`;
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  let code = '';
  for (const byte of bytes) code += byte.toString(16).padStart(2, '0');
  return `BIL-${day}-${code.toUpperCase()}`;
}

// ---------- invoice state transitions ----------

function trimInvoices(invoices, now = Date.now()) {
  const cutoff = now - INVOICE_RETENTION_MS;
  const entries = Object.entries(invoices)
    .filter(([, invoice]) => {
      // Paid / cancelled / expired invoices are kept for 30 days.
      if (invoice.status === 'pending') return true;
      const at = Date.parse(invoice.paid_at || invoice.cancelled_at || invoice.updated_at || invoice.created_at || '');
      return !Number.isFinite(at) || at >= cutoff;
    })
    .sort((a, b) => Date.parse(b[1].created_at || 0) - Date.parse(a[1].created_at || 0))
    .slice(0, MAX_INVOICES);
  return Object.fromEntries(entries);
}

export function upsertBillingInvoice(state, invoice, now = Date.now()) {
  const current = sanitizeBillingState(state);
  if (!invoice || !text(invoice.invoice_no, 128)) {
    return { ok: false, error: 'invalid_invoice', state: current, invoice: null };
  }
  const existing = current.invoices[invoice.invoice_no] || null;
  const merged = {
    ...(existing || {}),
    ...invoice,
    // A paid invoice can never be downgraded by a late stale write.
    status: existing?.status === 'paid' ? 'paid' : invoice.status,
    created_at: existing?.created_at || invoice.created_at || new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    error: '',
    state: { ...current, invoices: trimInvoices({ ...current.invoices, [merged.invoice_no]: merged }, now) },
    invoice: merged,
  };
}

// Paid -> every purchased service gets its own 30-day `expires_at` (or admin coupon
// duration / lifetime free grant). Existing active services are extended, never shortened.
export function enablePurchasedServices(state, invoice, now = Date.now()) {
  const current = sanitizeBillingState(state);
  const services = { ...current.services };
  const enabled = [];
  const isLifetimeGrant = invoice?.meta?.free_grant?.active === true
    || invoice?.meta?.coupon?.duration_type === 'lifetime';
  const couponMonths = invoice?.meta?.coupon?.duration_type === 'n_months'
    ? Math.max(Math.trunc(Number(invoice.meta.coupon.duration_months)) || 1, 1)
    : 0;
  for (const item of Array.isArray(invoice?.items) ? invoice.items : []) {
    const serviceId = text(item.service_id || item.id, 64).toLowerCase();
    if (!SERVICE_ID_RE.test(serviceId)) continue;
    const baseDays = Math.min(Math.max(Math.trunc(Number(item.days) || SERVICE_PERIOD_DAYS), 1), 365);
    const days = isLifetimeGrant
      ? 36500
      : (couponMonths > 0 ? Math.min(couponMonths * 30, 3650) : baseDays);
    const existingExpiry = Date.parse(services[serviceId]?.expires_at || '');
    const base = services[serviceId]?.status === 'on' && Number.isFinite(existingExpiry) && existingExpiry > now
      ? existingExpiry
      : now;
    const expiresAt = new Date(base + days * 24 * 60 * 60 * 1000).toISOString();
    const enabledEntry = {
      status: 'on',
      expires_at: expiresAt,
      invoice_no: text(invoice.invoice_no, 128),
      updated_at: new Date(now).toISOString(),
    };
    services[serviceId] = enabledEntry;
    enabled.push({ service_id: serviceId, expires_at: expiresAt });
  }
  // Automatically resume paused Extra Channels when a Base Plan is renewed/enabled.
  const resumed = resumeBaseDependentServices(services, now);
  for (const entry of resumed) {
    enabled.push({ service_id: entry.service_id, expires_at: entry.expires_at, resumed: true, invoice_no: entry.invoice_no });
  }
  return { state: { ...current, services }, enabled };
}

export function markBillingInvoicePaid(state, invoiceNo, { now = Date.now(), patch = {} } = {}) {
  const current = sanitizeBillingState(state);
  const key = text(invoiceNo, 128);
  const existing = key ? current.invoices[key] : null;
  if (!existing) return { ok: false, error: 'invoice_not_found', state: current, invoice: null, enabled: [] };
  if (existing.status === 'paid') {
    return { ok: true, error: '', state: current, invoice: existing, enabled: [], already: true };
  }
  const paid = {
    ...existing,
    ...patch,
    status: 'paid',
    paid_at: patch.paid_at || new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  const next = { ...current, invoices: { ...current.invoices, [key]: paid } };
  const isTopup = paid.kind === 'edtech_topup' || paid.kind === 'exam_wallet_topup';
  const enabled = isTopup ? { state: next, enabled: [] } : enablePurchasedServices(next, paid, now);
  return {
    ok: true,
    error: '',
    state: enabled.state,
    invoice: paid,
    enabled: enabled.enabled || [],
    already: false,
  };
}

export function cancelBillingInvoice(state, invoiceNo, { now = Date.now(), status = 'cancelled' } = {}) {
  const current = sanitizeBillingState(state);
  const key = text(invoiceNo, 128);
  const existing = key ? current.invoices[key] : null;
  if (!existing) return { ok: false, error: 'invoice_not_found', state: current, invoice: null };
  if (existing.status === 'paid') return { ok: false, error: 'already_paid', state: current, invoice: existing };
  if (existing.status !== 'pending') return { ok: true, error: '', state: current, invoice: existing, already: true };
  const closed = {
    ...existing,
    status: status === 'expired' ? 'expired' : 'cancelled',
    cancelled_at: status === 'expired' ? '' : new Date(now).toISOString(),
    updated_at: new Date(now).toISOString(),
  };
  return {
    ok: true,
    error: '',
    state: { ...current, invoices: { ...current.invoices, [key]: closed } },
    invoice: closed,
    already: false,
  };
}

// Safely revoke ONE erroneous/test invoice for an exact brand_code and remove ONLY
// the service entitlements granted by that invoice (never touches other invoices,
// brands, posts, pages, courses, or domains).
export function revokeBillingInvoice(state, invoiceNo, { brandCode = '', now = Date.now() } = {}) {
  const current = sanitizeBillingState(state);
  const key = text(invoiceNo, 128);
  const requestedBrand = text(brandCode, 80);
  if (!key) return { ok: false, error: 'invalid_invoice_id', state: current, invoice: null, revoked_services: [] };
  if (!requestedBrand) return { ok: false, error: 'invalid_brand_code', state: current, invoice: null, revoked_services: [] };
  const existing = current.invoices[key] || null;
  if (!existing) return { ok: false, error: 'invoice_not_found', state: current, invoice: null, revoked_services: [] };

  const invoiceBrand = text(existing?.meta?.brand_unique_code || existing?.brand_unique_code || '', 80);
  if (invoiceBrand && invoiceBrand.toLowerCase() !== requestedBrand.toLowerCase()) {
    return { ok: false, error: 'brand_mismatch', state: current, invoice: existing, revoked_services: [] };
  }

  const nowIso = new Date(now).toISOString();
  const already = existing.status === 'revoked';
  const revoked = {
    ...existing,
    status: 'revoked',
    paid_at: '',
    revoked_at: already && existing.revoked_at ? existing.revoked_at : nowIso,
    updated_at: nowIso,
  };

  const services = { ...current.services };
  const reminders = { ...current.reminders };
  const itemIds = new Set(
    (Array.isArray(existing.items) ? existing.items : [])
      .map((item) => text(item?.service_id || item?.id || '', 64).toLowerCase())
      .filter((id) => Boolean(id) && SERVICE_ID_RE.test(id)),
  );
  const revokedServices = new Set();

  for (const [serviceId, entry] of Object.entries(services)) {
    const entryInv = text(entry?.invoice_no || '', 128);
    if (entryInv === key || (itemIds.has(serviceId) && !entryInv)) {
      delete services[serviceId];
      delete reminders[serviceId];
      revokedServices.add(serviceId);
    }
  }
  for (const serviceId of itemIds) {
    if (!services[serviceId]) revokedServices.add(serviceId);
  }

  return {
    ok: true,
    error: '',
    already,
    state: { ...current, invoices: { ...current.invoices, [key]: revoked }, services, reminders },
    invoice: revoked,
    revoked_services: [...revokedServices],
  };
}

export function expirePendingInvoices(state, now = Date.now()) {
  const current = sanitizeBillingState(state);
  const expired = [];
  const invoices = { ...current.invoices };
  for (const [invoiceNo, invoice] of Object.entries(invoices)) {
    if (invoice.status !== 'pending') continue;
    const due = Date.parse(invoice.expires_at || '');
    if (!Number.isFinite(due) || due > now) continue;
    invoices[invoiceNo] = { ...invoice, status: 'expired', updated_at: new Date(now).toISOString() };
    expired.push(invoiceNo);
  }
  return { state: { ...current, invoices: trimInvoices(invoices, now) }, expired };
}

// Only the service whose own 30 days elapsed is switched off.
// If a Social Bot Base plan expires (leaving no active base), active Extra Channels
// are paused with their remaining days preserved until the Base plan is renewed.
export function expireDueServices(state, now = Date.now()) {
  const current = sanitizeBillingState(state);
  const services = { ...current.services };
  const expired = [];
  for (const [serviceId, entry] of Object.entries(services)) {
    if (entry.status !== 'on') continue;
    const due = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(due) || due > now) continue;
    services[serviceId] = { ...entry, status: 'off', updated_at: new Date(now).toISOString() };
    expired.push({ service_id: serviceId, expires_at: entry.expires_at, invoice_no: entry.invoice_no });
  }
  const paused = pauseBaseDependentServices(services, now);
  return { state: { ...current, services }, expired, paused };
}

// 7 / 3 / 1 day reminders. Each stage fires once per service subscription. The
// dashboard warning banner (`publicServiceList.warning`) is the always-on fallback.
export function dueServiceReminders(state, now = Date.now()) {
  const current = sanitizeBillingState(state);
  const reminders = { ...current.reminders };
  const due = [];
  for (const [serviceId, entry] of Object.entries(current.services)) {
    if (entry.status !== 'on') continue;
    const expires = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(expires) || expires <= now) continue;
    const daysLeft = Math.ceil((expires - now) / (24 * 60 * 60 * 1000));
    const sent = reminders[serviceId] || {};
    for (const stage of REMINDER_STAGES) {
      if (daysLeft > stage) continue;
      const key = REMINDER_STAGE_KEYS[stage];
      if (sent[key]) continue;
      due.push({
        service_id: serviceId,
        stage,
        days_left: daysLeft,
        expires_at: entry.expires_at,
        invoice_no: entry.invoice_no,
      });
      reminders[serviceId] = { ...sent, [key]: true };
      break; // only the most urgent stage at a time
    }
  }
  return { state: { ...current, reminders }, due };
}

export function nextBillingAlarmAt(state) {
  const current = sanitizeBillingState(state);
  let earliest = 0;
  const consider = (value) => {
    if (Number.isFinite(value) && value > 0 && (!earliest || value < earliest)) earliest = value;
  };
  for (const invoice of Object.values(current.invoices)) {
    if (invoice.status !== 'pending') continue;
    consider(Date.parse(invoice.expires_at || ''));
  }
  for (const [serviceId, entry] of Object.entries(current.services)) {
    if (entry.status !== 'on') continue;
    const expires = Date.parse(entry.expires_at || '');
    if (!Number.isFinite(expires)) continue;
    consider(expires);
    const sent = current.reminders[serviceId] || {};
    for (const stage of REMINDER_STAGES) {
      const key = REMINDER_STAGE_KEYS[stage];
      if (sent[key]) continue;
      const at = expires - stage * 24 * 60 * 60 * 1000;
      if (at > Date.now()) consider(at);
      break;
    }
  }
  return earliest;
}

export function listBillingInvoices(state, { status = '', limit = 100 } = {}) {
  const current = sanitizeBillingState(state);
  const wanted = text(status, 16).toLowerCase();
  const max = Number.isFinite(Number(limit)) ? Math.min(Math.max(Number(limit), 1), MAX_INVOICES) : 100;
  return Object.values(current.invoices)
    .filter((invoice) => !wanted || invoice.status === wanted)
    .sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0))
    .slice(0, max);
}

export const LIFETIME_THRESHOLD_MS = 50 * 365 * 24 * 60 * 60 * 1000;
export const EXPIRING_SOON_DAYS = 7;

// Standardized expiry state helper:
// 'active' | 'expiring_soon' (<= 7d) | 'paused' | 'expired' | 'lifetime' | 'disabled'
export function serviceExpiryState(entry, { globalEnabled = true, now = Date.now() } = {}) {
  if (globalEnabled === false) {
    return { state: 'disabled', active: false, paused: false, lifetime: false, days_left: 0, remaining_ms: 0, expires_at: '', warning: true };
  }
  if (!entry || typeof entry !== 'object') {
    return { state: 'expired', active: false, paused: false, lifetime: false, days_left: 0, remaining_ms: 0, expires_at: '', warning: false };
  }
  if (entry.status === 'paused') {
    const remainingMs = Math.max(Math.trunc(Number(entry.remaining_ms) || 0), 0);
    const daysLeft = remainingMs > 0 ? Math.ceil(remainingMs / (24 * 60 * 60 * 1000)) : 0;
    return {
      state: 'paused',
      active: false,
      paused: true,
      lifetime: false,
      days_left: daysLeft,
      remaining_ms: remainingMs,
      paused_at: String(entry.paused_at || '').trim(),
      pause_reason: String(entry.pause_reason || 'base_plan_expired').trim(),
      expires_at: String(entry.expires_at || '').trim(),
      warning: true,
    };
  }
  const expiresAt = String(entry.expires_at || '').trim();
  const expiresMs = Date.parse(expiresAt);
  const isOn = entry.status === 'on';
  const isLifetimeFlag = entry.lifetime === true || String(entry.duration_type || '').toLowerCase() === 'lifetime';
  if (isOn && (isLifetimeFlag || (Number.isFinite(expiresMs) && expiresMs - now >= LIFETIME_THRESHOLD_MS))) {
    return { state: 'lifetime', active: true, paused: false, lifetime: true, days_left: null, remaining_ms: 0, expires_at: expiresAt, warning: false };
  }
  if (isOn && Number.isFinite(expiresMs) && expiresMs > now) {
    const daysLeft = Math.ceil((expiresMs - now) / (24 * 60 * 60 * 1000));
    const expiringSoon = daysLeft <= EXPIRING_SOON_DAYS;
    return {
      state: expiringSoon ? 'expiring_soon' : 'active',
      active: true,
      paused: false,
      lifetime: false,
      days_left: daysLeft,
      remaining_ms: Math.max(expiresMs - now, 0),
      expires_at: expiresAt,
      warning: expiringSoon,
    };
  }
  return { state: 'expired', active: false, paused: false, lifetime: false, days_left: 0, remaining_ms: 0, expires_at: expiresAt, warning: true };
}

export function summarizeServiceStates(services = []) {
  const summary = { active: 0, expiring_soon: 0, paused: 0, expired: 0, lifetime: 0, disabled: 0, total: 0 };
  for (const svc of Array.isArray(services) ? services : []) {
    summary.total += 1;
    const st = String(svc?.state || '').toLowerCase();
    if (st === 'active' || st === 'expiring_soon' || st === 'paused' || st === 'expired' || st === 'lifetime' || st === 'disabled') {
      summary[st] += 1;
    } else if (svc?.status === 'on') {
      summary.active += 1;
    } else {
      summary.expired += 1;
    }
  }
  return summary;
}

// Manual SuperAdmin Renew / Extend / Expire / Lifetime override for one service.
// Extending an active service adds days onto its future `expires_at` (never shortens).
export function applyManualServiceAction(state, { serviceId = '', action = 'extend', days = SERVICE_PERIOD_DAYS, now = Date.now() } = {}) {
  const current = sanitizeBillingState(state);
  const id = text(serviceId, 64).toLowerCase();
  if (!SERVICE_ID_RE.test(id)) return { ok: false, error: 'invalid_service_id', state: current, entry: null };
  const services = { ...current.services };
  const existing = services[id] || null;
  const act = String(action || 'extend').trim().toLowerCase();
  const safeDays = Math.min(Math.max(Math.trunc(Number(days) || SERVICE_PERIOD_DAYS), 1), 3650);
  const nowIso = new Date(now).toISOString();

  if (act === 'expire' || act === 'off') {
    const entry = {
      status: 'off',
      expires_at: nowIso,
      invoice_no: existing?.invoice_no || 'admin_override',
      updated_at: nowIso,
    };
    services[id] = entry;
    const extraUpdates = pauseBaseDependentServices(services, now);
    return { ok: true, error: '', state: { ...current, services }, entry: { service_id: id, ...entry }, extra_updates: extraUpdates };
  }

  if (act === 'lifetime') {
    const expiresAt = new Date(now + 36500 * 24 * 60 * 60 * 1000).toISOString();
    const entry = {
      status: 'on',
      expires_at: expiresAt,
      invoice_no: existing?.invoice_no || 'admin_lifetime',
      updated_at: nowIso,
    };
    services[id] = entry;
    const extraUpdates = resumeBaseDependentServices(services, now);
    return { ok: true, error: '', state: { ...current, services }, entry: { service_id: id, ...entry, lifetime: true }, extra_updates: extraUpdates };
  }

  // renew / extend: always extend from future expires_at when currently active.
  const existingExpiry = Date.parse(existing?.expires_at || '');
  const base = existing?.status === 'on' && Number.isFinite(existingExpiry) && existingExpiry > now
    ? existingExpiry
    : now;
  const expiresAt = new Date(base + safeDays * 24 * 60 * 60 * 1000).toISOString();
  const entry = {
    status: 'on',
    expires_at: expiresAt,
    invoice_no: existing?.invoice_no || 'admin_extend',
    updated_at: nowIso,
  };
  services[id] = entry;
  const extraUpdates = resumeBaseDependentServices(services, now);
  return { ok: true, error: '', state: { ...current, services }, entry: { service_id: id, ...entry }, extra_updates: extraUpdates };
}

// Dashboard view: which services are ON/OFF and when each one expires.
// Preserves any already-active or expired legacy subscription even if absent from
// the current `platform:pricing` override list.
export function publicServiceList(state, pricing, now = Date.now()) {
  const current = sanitizeBillingState(state);
  const catalogue = normalizePricing(pricing);
  const hiddenIds = new Set(
    catalogue.services.filter((service) => service.visible === false).map((service) => service.id),
  );
  const rows = catalogue.services.filter((service) => service.visible !== false).map((service) => {
    const entry = current.services[service.id] || null;
    const globalEnabled = service.global_enabled !== false;
    const exp = serviceExpiryState(entry, { globalEnabled, now });
    const daysLeft = exp.lifetime ? null : exp.days_left;
    return {
      service_id: service.id,
      name: service.name,
      category: service.category || 'ecommerce',
      billing_unit: service.billing_unit || 'monthly',
      ...(service.included_credits !== undefined ? { included_credits: service.included_credits } : {}),
      ...(service.unlimited_channels === true ? { unlimited_channels: true } : {}),
      price: service.price,
      currency: service.currency,
      base_currency: service.base_currency,
      price_usd: service.price_usd,
      price_bdt: service.price_bdt,
      global_enabled: globalEnabled,
      status: exp.paused ? 'paused' : (exp.active ? 'on' : 'off'),
      state: exp.state,
      paused: exp.paused === true,
      pause_reason: exp.pause_reason || '',
      remaining_ms: exp.remaining_ms || 0,
      lifetime: exp.lifetime,
      expires_at: exp.active ? exp.expires_at : '',
      days_left: daysLeft,
      // The dashboard shows a warning banner near expiry (<= 7d), when paused, after expiry, or if disabled.
      warning: Boolean(entry) ? exp.warning : (!globalEnabled),
      invoice_no: entry?.invoice_no || '',
    };
  });
  const seen = new Set(rows.map((row) => row.service_id));
  for (const [serviceId, entry] of Object.entries(current.services)) {
    if (seen.has(serviceId) || hiddenIds.has(serviceId) || !entry) continue;
    const exp = serviceExpiryState(entry, { globalEnabled: true, now });
    const rawFallback = DEFAULT_PLATFORM_PRICING.services.find((item) => item.id === serviceId);
    const fallback = rawFallback ? normalizeServiceEntry(rawFallback, 0, catalogue.currency) : null;
    rows.push({
      service_id: serviceId,
      name: fallback?.name || serviceId,
      category: fallback?.category || 'ecommerce',
      billing_unit: fallback?.billing_unit || 'monthly',
      price: fallback ? fallback.price : 0,
      currency: catalogue.currency,
      base_currency: fallback?.base_currency || catalogue.currency,
      price_usd: fallback ? fallback.price_usd : 0,
      price_bdt: fallback ? fallback.price_bdt : 0,
      global_enabled: true,
      status: exp.active ? 'on' : 'off',
      state: exp.state,
      lifetime: exp.lifetime,
      expires_at: exp.active ? exp.expires_at : '',
      days_left: exp.lifetime ? null : exp.days_left,
      warning: exp.warning,
      invoice_no: entry.invoice_no || '',
      legacy: true,
    });
  }
  return rows;
}

// ---------- signed links (invoice page / top-up page) ----------

export async function signBillingLink({ clientId, invoiceNo, amount, ts }, secret) {
  return hmacSha256Hex(secret, `billing|${clientId}|${invoiceNo}|${roundMoney(amount)}|${ts}`);
}

export async function verifyBillingLink(
  { clientId, invoiceNo, amount, ts, sig },
  secret,
  { maxAgeSeconds = 0, now = Date.now() } = {},
) {
  try {
    if (!secret || typeof sig !== 'string' || !/^[0-9a-f]+$/.test(sig.trim().toLowerCase())) return false;
    const expected = await signBillingLink({ clientId, invoiceNo, amount, ts }, secret);
    if (!timingSafeEqualHex(expected, sig)) return false;
    const stampSec = Number(ts);
    if (!Number.isInteger(stampSec) || stampSec <= 0) return false;
    const nowSec = Math.floor(now / 1000);
    if (stampSec - nowSec > 60) return false;
    if (maxAgeSeconds > 0 && nowSec - stampSec > maxAgeSeconds) return false;
    return true;
  } catch {
    return false;
  }
}

// ---------- service KV map (SOCIAL_AGENT_WEBSITE_SERVICE_KV) ----------
// `client:{client_id}:services` -> { client_id, services: { id: { status, expires_at,
// invoice_no, updated_at } }, updated_at }. Only the given entries are touched.

export function serviceStateKey(clientId) {
  return `client:${String(clientId || '').trim()}:services`;
}

export async function applyServiceState(kv, clientId, entries = []) {
  if (!kv || !clientId || !Array.isArray(entries) || !entries.length) {
    return { ok: false, error: 'invalid_input' };
  }
  const key = serviceStateKey(clientId);
  let state = { services: {} };
  try {
    const raw = await kv.get(key);
    if (raw) {
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (parsed && typeof parsed === 'object' && parsed.services && typeof parsed.services === 'object') {
        state = { services: { ...parsed.services } };
      }
    }
  } catch {
    state = { services: {} };
  }
  const now = new Date().toISOString();
  for (const entry of entries) {
    const serviceId = String(entry?.service_id || entry?.id || '').trim().toLowerCase();
    if (!serviceId) continue;
    const rawStatus = String(entry.status || '').toLowerCase();
    const status = rawStatus === 'on' ? 'on' : (rawStatus === 'paused' ? 'paused' : 'off');
    state.services[serviceId] = {
      status,
      expires_at: status === 'on' ? String(entry.expires_at || '') : (status === 'paused' ? String(entry.expires_at || '') : ''),
      invoice_no: String(entry.invoice_no || ''),
      updated_at: now,
      ...(status === 'paused' ? {
        paused_at: String(entry.paused_at || now),
        remaining_ms: Math.max(Math.trunc(Number(entry.remaining_ms) || 0), 0),
        pause_reason: String(entry.pause_reason || 'base_plan_expired'),
      } : {}),
    };
  }
  await kv.put(key, JSON.stringify({ client_id: clientId, services: state.services, updated_at: now }));
  return { ok: true, services: state.services };
}

// Paid / expiry transitions are written to BOTH KVs. `SERVICE_KV_TARGETS` decides which
// namespace owns each service; a service that is not listed defaults to the website KV.
export async function applyServiceStateToKvs(env, clientId, entries = []) {
  const groups = { service: [], brand: [] };
  for (const entry of Array.isArray(entries) ? entries : []) {
    const serviceId = String(entry?.service_id || entry?.id || '').trim().toLowerCase();
    if (!serviceId) continue;
    const target = SERVICE_KV_TARGETS[serviceId] || 'service';
    groups[target].push({ ...entry, service_id: serviceId });
  }
  const results = {};
  let ok = true;
  if (groups.service.length) {
    if (env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV) {
      results.service = await applyServiceState(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV, clientId, groups.service);
    } else {
      results.service = { ok: false, error: 'service_kv_not_configured' };
    }
    ok = ok && results.service.ok === true;
  }
  if (groups.brand.length) {
    if (env?.BRAND_KV) {
      results.brand = await applyServiceState(env.BRAND_KV, clientId, groups.brand);
    } else {
      results.brand = { ok: false, error: 'brand_kv_not_configured' };
    }
    ok = ok && results.brand.ok === true;
  }
  return { ok, results, groups: Object.keys(groups).filter((key) => groups[key].length) };
}

// Deletes ONLY service entries tied to `invoiceNo` from `client:{clientId}:services`
// across both KV namespaces so My Active Services immediately stops displaying them.
export async function removeRevokedServicesFromKvs(env, clientId, serviceIds = [], invoiceNo = '') {
  const safeClient = text(clientId, 120);
  const safeInvoice = text(invoiceNo, 128);
  if (!safeClient || !safeInvoice) return { ok: false, error: 'invalid_input', removed: [] };
  const candidateIds = new Set(
    (Array.isArray(serviceIds) ? serviceIds : [])
      .map((id) => text(id, 64).toLowerCase())
      .filter((id) => Boolean(id) && SERVICE_ID_RE.test(id)),
  );
  const key = serviceStateKey(safeClient);
  const nowIso = new Date().toISOString();
  const removed = new Set();
  const results = {};

  for (const [label, kv] of [
    ['service', env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV],
    ['brand', env?.BRAND_KV],
  ]) {
    if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') continue;
    try {
      const raw = await kv.get(key);
      if (!raw) {
        results[label] = { ok: true, changed: false, removed: [] };
        continue;
      }
      const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
      if (!parsed || typeof parsed !== 'object' || !parsed.services || typeof parsed.services !== 'object') {
        results[label] = { ok: true, changed: false, removed: [] };
        continue;
      }
      const nextServices = { ...parsed.services };
      const localRemoved = [];
      for (const [serviceId, entry] of Object.entries(nextServices)) {
        const entryInv = text(entry?.invoice_no || '', 128);
        if (entryInv === safeInvoice || (candidateIds.has(serviceId) && !entryInv)) {
          delete nextServices[serviceId];
          localRemoved.push(serviceId);
          removed.add(serviceId);
        }
      }
      if (localRemoved.length > 0) {
        await kv.put(key, JSON.stringify({ client_id: safeClient, services: nextServices, updated_at: nowIso }));
      }
      results[label] = { ok: true, changed: localRemoved.length > 0, removed: localRemoved };
    } catch (error) {
      results[label] = { ok: false, error: String(error?.message || error) };
    }
  }
  return { ok: Object.values(results).every((r) => r.ok !== false), removed: [...removed], results };
}

// HMAC signature over the server pricing catalogue. The browser cannot verify it
// (it never sees HMAC_SECRET); it is for server-to-server trust and audit.
export async function signPricing(pricing, secret) {
  if (!secret) return '';
  const catalogue = normalizePricing(pricing);
  const canonical = catalogue.services
    .map((service) => `${service.id}:${service.price}:${service.available ? 1 : 0}:${service.visible ? 1 : 0}:${service.days}`)
    .join(',');
  return hmacSha256Hex(secret, `pricing|${catalogue.currency}|${canonical}`);
}



