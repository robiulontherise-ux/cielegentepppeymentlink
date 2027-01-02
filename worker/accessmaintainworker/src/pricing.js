// Platform pricing catalogue (BDT / month) + KV sync for accessmaintainworker.
//
// Source of truth at runtime is SOCIAL_AGENT_WEBSITE_SERVICE_KV `platform:pricing`.
// This module mirrors the official PDF prices (E-Commerce + Digital & Course) and
// the 4 recommended combos, and is aligned with:
//   - worker/docs/platform-pricing.seed.json
//   - src/lib/pricingCatalog.js
//   - billingworker's fallback catalogue
//
// `visible` is the Frontend Show ON/OFF switch: a hidden service never appears in
// the client catalogue and cannot be bought (billingworker rejects it).

import { hmacSha256Hex } from '../../shared/checkoutSignature.js';

export const PRICING_KV_KEY = 'platform:pricing';
export const DEFAULT_CURRENCY = 'BDT';
export const DEFAULT_PERIOD_DAYS = 30;

export const SERVICE_IDS = Object.freeze([
  'social_bot_base',
  'order_mode_full_cod',
  'order_mode_payment_link',
  'social_capi',
  'extra_channel',
  'extra_ai_credits_3k',
  'extra_notify_credits_1k',
  'extra_courier_credits_500',
  'site_payment',
  'web_ai_agent_widget',
  'cname_edge_cache',
  'site_capi',
  'extra_capi_events_100k',
  'ai_ad_guard',
  'digital_social_base',
  'nocode_website',
  'edtech_r2_storage_10gb',
  'edtech_r2_storage_50gb',
  'edtech_r2_storage_100gb',
  'course_chat',
  'courier',
  'notifications',
  'edtech_mcq_extra_exam',
  'edtech_omr_page',
  'edtech_cq_page',
  'verified_reviews',
]);

export const DEFAULT_LIVE_CLASS_RATE = Object.freeze({
  usd_per_participant_min: 0.0022,
  bdt_per_participant_min: 0.275,
  max_viewers: 5000,
  max_speakers: 20,
});

