// Pure zero-dependency Subscription Analytics & First-Month Influencer Discount rules.
// Shared by `billing-worker` (enforcement + snapshot mirror) and `accessmaintainworker`
// (SuperAdmin read-only overview endpoint). Safe for `node --test`.

export const SUBSCRIPTION_CATEGORIES = Object.freeze([
  'full_payment',
  'influencer_discount',
  'admin_discount',
  'admin_full_discount',
]);

export const CATEGORY_LABELS = Object.freeze({
  full_payment: 'Full Payment',
  influencer_discount: 'Influencer Discount (1st Month)',
  admin_discount: 'Admin Discount',
  admin_full_discount: 'Admin Full Discount (Free)',
});

export const FIRST_MONTH_WINDOW_MS = 31 * 24 * 60 * 60 * 1000;
export const EXPIRING_SOON_DAYS = 7;
export const LIFETIME_THRESHOLD_MS = 50 * 365 * 24 * 60 * 60 * 1000;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function round2(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 100) / 100;
  return Object.is(r, -0) ? 0 : r;
}

function round1(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const r = Math.round(n * 10) / 10;
  return Object.is(r, -0) ? 0 : r;
}

function cleanText(value, max = 120) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function isValidMonthKey(value) {
  return MONTH_RE.test(String(value || '').trim());
}

