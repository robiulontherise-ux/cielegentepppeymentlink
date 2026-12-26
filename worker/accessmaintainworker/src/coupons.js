// Pure influencer coupon rules (unit-testable, no DB imports).
//
// 10% buyer discount / 40% influencer commission by default. `max_uses` is
// admin-only: NULL means the coupon is BLOCKED until an admin sets an explicit
// quota. Money is always rounded to 2 decimals on the server.

export const DEFAULT_DISCOUNT_PCT = 10;
export const DEFAULT_COMMISSION_PCT = 40;
export const COUPON_CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,31}$/;
export const COUPON_STATUSES = Object.freeze(['active', 'paused', 'expired']);

export function roundMoney(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

export function normalizeCouponCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase() : '';
}

export function validateCouponCode(value) {
  const code = normalizeCouponCode(value);
  if (!code) return { ok: false, error: 'invalid_code', code: '' };
  if (!COUPON_CODE_RE.test(code)) return { ok: false, error: 'invalid_code', code: '' };
  return { ok: true, error: '', code };
}

export function normalizeCouponStatus(value) {
  const status = String(value || '').trim().toLowerCase();
  if (status === 'suspended' || status === 'paused') return 'paused';
  if (status === 'expired') return 'expired';
  return 'active';
}

export function clampPercent(value, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.round(numeric * 100) / 100, 100);
}

export function discountAmount(grossAmount, discountPct) {
  const gross = roundMoney(grossAmount);
  const pct = clampPercent(discountPct, DEFAULT_DISCOUNT_PCT);
  return roundMoney((gross * pct) / 100);
}

export function payableAmount(grossAmount, discountPct) {
  const gross = roundMoney(grossAmount);
  return roundMoney(Math.max(gross - discountAmount(gross, discountPct), 0));
}

export function commissionAmount(netPaidAmount, commissionPct) {
  const net = roundMoney(netPaidAmount);
  const pct = clampPercent(commissionPct, DEFAULT_COMMISSION_PCT);
  return roundMoney((net * pct) / 100);
}

export function effectiveCouponCode(row) {
  if (!row || typeof row !== 'object') return '';
  return normalizeCouponCode(row.code || row.coupon_code || '');
}

export function couponRecordView(row) {
  if (!row || typeof row !== 'object') return null;
  const maxUsesRaw = row.max_uses;
  const maxUses = maxUsesRaw === null || maxUsesRaw === undefined ? null : Math.max(Math.trunc(Number(maxUsesRaw)) || 0, 0);
  const usedCount = Math.max(Math.trunc(Number(row.used_count)) || 0, 0);
  return {
    id: row.id || '',
    code: effectiveCouponCode(row),
    influencer_email: typeof row.influencer_email === 'string' ? row.influencer_email.trim().toLowerCase() : '',
    discount_pct: clampPercent(row.discount_pct, DEFAULT_DISCOUNT_PCT),
    commission_pct: clampPercent(row.commission_pct, DEFAULT_COMMISSION_PCT),
    max_uses: maxUses,
    used_count: usedCount,
    remaining_uses: maxUses === null ? 0 : Math.max(maxUses - usedCount, 0),
    status: normalizeCouponStatus(row.status),
    updated_at: row.updated_at || '',
  };
}

// Server-side coupon validation. Returns `valid:false` + a stable error code so
// billingworker can show a precise message and never trust a browser total.
export function validateCouponRecord(row, { amount = 0, now = Date.now() } = {}) {
  const view = couponRecordView(row);
  if (!view) return { ok: false, valid: false, error: 'coupon_not_found', coupon: null };
  if (view.status !== 'active') return { ok: false, valid: false, error: 'coupon_inactive', coupon: view };
  const validFrom = Date.parse(row.valid_from || '');
  if (Number.isFinite(validFrom) && validFrom > now) {
    return { ok: false, valid: false, error: 'coupon_not_started', coupon: view };
  }
  const validUntil = Date.parse(row.valid_until || '');
  if (Number.isFinite(validUntil) && validUntil <= now) {
    return { ok: false, valid: false, error: 'coupon_expired', coupon: view };
  }
  if (view.max_uses === null) return { ok: false, valid: false, error: 'quota_not_set', coupon: view };
  if (view.max_uses <= 0) return { ok: false, valid: false, error: 'coupon_blocked', coupon: view };
  if (view.used_count >= view.max_uses) return { ok: false, valid: false, error: 'coupon_exhausted', coupon: view };
  const gross = roundMoney(amount);
  if (!(gross > 0)) return { ok: false, valid: false, error: 'invalid_amount', coupon: view };
  const discount = discountAmount(gross, view.discount_pct);
  return {
    ok: true,
    valid: true,
    error: '',
    coupon: view,
    discount_amount: discount,
    payable_amount: roundMoney(Math.max(gross - discount, 0)),
    commission_pct: view.commission_pct,
  };
}

// Aggregates the influencer dashboard numbers from coupon + conversion rows.
export function influencerTotals(coupons = [], conversions = []) {
  let gross = 0;
  let net = 0;
  let commission = 0;
  for (const row of Array.isArray(conversions) ? conversions : []) {
    gross += Number(row.gross_amount || row.order_amount || 0) || 0;
    net += Number(row.net_paid_amount || 0) || 0;
    commission += Number(row.commission_amount || 0) || 0;
  }
  let used = 0;
  let remaining = 0;
  for (const row of Array.isArray(coupons) ? coupons : []) {
    const view = couponRecordView(row);
    if (!view) continue;
    used += view.used_count;
    remaining += view.remaining_uses;
  }
  return {
    buyers: Array.isArray(conversions) ? conversions.length : 0,
    gross_sales: roundMoney(gross),
    net_sales: roundMoney(net),
    commission_earned: roundMoney(commission),
    used_count: used,
    remaining_uses: remaining,
  };
}

export default {
  DEFAULT_DISCOUNT_PCT,
  DEFAULT_COMMISSION_PCT,
  normalizeCouponCode,
  validateCouponCode,
  normalizeCouponStatus,
  discountAmount,
  payableAmount,
  commissionAmount,
  couponRecordView,
  validateCouponRecord,
  influencerTotals,
};