export const DEFAULT_SERVICES = Object.freeze([
  // Common (Both E-commerce & EdTech)
  { id: 'nocode_website', name: 'No-Code Website', price: 500, price_usd: 4.0, price_bdt: 500, available: true, visible: true, global_enabled: true, category: 'common', serial: 1 },
  { id: 'social_bot_base', name: 'Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 500, price_usd: 4.0, price_bdt: 500, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, days: 30, serial: 2 },
  { id: 'extra_channel', name: 'Extra Channel (Legacy — Channels Unlimited)', price: 0, price_usd: 0, price_bdt: 0, available: false, visible: false, global_enabled: false, legacy: true, category: 'common', serial: 3 },
  { id: 'social_capi', name: 'Social CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, price_usd: 4.8, price_bdt: 600, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly_credits', included_credits: 100000, event_quota: 100000, unlimited_channels: true, days: 30, serial: 4 },
  { id: 'site_capi', name: 'Site CAPI (100K Events / 30 Days · Unlimited Channels)', price: 600, price_usd: 4.8, price_bdt: 600, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly_credits', included_credits: 100000, event_quota: 100000, unlimited_channels: true, days: 30, serial: 5 },
  { id: 'extra_capi_events_100k', name: 'Extra CAPI Events (+100K Credits / 30 Days)', price: 300, price_usd: 2.4, price_bdt: 300, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'credit_pack', included_credits: 100000, event_quota: 100000, days: 30, serial: 6 },
  { id: 'notifications', name: 'Order Notifications (1,000 Credits / 30 Days · Email / WhatsApp / Telegram)', price: 250, price_usd: 2.0, price_bdt: 250, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly_credits', included_credits: 1000, unlimited_channels: true, days: 30, serial: 7 },
  { id: 'extra_notify_credits_1k', name: 'Extra 1K Notification Credits (Top-Up Pack)', price: 150, price_usd: 1.2, price_bdt: 150, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'credit_pack', included_credits: 1000, days: 30, serial: 8 },
  { id: 'verified_reviews', name: 'Verified Reviews', price: 250, price_usd: 2.0, price_bdt: 250, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly', days: 30, serial: 9 },
  { id: 'extra_ai_credits_3k', name: 'Extra 3K AI Reply Credits (Top-Up Pack)', price: 200, price_usd: 1.6, price_bdt: 200, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'credit_pack', included_credits: 3000, days: 30, serial: 10 },
  { id: 'site_payment', name: 'Site Payment', price: 500, price_usd: 4.0, price_bdt: 500, available: true, visible: true, global_enabled: true, category: 'common', serial: 11 },
  { id: 'web_ai_agent_widget', name: 'Web AI Agent Widget (Unlimited Channels)', price: 400, price_usd: 3.2, price_bdt: 400, available: true, visible: true, global_enabled: true, category: 'common', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, days: 30, serial: 12 },
  { id: 'cname_edge_cache', name: 'CNAME Edge Cache', price: 300, price_usd: 2.4, price_bdt: 300, available: true, visible: true, global_enabled: true, category: 'common', serial: 13 },
  { id: 'ai_ad_guard', name: 'AI Ad Guard (6-hr audit + Telegram alert)', price: 300, price_usd: 2.4, price_bdt: 300, available: true, visible: true, global_enabled: true, category: 'common', serial: 14 },
  { id: 'order_mode_payment_link', name: 'Payment Link Order Mode', price: 400, price_usd: 3.2, price_bdt: 400, available: true, visible: true, global_enabled: true, category: 'common', serial: 15 },
  // E-commerce
  { id: 'courier', name: 'Courier Automation (500 Booking Credits / 30 Days)', price: 250, price_usd: 2.0, price_bdt: 250, available: true, visible: true, global_enabled: true, category: 'ecommerce', billing_unit: 'monthly_credits', included_credits: 500, unlimited_channels: true, days: 30, serial: 16 },
  { id: 'extra_courier_credits_500', name: 'Extra 500 Courier Credits (Top-Up Pack)', price: 200, price_usd: 1.6, price_bdt: 200, available: true, visible: true, global_enabled: true, category: 'ecommerce', billing_unit: 'credit_pack', included_credits: 500, days: 30, serial: 17 },
  { id: 'order_mode_full_cod', name: 'Full COD Order Mode', price: 0, price_usd: 0, price_bdt: 0, available: true, visible: true, global_enabled: true, category: 'ecommerce', serial: 18 },
  // EdTech
  { id: 'digital_social_base', name: 'Digital & Course Social Bot Base (Unlimited Channels · 3,000 AI Credits)', price: 800, price_usd: 6.4, price_bdt: 800, available: true, visible: true, global_enabled: true, category: 'edtech', billing_unit: 'monthly_credits', included_credits: 3000, unlimited_channels: true, days: 30, serial: 19 },
  { id: 'edtech_r2_storage_10gb', name: 'Recorded Video Upload Storage (10 GB)', price: 2000, price_usd: 16.0, price_bdt: 2000, available: true, visible: true, global_enabled: true, category: 'edtech', days: 30, serial: 20 },
  { id: 'edtech_r2_storage_50gb', name: 'Recorded Video Upload Storage (50 GB)', price: 10000, price_usd: 80.0, price_bdt: 10000, available: true, visible: true, global_enabled: true, category: 'edtech', days: 30, serial: 21 },
  { id: 'edtech_r2_storage_100gb', name: 'Recorded Video Upload Storage (100 GB)', price: 20000, price_usd: 160.0, price_bdt: 20000, available: true, visible: true, global_enabled: true, category: 'edtech', days: 30, serial: 22 },
  { id: 'edtech_mcq_extra_exam', name: 'EdTech Online MCQ Quota (10 free exams/mo, $1.00 / extra exam)', price: 125, price_usd: 1.0, price_bdt: 125, available: true, visible: true, global_enabled: true, category: 'edtech', billing_unit: 'per_extra_exam', free_quota: 10, days: 30, serial: 23 },
  { id: 'edtech_omr_page', name: 'EdTech Offline OMR Evaluation (per submitted page)', price: 5, price_usd: 0.02, price_bdt: 5, exact_bdt: 2.5, available: true, visible: true, global_enabled: true, category: 'edtech', billing_unit: 'per_page', days: 30, serial: 24 },
  { id: 'edtech_cq_page', name: 'EdTech Offline CQ / Written Evaluation (per submitted page)', price: 10, price_usd: 0.05, price_bdt: 10, exact_bdt: 6.25, available: true, visible: true, global_enabled: true, category: 'edtech', billing_unit: 'per_page', days: 30, serial: 25 },
  { id: 'course_chat', name: 'Course Group Chat (per course)', price: 250, price_usd: 2.0, price_bdt: 250, available: true, visible: true, global_enabled: true, category: 'edtech', billing_unit: 'monthly', days: 30, serial: 26 },
]);

const DEFAULT_SERVICE_MAP = new Map(DEFAULT_SERVICES.map((svc) => [svc.id, svc]));
const USD_TO_BDT_RATE = 125;

export const DEFAULT_COMBOS = Object.freeze([
  {
    id: 'ecom_recommended',
    name: 'E-Com Recommended',
    price: 2600,
    includes: ['social_bot_base', 'order_mode_payment_link', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi'],
  },
  {
    id: 'ecom_autopilot_pro',
    name: 'E-Com Auto-Pilot Pro',
    price: 2900,
    includes: ['social_bot_base', 'order_mode_payment_link', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi', 'ai_ad_guard', 'web_ai_agent_widget'],
  },
  {
    id: 'digital_recommended',
    name: 'Digital Recommended',
    price: 2500,
    includes: ['digital_social_base', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi'],
  },
  {
    id: 'digital_autopilot_pro',
    name: 'Digital Auto-Pilot Pro',
    price: 2800,
    includes: ['digital_social_base', 'social_capi', 'site_payment', 'cname_edge_cache', 'site_capi', 'ai_ad_guard', 'web_ai_agent_widget'],
  },
]);

export const DEFAULT_PLATFORM_PRICING = Object.freeze({
  currency: DEFAULT_CURRENCY,
  period_days: DEFAULT_PERIOD_DAYS,
  services: DEFAULT_SERVICES,
  combos: DEFAULT_COMBOS,
});

const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{1,63}$/;

function text(value, max = 160) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function roundMoney(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

function normalizeService(entry, index) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id || entry.service_id || entry.key, 64).toLowerCase();
  if (!SERVICE_ID_RE.test(id)) return null;
  const canonical = DEFAULT_SERVICE_MAP.get(id) || null;
  const globalEnabled = entry.global_enabled === false ? false : true;
  const priceBdt = roundMoney(entry.price ?? entry.price_bdt ?? entry.amount ?? canonical?.price ?? 0);
  const rawUsd = entry.price_usd !== undefined && Number.isFinite(Number(entry.price_usd)) && Number(entry.price_usd) >= 0
    ? Number(entry.price_usd)
    : (canonical?.price_usd !== undefined && priceBdt === canonical.price
      ? canonical.price_usd
      : Math.round((priceBdt / USD_TO_BDT_RATE) * 100) / 100);
  const priceUsd = roundMoney(rawUsd);
  const category = canonical?.category || text(entry.category, 32).toLowerCase() || 'common';
  return {
    id,
    name: text(entry.name || entry.title, 120) || canonical?.name || id,
    price: priceBdt,
    price_bdt: priceBdt,
    price_usd: priceUsd,
    available: !globalEnabled || entry.available === false ? false : true,
    // Hidden services are never shown in the client catalogue / checkout.
    visible: entry.visible === false ? false : true,
    // Logical global ON/OFF (separate from `visible` and per-brand grants).
    global_enabled: globalEnabled,
    category,
    billing_unit: text(entry.billing_unit, 32).toLowerCase() || canonical?.billing_unit || 'monthly',
    ...(entry.included_credits !== undefined && Number.isFinite(Number(entry.included_credits))
      ? { included_credits: Math.max(Math.trunc(Number(entry.included_credits)), 0) }
      : (canonical?.included_credits !== undefined ? { included_credits: canonical.included_credits } : {})),
    ...(entry.event_quota !== undefined && Number.isFinite(Number(entry.event_quota))
      ? { event_quota: Math.max(Math.trunc(Number(entry.event_quota)), 0) }
      : (canonical?.event_quota !== undefined ? { event_quota: canonical.event_quota } : {})),
    ...(entry.unlimited_channels === true || canonical?.unlimited_channels === true ? { unlimited_channels: true } : {}),
    ...(entry.legacy === true || canonical?.legacy === true ? { legacy: true } : {}),
    ...(entry.free_quota !== undefined && Number.isFinite(Number(entry.free_quota))
      ? { free_quota: Math.max(Math.trunc(Number(entry.free_quota)), 0) }
      : (canonical?.free_quota !== undefined ? { free_quota: canonical.free_quota } : {})),
    ...(entry.exact_bdt !== undefined && Number.isFinite(Number(entry.exact_bdt))
      ? { exact_bdt: roundMoney(entry.exact_bdt) }
      : (canonical?.exact_bdt !== undefined ? { exact_bdt: canonical.exact_bdt } : {})),
    days: Math.min(Math.max(Math.trunc(Number(entry.days) || canonical?.days || DEFAULT_PERIOD_DAYS), 1), 365),
    serial: canonical?.serial ?? (Number.isFinite(Number(entry.serial)) ? Number(entry.serial) : index + 1),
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
  const skip = ['currency', 'period_days', 'services', 'combos', 'nocode', 'custom', 'edtech_media', 'edtech_topup', 'updated_at', 'pricing_signature'];
  for (const [key, value] of Object.entries(raw)) {
    if (skip.includes(key)) continue;
    if (!SERVICE_ID_RE.test(key)) continue;
    if (typeof value === 'number') out.push({ id: key, price: value });
    else if (value && typeof value === 'object') out.push({ id: key, ...value });
  }
  return out;
}

function normalizeCombo(entry, index) {
  if (!entry || typeof entry !== 'object') return null;
  const id = text(entry.id || entry.key, 64).toLowerCase();
  if (!SERVICE_ID_RE.test(id)) return null;
  return {
    id,
    name: text(entry.name || entry.title, 120) || id,
    price: roundMoney(entry.price ?? 0),
    includes: Array.isArray(entry.includes)
      ? entry.includes.map((value) => text(value, 64).toLowerCase()).filter((value) => SERVICE_ID_RE.test(value))
      : [],
    serial: Number.isFinite(Number(entry.serial)) ? Number(entry.serial) : index + 1,
  };
}

export function normalizePricing(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const extracted = extractServiceList(source).map(normalizeService).filter(Boolean);
  const byId = new Map();
  for (const svc of extracted) byId.set(svc.id, svc);
  // Always merge missing canonical defaults so older KV snapshots never hide new services in SuperAdmin.
  const merged = [];
  for (const def of DEFAULT_SERVICES) {
    merged.push(byId.get(def.id) || normalizeService(def, merged.length));
    byId.delete(def.id);
  }
  for (const extra of byId.values()) merged.push(extra);
  const combos = (Array.isArray(source.combos) ? source.combos : []).map(normalizeCombo).filter(Boolean);
  const rawLive = source.live_class_rate && typeof source.live_class_rate === 'object' ? source.live_class_rate : {};
  const liveBdt = Number(rawLive.bdt_per_participant_min);
  const liveUsd = Number(rawLive.usd_per_participant_min);
  return {
    currency: text(source.currency, 8).toUpperCase() || DEFAULT_CURRENCY,
    period_days: Math.min(Math.max(Math.trunc(Number(source.period_days) || DEFAULT_PERIOD_DAYS), 1), 365),
    services: merged,
    combos: combos.length ? combos : DEFAULT_COMBOS.map((entry) => normalizeCombo(entry, 0)),
    live_class_rate: {
      usd_per_participant_min: Number.isFinite(liveUsd) && liveUsd > 0 ? Math.round(liveUsd * 10000) / 10000 : DEFAULT_LIVE_CLASS_RATE.usd_per_participant_min,
      bdt_per_participant_min: Number.isFinite(liveBdt) && liveBdt > 0 ? Math.round(liveBdt * 10000) / 10000 : DEFAULT_LIVE_CLASS_RATE.bdt_per_participant_min,
      max_viewers: DEFAULT_LIVE_CLASS_RATE.max_viewers,
      max_speakers: DEFAULT_LIVE_CLASS_RATE.max_speakers,
    },
    updated_at: text(source.updated_at, 40),
  };
}

export function serviceById(pricing, serviceId) {
  const catalogue = normalizePricing(pricing);
  const id = text(serviceId, 64).toLowerCase();
  return catalogue.services.find((entry) => entry.id === id) || null;
}

export function publicPricing(pricing) {
  const catalogue = normalizePricing(pricing);
  return {
    currency: catalogue.currency,
    period_days: catalogue.period_days,
    // Hidden services are stripped: the client catalogue can never render them.
    services: catalogue.services.filter((entry) => entry.visible !== false),
    combos: catalogue.combos,
    updated_at: catalogue.updated_at,
  };
}

// ---------- Super Admin mutations (prices + visibility) ----------

export function setServicePrice(pricing, serviceId, price, priceUsd) {
  const catalogue = normalizePricing(pricing);
  const id = text(serviceId, 64).toLowerCase();
  const nextBdt = roundMoney(price);
  const hasUsd = priceUsd !== undefined && priceUsd !== '' && Number.isFinite(Number(priceUsd)) && Number(priceUsd) >= 0;
  const nextUsd = hasUsd ? roundMoney(priceUsd) : roundMoney(nextBdt / USD_TO_BDT_RATE);
  let found = false;
  const services = catalogue.services.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    return { ...entry, price: nextBdt, price_bdt: nextBdt, price_usd: nextUsd };
  });
  if (!found) return { ok: false, error: 'unknown_service', pricing: catalogue };
  return { ok: true, error: '', pricing: { ...catalogue, services } };
}

export function setServiceVisibility(pricing, serviceId, visible) {
  const catalogue = normalizePricing(pricing);
  const id = text(serviceId, 64).toLowerCase();
  const next = visible !== false;
  let found = false;
  const services = catalogue.services.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    return { ...entry, visible: next };
  });
  if (!found) return { ok: false, error: 'unknown_service', pricing: catalogue };
  return { ok: true, error: '', pricing: { ...catalogue, services } };
}

export function setServiceGlobalEnabled(pricing, serviceId, enabled) {
  const catalogue = normalizePricing(pricing);
  const id = text(serviceId, 64).toLowerCase();
  const next = enabled !== false;
  let found = false;
  const services = catalogue.services.map((entry) => {
    if (entry.id !== id) return entry;
    found = true;
    return { ...entry, global_enabled: next, available: next ? true : false };
  });
  if (!found) return { ok: false, error: 'unknown_service', pricing: catalogue };
  return { ok: true, error: '', pricing: { ...catalogue, services } };
}

// ---------- signature + KV sync ----------

export function pricingCanonical(pricing) {
  const catalogue = normalizePricing(pricing);
  const services = catalogue.services
    .map((entry) => `${entry.id}:${entry.price}:${entry.price_usd ?? 0}:${entry.visible ? 1 : 0}:${entry.available ? 1 : 0}:${entry.global_enabled === false ? 0 : 1}:${entry.days}`)
    .join(',');
  const combos = catalogue.combos.map((entry) => `${entry.id}:${entry.price}`).join(',');
  return `pricing|${catalogue.currency}|${catalogue.period_days}|${services}|${combos}`;
}

export async function signPricingCatalog(pricing, secret) {
  if (!secret) return '';
  return hmacSha256Hex(secret, pricingCanonical(pricing));
}

export async function readPricing(env) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const value = await kv?.get(PRICING_KV_KEY);
    if (value) raw = JSON.parse(value);
  } catch {
    raw = null;
  }
  return { pricing: normalizePricing(raw), raw, source: raw ? 'kv' : 'fallback' };
}

export async function savePricing(env, pricing, secret) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return { ok: false, error: 'kv_not_configured', pricing: null };
  const catalogue = normalizePricing(pricing);
  const next = { ...catalogue, updated_at: new Date().toISOString() };
  next.pricing_signature = await signPricingCatalog(next, secret);
  try {
    await kv.put(PRICING_KV_KEY, JSON.stringify(next));
  } catch (error) {
    return { ok: false, error: String(error?.message || error), pricing: null };
  }
  return { ok: true, error: '', pricing: next };
}

export default {
  PRICING_KV_KEY,
  DEFAULT_PLATFORM_PRICING,
  DEFAULT_SERVICES,
  DEFAULT_COMBOS,
  normalizePricing,
  serviceById,
  publicPricing,
  setServicePrice,
  setServiceVisibility,
  setServiceGlobalEnabled,
  signPricingCatalog,
  readPricing,
  savePricing,
};
