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

export const ADMIN_COUPON_DURATIONS = Object.freeze(['1_month', 'n_months', 'lifetime']);

export function normalizeAdminCouponInput(input = {}) {
  const codeCheck = validateCouponCode(input.code || input.coupon_code || '');
  if (!codeCheck.ok) return { ok: false, error: 'invalid_code', coupon: null };
  const rawPct = Number(input.discount_pct);
  if (!Number.isFinite(rawPct) || rawPct < 1 || rawPct > 100) {
    return { ok: false, error: 'invalid_discount_pct', coupon: null };
  }
  const discountPct = Math.round(rawPct * 100) / 100;
  const rawDuration = String(input.duration_type || '1_month').trim().toLowerCase();
  const durationType = ADMIN_COUPON_DURATIONS.includes(rawDuration) ? rawDuration : '';
  if (!durationType) return { ok: false, error: 'invalid_duration_type', coupon: null };
  let durationMonths = null;
  if (durationType === 'n_months') {
    const parsedMonths = Math.trunc(Number(input.duration_months));
    if (!Number.isFinite(parsedMonths) || parsedMonths < 1 || parsedMonths > 120) {
      return { ok: false, error: 'invalid_duration_months', coupon: null };
    }
    durationMonths = parsedMonths;
  } else if (durationType === '1_month') {
    durationMonths = 1;
  }
  let maxUses = null;
  if (input.max_uses !== null && input.max_uses !== undefined && String(input.max_uses).trim() !== '') {
    const parsedMax = Math.trunc(Number(input.max_uses));
    if (!Number.isFinite(parsedMax) || parsedMax < 0) {
      return { ok: false, error: 'invalid_max_uses', coupon: null };
    }
    maxUses = parsedMax;
  }
  const expiresAt = typeof input.expires_at === 'string' && input.expires_at.trim()
    ? input.expires_at.trim().slice(0, 40)
    : '';
  return {
    ok: true,
    error: '',
    coupon: {
      code: codeCheck.code,
      kind: 'admin',
      discount_pct: discountPct,
      duration_type: durationType,
      duration_months: durationMonths,
      max_uses: maxUses,
      status: normalizeCouponStatus(input.status || 'active'),
      expires_at: expiresAt,
      note: typeof input.note === 'string' ? input.note.trim().slice(0, 160) : '',
    },
  };
}

export function validateAdminCouponRecord(row, { amount = 0, now = Date.now() } = {}) {
  if (!row || typeof row !== 'object') return { ok: false, valid: false, error: 'coupon_not_found', coupon: null };
  const status = normalizeCouponStatus(row.status);
  if (status !== 'active') return { ok: false, valid: false, error: 'coupon_inactive', coupon: row };
  const expires = Date.parse(row.expires_at || row.valid_until || '');
  if (Number.isFinite(expires) && expires <= now) {
    return { ok: false, valid: false, error: 'coupon_expired', coupon: row };
  }
  const maxUses = row.max_uses === null || row.max_uses === undefined || row.max_uses === ''
    ? null
    : Math.max(Math.trunc(Number(row.max_uses)) || 0, 0);
  const usedCount = Math.max(Math.trunc(Number(row.used_count)) || 0, 0);
  if (maxUses !== null && maxUses <= 0) return { ok: false, valid: false, error: 'coupon_blocked', coupon: row };
  if (maxUses !== null && usedCount >= maxUses) return { ok: false, valid: false, error: 'coupon_exhausted', coupon: row };
  const gross = roundMoney(amount);
  if (!(gross > 0)) return { ok: false, valid: false, error: 'invalid_amount', coupon: row };
  const discount = discountAmount(gross, row.discount_pct);
  return {
    ok: true,
    valid: true,
    error: '',
    coupon: row,
    discount_amount: discount,
    payable_amount: roundMoney(Math.max(gross - discount, 0)),
    remaining_uses: maxUses === null ? null : Math.max(maxUses - usedCount, 0),
  };
}

export default {
  DEFAULT_DISCOUNT_PCT,
  DEFAULT_COMMISSION_PCT,
  ADMIN_COUPON_DURATIONS,
  normalizeCouponCode,
  validateCouponCode,
  normalizeCouponStatus,
  discountAmount,
  payableAmount,
  commissionAmount,
  couponRecordView,
  validateCouponRecord,
  normalizeAdminCouponInput,
  validateAdminCouponRecord,
  influencerTotals,
};