export function currentMonthKey(now = Date.now()) {
  const dt = new Date(now);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function previousMonthKey(monthKey) {
  const safe = isValidMonthKey(monthKey) ? monthKey : currentMonthKey();
  const [y, m] = safe.split('-').map(Number);
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

export function monthBoundsUtc(monthKey) {
  const safe = isValidMonthKey(monthKey) ? monthKey : currentMonthKey();
  const [y, m] = safe.split('-').map(Number);
  const startMs = Date.UTC(y, m - 1, 1, 0, 0, 0, 0);
  const endMs = Date.UTC(y, m, 1, 0, 0, 0, 0) - 1;
  return { month: safe, startMs, endMs };
}

export function computeDelta(prevValue, currentValue) {
  const prev = Math.max(0, round2(prevValue));
  const current = Math.max(0, round2(currentValue));
  const delta = round2(current - prev);
  let deltaPct = 0;
  if (prev === 0) {
    deltaPct = current === 0 ? 0 : null;
  } else {
    const rawPct = ((current - prev) / prev) * 100;
    deltaPct = Number.isFinite(rawPct) ? round1(rawPct) : null;
  }
  const trend = delta > 0 ? 'up' : (delta < 0 ? 'down' : 'flat');
  return { prev, current, delta, delta_pct: deltaPct, trend };
}

// Checks whether a brand (or account when brandCode is absent) has already completed
// at least one paid service subscription cycle. Enforces strict 1st-month-only
// influencer coupon discounts — renewals / Month 2+ MUST pay full regular price.
export function hasPriorPaidSubscriptionCycle(invoices = [], {
  brandCode = '',
  clientId = '',
  excludeInvoiceNo = '',
} = {}) {
  const targetBrand = cleanText(brandCode, 80).toLowerCase();
  const targetClient = cleanText(clientId, 120).toLowerCase();
  const skipInv = cleanText(excludeInvoiceNo, 128);

  const list = Array.isArray(invoices) ? invoices : [];
  let priorCount = 0;
  let earliest = null;

  for (const inv of list) {
    if (!inv || typeof inv !== 'object') continue;
    if (String(inv.status || '').toLowerCase() !== 'paid') continue;
    const invNo = cleanText(inv.invoice_no, 128);
    if (skipInv && invNo === skipInv) continue;
    const kind = String(inv.kind || 'services').toLowerCase();
    if (kind === 'edtech_topup' || kind === 'exam_wallet_topup') continue;

    const invBrand = cleanText(inv.meta?.brand_unique_code || inv.brand_unique_code || '', 80).toLowerCase();
    const invClient = cleanText(inv.client_id || '', 120).toLowerCase();

    const sameScope = targetBrand
      ? (invBrand ? invBrand === targetBrand : (Boolean(targetClient) && invClient === targetClient))
      : (Boolean(targetClient) && invClient === targetClient);

    if (!sameScope) continue;
    priorCount += 1;
    const paidAt = String(inv.paid_at || inv.created_at || '');
    const couponCode = cleanText(inv.meta?.coupon?.code || inv.coupon_code || '', 40).toUpperCase();
    const couponKind = String(inv.meta?.coupon?.kind || inv.coupon_kind || '').toLowerCase();
    if (!earliest || (Date.parse(paidAt) || 0) < (Date.parse(earliest.paid_at) || Infinity)) {
      earliest = { invoice_no: invNo, paid_at: paidAt, coupon_code: couponCode, coupon_kind: couponKind };
    }
  }

  if (priorCount > 0) {
    return {
      eligible: false,
      used: true,
      cycle_number: priorCount + 1,
      reason: 'influencer_first_month_only',
      message: 'Influencer discount applies to first month only',
      prior_invoice_no: earliest?.invoice_no || '',
      prior_code: earliest?.coupon_code || '',
      prior_paid_at: earliest?.paid_at || '',
    };
  }
  return {
    eligible: true,
    used: false,
    cycle_number: 1,
    reason: '',
    message: '',
    prior_invoice_no: '',
    prior_code: '',
    prior_paid_at: '',
  };
}

export function isGrantActiveAt(grant, refMs = Date.now()) {
  if (!grant || grant.active !== true) return false;
  const durationType = String(grant.duration_type || 'lifetime').trim().toLowerCase();
  if (durationType === 'lifetime') return true;
  const grantedMs = Date.parse(grant.granted_at || '');
  if (!Number.isFinite(grantedMs)) return true;
  if (grantedMs > refMs) return false;
  const months = durationType === 'n_months'
    ? Math.max(Math.trunc(Number(grant.duration_months) || 1), 1)
    : 1;
  const expiresMs = grantedMs + months * 30 * 24 * 60 * 60 * 1000;
  return refMs <= expiresMs;
}

export function grantExpiryIso(grant) {
  if (!grant || grant.active !== true) return '';
  const durationType = String(grant.duration_type || 'lifetime').trim().toLowerCase();
  if (durationType === 'lifetime') return '';
  const grantedMs = Date.parse(grant.granted_at || '');
  if (!Number.isFinite(grantedMs)) return '';
  const months = durationType === 'n_months'
    ? Math.max(Math.trunc(Number(grant.duration_months) || 1), 1)
    : 1;
  return new Date(grantedMs + months * 30 * 24 * 60 * 60 * 1000).toISOString();
}

// Strict mutually-exclusive 4-category classification.
// Precedence: admin_full_discount -> admin_discount -> influencer_discount -> full_payment
export function classifySubscriptionCategory({
  originalAmount = 0,
  netAmount = 0,
  discountPct = 0,
  couponKind = '',
  grantActive = false,
  grantDiscountPct = 0,
  paidVia = '',
  cycleNumber = 1,
  isRenewal = false,
  startedAtMs = 0,
  monthEndMs = 0,
} = {}) {
  const orig = Math.max(0, round2(originalAmount));
  const net = Math.max(0, round2(netAmount));
  const pct = Math.max(0, Math.min(100, round2(discountPct)));
  const cKind = String(couponKind || '').trim().toLowerCase();
  const via = String(paidVia || '').trim().toLowerCase();
  const gPct = Math.max(0, Math.min(100, round2(grantDiscountPct)));
  const cycle = Math.max(1, Math.trunc(Number(cycleNumber) || 1));

  // 1. Admin Full Discount (100% Free Grant OR 100% Admin Coupon).
  if (
    via === 'free_grant'
    || via === 'coupon_100'
    || (grantActive && gPct >= 100)
    || (cKind === 'admin' && pct >= 100)
    || ((grantActive || cKind === 'admin') && orig > 0 && net === 0)
  ) {
    return 'admin_full_discount';
  }

  // 2. Admin Discount (partial 1%–99% Admin Grant OR Admin Coupon).
  if (
    (grantActive && gPct >= 1 && gPct < 100)
    || (cKind === 'admin' && pct >= 1 && pct < 100)
  ) {
    return 'admin_discount';
  }

  // 3. Influencer Discount (STRICT Month 1 only; Month 2+ / renewal moves to full_payment).
  const withinFirstMonth = !startedAtMs || !monthEndMs || (monthEndMs - startedAtMs <= FIRST_MONTH_WINDOW_MS);
  if (cKind === 'influencer' && !isRenewal && cycle <= 1 && pct > 0 && withinFirstMonth) {
    return 'influencer_discount';
  }

  // 4. Full Payment (regular price, including former influencer brands on Month 2+ / renewal).
  return 'full_payment';
}

function resolveRowStatus({ isLifetime = false, expiresAt = '', now = Date.now() }) {
  if (isLifetime) return 'lifetime';
  const expMs = Date.parse(expiresAt || '');
  if (!Number.isFinite(expMs)) return 'active';
  if (expMs <= now) return 'expired';
  const daysLeft = Math.ceil((expMs - now) / (24 * 60 * 60 * 1000));
  return daysLeft <= EXPIRING_SOON_DAYS ? 'expiring_soon' : 'active';
}

function invoiceDurationEndMs(inv, startMs) {
  const explicit = Date.parse(inv.service_expires_at || inv.expires_at_service || '');
  if (Number.isFinite(explicit)) return explicit;
  const durationType = String(inv.coupon_duration_type || inv.meta?.coupon?.duration_type || inv.meta?.free_grant?.duration_type || '').toLowerCase();
  if (durationType === 'lifetime' || inv.free_grant?.duration_type === 'lifetime') {
    return startMs + LIFETIME_THRESHOLD_MS + 86400_000;
  }
  if (durationType === 'n_months') {
    const months = Math.max(Math.trunc(Number(inv.coupon_duration_months || inv.meta?.coupon?.duration_months || inv.meta?.free_grant?.duration_months) || 1), 1);
    return startMs + months * 30 * 24 * 60 * 60 * 1000;
  }
  return startMs + 30 * 24 * 60 * 60 * 1000;
}

function normalizeBrandCode(inv, brandsMap) {
  const raw = cleanText(inv.brand_unique_code || inv.meta?.brand_unique_code || '', 80);
  if (raw) return raw;
  const clientId = cleanText(inv.client_id || '', 120);
  if (clientId && brandsMap[clientId]) return brandsMap[clientId].brand_unique_code || clientId;
  return clientId || 'unknown';
}

function buildMonthSnapshot({
  monthKey,
  invoices = [],
  grants = [],
  brands = {},
  now = Date.now(),
}) {
  const { startMs, endMs } = monthBoundsUtc(monthKey);
  const byBrand = new Map();

  // Sort paid service invoices chronologically so cycle numbers are deterministic.
  const paidInvoices = (Array.isArray(invoices) ? invoices : [])
    .filter((inv) => inv && typeof inv === 'object' && String(inv.status || '').toLowerCase() === 'paid')
    .filter((inv) => {
      const kind = String(inv.kind || 'services').toLowerCase();
      return kind !== 'edtech_topup' && kind !== 'exam_wallet_topup';
    })
    .sort((a, b) => (Date.parse(a.paid_at || a.created_at || '') || 0) - (Date.parse(b.paid_at || b.created_at || '') || 0));

  // Track cumulative paid cycle number per brand across all history.
  const seenCyclesByBrand = new Map();

  for (const inv of paidInvoices) {
    const brandCode = normalizeBrandCode(inv, brands);
    const brandKey = brandCode.toLowerCase();
    const paidMs = Date.parse(inv.paid_at || inv.created_at || '');
    if (!Number.isFinite(paidMs)) continue;

    const computedCycle = (seenCyclesByBrand.get(brandKey) || 0) + 1;
    seenCyclesByBrand.set(brandKey, computedCycle);

    const cycleNumber = Number.isFinite(Number(inv.cycle_number)) && Number(inv.cycle_number) >= 1
      ? Math.max(Math.trunc(Number(inv.cycle_number)), computedCycle)
      : computedCycle;

    // Include invoice in this month snapshot if its active window overlaps [startMs, endMs].
    const invEndMs = invoiceDurationEndMs(inv, paidMs);
    if (paidMs > endMs || invEndMs < startMs) continue;

    const isRenewal = cycleNumber >= 2;
    const brandMeta = brands[brandKey] || brands[brandCode] || brands[cleanText(inv.client_id || '', 120)] || {};
    const brandName = cleanText(brandMeta.name || brandMeta.brand_name || brandCode, 100) || brandCode;
    const couponObj = inv.meta?.coupon || {};
    const grantObj = inv.meta?.free_grant || {};
    const grantActive = grantObj?.active === true;
    const grantPct = grantActive ? (Number(grantObj.discount_pct) || 100) : 0;
    const couponKind = String(inv.coupon_kind || couponObj.kind || '').trim().toLowerCase();
    const couponCode = cleanText(inv.coupon_code || couponObj.code || '', 40).toUpperCase();
    const rawPct = Number(inv.discount_pct ?? couponObj.discount_pct ?? (grantActive ? grantPct : 0)) || 0;
    const originalAmount = round2(
      inv.gross_amount ?? couponObj.gross_amount ?? grantObj.gross_amount ?? inv.amount ?? 0,
    );
    const netAmount = round2(inv.net_amount ?? inv.amount ?? 0);
    const durationType = String(
      inv.coupon_duration_type || couponObj.duration_type || grantObj.duration_type || '1_month',
    ).toLowerCase();
    const isLifetime = durationType === 'lifetime' || (invEndMs - paidMs >= LIFETIME_THRESHOLD_MS);
    const category = classifySubscriptionCategory({
      originalAmount,
      netAmount,
      discountPct: rawPct,
      couponKind,
      grantActive,
      grantDiscountPct: grantPct,
      paidVia: inv.paid_via || '',
      cycleNumber,
      isRenewal,
      startedAtMs: paidMs,
      monthEndMs: endMs,
    });

    const expiresAt = isLifetime ? '' : new Date(invEndMs).toISOString();
    const services = Array.isArray(inv.services)
      ? inv.services.map((s) => cleanText(typeof s === 'string' ? s : (s?.name || s?.service_id || s?.id || ''), 64)).filter(Boolean)
      : (Array.isArray(inv.items)
        ? inv.items.map((item) => cleanText(item?.name || item?.service_id || item?.id || '', 64)).filter(Boolean)
        : []);

    const effectiveDiscountPct = category === 'admin_full_discount'
      ? 100
      : (category === 'full_payment' ? 0 : round2(rawPct || grantPct));
    const effectiveNetAmount = category === 'admin_full_discount'
      ? 0
      : (category === 'full_payment' && couponKind === 'influencer' && isRenewal ? originalAmount : netAmount);

    let discountSource = 'Regular Price';
    if (category === 'admin_full_discount') {
      discountSource = grantActive ? 'Admin Free Grant (100%)' : 'Admin Coupon (100%)';
    } else if (category === 'admin_discount') {
      discountSource = grantActive ? `Admin Brand Grant (${effectiveDiscountPct}%)` : `Admin Coupon (${effectiveDiscountPct}%)`;
    } else if (category === 'influencer_discount') {
      discountSource = `Influencer Code (${effectiveDiscountPct}%, Month 1)`;
    } else if (couponKind === 'influencer' && isRenewal) {
      discountSource = 'Full Payment (Post Month-1)';
    }

    byBrand.set(brandKey, {
      brand_code: brandCode,
      brand_name: brandName,
      services,
      original_amount: originalAmount,
      discount_pct: effectiveDiscountPct,
      net_amount: effectiveNetAmount,
      currency: cleanText(inv.currency || 'BDT', 8).toUpperCase() || 'BDT',
      category,
      coupon_code: couponCode, // Text only — NO QR codes.
      discount_source: discountSource,
      cycle_label: isLifetime ? 'Lifetime' : (isRenewal ? 'Renewal' : 'Month 1'),
      started_at: new Date(paidMs).toISOString(),
      expires_at: expiresAt,
      status: resolveRowStatus({ isLifetime, expiresAt, now }),
    });
  }

  // Merge active Admin Brand/Account Grants that do not yet have a paid invoice overlapping this month.
  for (const grant of Array.isArray(grants) ? grants : []) {
    if (!grant || grant.active !== true) continue;
    if (!isGrantActiveAt(grant, endMs)) continue;
    const targetId = cleanText(grant.target_id || '', 120);
    if (!targetId) continue;
    const grantKey = targetId.toLowerCase();
    const grantedMs = Date.parse(grant.granted_at || '');
    if (Number.isFinite(grantedMs) && grantedMs > endMs) continue;

    const existing = byBrand.get(grantKey);
    const grantPct = Number(grant.discount_pct);
    const safePct = Number.isFinite(grantPct) && grantPct >= 1 && grantPct <= 100 ? round2(grantPct) : 100;
    const isFull = safePct >= 100;
    const grantCategory = isFull ? 'admin_full_discount' : 'admin_discount';
    const isLifetime = String(grant.duration_type || 'lifetime').toLowerCase() === 'lifetime';
    const expiresAt = isLifetime ? '' : grantExpiryIso(grant);

    if (existing) {
      // Grant precedence wins over influencer/full_payment for active running brands.
      if (grantCategory === 'admin_full_discount' || (grantCategory === 'admin_discount' && existing.category !== 'admin_full_discount')) {
        const netAmount = isFull ? 0 : round2(existing.original_amount * (1 - safePct / 100));
        byBrand.set(grantKey, {
          ...existing,
          category: grantCategory,
          discount_pct: safePct,
          net_amount: netAmount,
          discount_source: isFull ? 'Admin Free Grant (100%)' : `Admin Brand Grant (${safePct}%)`,
          cycle_label: isLifetime ? 'Lifetime' : existing.cycle_label,
          expires_at: isLifetime ? '' : (expiresAt || existing.expires_at),
          status: resolveRowStatus({ isLifetime, expiresAt: isLifetime ? '' : (expiresAt || existing.expires_at), now }),
        });
      }
      continue;
    }

    const brandMeta = brands[grantKey] || brands[targetId] || {};
    byBrand.set(grantKey, {
      brand_code: cleanText(brandMeta.brand_unique_code || targetId, 80),
      brand_name: cleanText(brandMeta.name || brandMeta.brand_name || targetId, 100),
      services: isFull ? ['Platform Free Grant'] : ['Platform Discount Grant'],
      original_amount: 0,
      discount_pct: safePct,
      net_amount: 0,
      currency: 'BDT',
      category: grantCategory,
      coupon_code: '',
      discount_source: isFull ? 'Admin Free Grant (100%)' : `Admin Brand Grant (${safePct}%)`,
      cycle_label: isLifetime ? 'Lifetime' : 'Month 1',
      started_at: grant.granted_at || new Date(startMs).toISOString(),
      expires_at: expiresAt,
      status: resolveRowStatus({ isLifetime, expiresAt, now }),
    });
  }

  const rows = [...byBrand.values()].sort((a, b) => a.brand_name.localeCompare(b.brand_name));
  const counts = {};
  const revenue = {};
  for (const cat of SUBSCRIPTION_CATEGORIES) {
    counts[cat] = 0;
    revenue[cat] = 0;
  }
  let totalRevenue = 0;
  for (const row of rows) {
    counts[row.category] = (counts[row.category] || 0) + 1;
    revenue[row.category] = round2((revenue[row.category] || 0) + (Number(row.net_amount) || 0));
    totalRevenue = round2(totalRevenue + (Number(row.net_amount) || 0));
  }
  return { month: monthKey, rows, counts, revenue, totalBrands: rows.length, totalRevenue };
}

export function buildSubscriptionsOverview({
  invoices = [],
  grants = [],
  brands = {},
  month = '',
  now = Date.now(),
  currency = 'BDT',
} = {}) {
  const safeMonth = isValidMonthKey(month) ? month : currentMonthKey(now);
  const prevMonth = previousMonthKey(safeMonth);

  const currentSnap = buildMonthSnapshot({ monthKey: safeMonth, invoices, grants, brands, now });
  const prevSnap = buildMonthSnapshot({ monthKey: prevMonth, invoices, grants, brands, now });

  const brandsDelta = computeDelta(prevSnap.totalBrands, currentSnap.totalBrands);
  const revenueDelta = computeDelta(prevSnap.totalRevenue, currentSnap.totalRevenue);

  const categories = {};
  const byCategory = {};
  for (const cat of SUBSCRIPTION_CATEGORIES) {
    const cDelta = computeDelta(prevSnap.counts[cat] || 0, currentSnap.counts[cat] || 0);
    const rDelta = computeDelta(prevSnap.revenue[cat] || 0, currentSnap.revenue[cat] || 0);
    const sharePct = currentSnap.totalBrands > 0
      ? round1(((currentSnap.counts[cat] || 0) / currentSnap.totalBrands) * 100)
      : 0;
    categories[cat] = {
      key: cat,
      label: CATEGORY_LABELS[cat],
      prev_count: cDelta.prev,
      current_count: cDelta.current,
      count_delta: cDelta.delta,
      count_delta_pct: cDelta.delta_pct,
      prev_revenue: rDelta.prev,
      current_revenue: rDelta.current,
      revenue_delta: rDelta.delta,
      revenue_delta_pct: rDelta.delta_pct,
      trend: cDelta.trend,
      share_pct: sharePct,
    };
    byCategory[cat] = currentSnap.rows.filter((r) => r.category === cat);
  }

  return {
    ok: true,
    month: safeMonth,
    prev_month: prevMonth,
    currency: cleanText(currency, 8).toUpperCase() || 'BDT',
    generated_at: new Date(now).toISOString(),
    summary: {
      current_month_total_brands: brandsDelta.current,
      prev_month_total_brands: brandsDelta.prev,
      brands_delta: brandsDelta.delta,
      brands_delta_pct: brandsDelta.delta_pct,
      brands_trend: brandsDelta.trend,
      current_month_revenue: revenueDelta.current,
      prev_month_revenue: revenueDelta.prev,
      revenue_delta: revenueDelta.delta,
      revenue_delta_pct: revenueDelta.delta_pct,
      revenue_trend: revenueDelta.trend,
      currency: cleanText(currency, 8).toUpperCase() || 'BDT',
    },
    categories,
    rows: currentSnap.rows,
    by_category: byCategory,
  };
}

export default {
  SUBSCRIPTION_CATEGORIES,
  CATEGORY_LABELS,
  isValidMonthKey,
  currentMonthKey,
  previousMonthKey,
  monthBoundsUtc,
  computeDelta,
  hasPriorPaidSubscriptionCycle,
  isGrantActiveAt,
  grantExpiryIso,
  classifySubscriptionCategory,
  buildSubscriptionsOverview,
};
