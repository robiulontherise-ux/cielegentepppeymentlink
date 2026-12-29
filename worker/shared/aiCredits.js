// AI Reply Credit Wallet — pure helpers (no Cloudflare imports).
//
// One wallet per brand, owned by the `AiCreditObject` Durable Object
// (`worker/ai-worker/src/credit-object.js`). The DO is the ONLY writer, so a
// `-1` per successful reply and a `+3000` per ৳200 top-up are atomic.
//
//   ai:credits:{brand_unique_code} -> {
//     brand_unique_code, credits, lifetime_used, topups, spent_bdt,
//     alerts: { low, empty, service_disabled },
//     created_at, updated_at
//   }
//
// Rules from the product spec:
//   * every brand starts with 3,000 free reply credits
//   * one successful AI reply costs exactly 1 credit
//   * ৳200 top-up adds exactly 3,000 credits
//   * at `<= 200` credits (once), at `0` (once) or when the service is OFF, the
//     existing 3-tier alert (alertTarget.js) is notified
//   * at `0` credits or service OFF no reply is generated at all

export const FREE_AI_REPLY_CREDITS = 3000;
export const TOPUP_BDT_AMOUNT = 200;
export const TOPUP_CREDITS = 3000;
export const LOW_CREDIT_THRESHOLD = 200;
export const MAX_CREDITS = 100000000;
export const CREDIT_KEY_PREFIX = 'ai:credits:';

export const CREDIT_REASONS = Object.freeze({
  OK: 'ok',
  LOW: 'low',
  EMPTY: 'empty',
  INSUFFICIENT: 'insufficient_credits',
  DISABLED: 'service_disabled',
});

export function creditKey(brandCode) {
  const code = String(brandCode === null || brandCode === undefined ? '' : brandCode).trim();
  return code ? `${CREDIT_KEY_PREFIX}${code}` : '';
}

function int(value, fallback = 0) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) return fallback;
  return Math.min(Math.trunc(numeric), MAX_CREDITS);
}

function iso(value, fallback = '') {
  const text = String(value === null || value === undefined ? '' : value).trim();
  return text.slice(0, 40) || fallback;
}

export function initialCreditRecord(brandCode, now = new Date().toISOString()) {
  return {
    brand_unique_code: String(brandCode || '').trim(),
    credits: FREE_AI_REPLY_CREDITS,
    lifetime_used: 0,
    topups: 0,
    spent_bdt: 0,
    alerts: { low: '', empty: '', service_disabled: '' },
    created_at: now,
    updated_at: now,
  };
}

// Accepts a stored record (or `null`) and always returns the full shape. A record that
// predates the wallet starts with the free 3,000 credits — never with 0.
export function normalizeCreditRecord(raw, brandCode = '', now = new Date().toISOString()) {
  if (!raw || typeof raw !== 'object') return initialCreditRecord(brandCode, now);
  const alerts = raw.alerts && typeof raw.alerts === 'object' ? raw.alerts : {};
  return {
    brand_unique_code: String(raw.brand_unique_code || brandCode || '').trim(),
    credits: int(raw.credits, FREE_AI_REPLY_CREDITS),
    lifetime_used: int(raw.lifetime_used, 0),
    topups: int(raw.topups, 0),
    spent_bdt: int(raw.spent_bdt, 0),
    alerts: {
      low: iso(alerts.low),
      empty: iso(alerts.empty),
      service_disabled: iso(alerts.service_disabled),
    },
    created_at: iso(raw.created_at, now),
    updated_at: iso(raw.updated_at, now),
  };
}

export function creditState(record) {
  const credits = normalizeCreditRecord(record).credits;
  if (credits <= 0) return CREDIT_REASONS.EMPTY;
  if (credits <= LOW_CREDIT_THRESHOLD) return CREDIT_REASONS.LOW;
  return CREDIT_REASONS.OK;
}

export function canReply(record) {
  return normalizeCreditRecord(record).credits > 0;
}

// Atomic `-1`. Returns `{ ok, record, reason }`; a 0-credit wallet never goes negative.
export function consumeCredit(raw, now = new Date().toISOString()) {
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code, now);
  if (record.credits <= 0) {
    return { ok: false, reason: CREDIT_REASONS.INSUFFICIENT, record: { ...record, updated_at: now } };
  }
  const next = {
    ...record,
    credits: record.credits - 1,
    lifetime_used: record.lifetime_used + 1,
    updated_at: now,
  };
  return { ok: true, reason: CREDIT_REASONS.OK, record: next };
}

// Atomic multi-credit consume for priced AI actions (Prompt 6 Designer:
// 35 credits full generation, 12 credits single-block edit). Refuses when the
// balance cannot cover the full cost — never a partial charge, never negative.
export function consumeCredits(raw, amount, now = new Date().toISOString()) {
  const cost = Math.trunc(Number(amount));
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code, now);
  if (!Number.isFinite(cost) || cost <= 0) {
    return { ok: false, error: 'invalid_credit_amount', reason: CREDIT_REASONS.INSUFFICIENT, charged: 0, record };
  }
  if (record.credits < cost) {
    return { ok: false, error: CREDIT_REASONS.INSUFFICIENT, reason: CREDIT_REASONS.INSUFFICIENT, charged: 0, record };
  }
  const next = {
    ...record,
    credits: record.credits - cost,
    lifetime_used: record.lifetime_used + cost,
    updated_at: now,
  };
  return { ok: true, reason: CREDIT_REASONS.OK, charged: cost, record: next };
}

// ৳200 -> +3,000 credits. Any other amount is rejected (`invalid_amount`), so a
// forged/replayed top-up body can never mint an arbitrary balance.
export function applyTopup(raw, { amountBdt = TOPUP_BDT_AMOUNT, credits = TOPUP_CREDITS, now = new Date().toISOString() } = {}) {
  const amount = Number(amountBdt);
  if (!Number.isFinite(amount) || Math.round(amount) !== TOPUP_BDT_AMOUNT) {
    return { ok: false, error: 'invalid_amount', record: normalizeCreditRecord(raw, raw?.brand_unique_code, now) };
  }
  const added = Number(credits);
  if (!Number.isFinite(added) || Math.trunc(added) !== TOPUP_CREDITS) {
    return { ok: false, error: 'invalid_credits', record: normalizeCreditRecord(raw, raw?.brand_unique_code, now) };
  }
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code, now);
  const next = {
    ...record,
    credits: Math.min(record.credits + TOPUP_CREDITS, MAX_CREDITS),
    topups: record.topups + 1,
    spent_bdt: record.spent_bdt + TOPUP_BDT_AMOUNT,
    // A top-up re-arms the low/empty alert for the next dip.
    alerts: { ...record.alerts, low: '', empty: '' },
    updated_at: now,
  };
  return { ok: true, added_credits: TOPUP_CREDITS, record: next };
}

// Which alert (if any) should fire right now. Each reason fires at most once until the
// wallet is topped up again (`markAlertSent` stores the timestamp).
export function alertDecision(raw, { serviceOn = true, now = new Date().toISOString() } = {}) {
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code, now);
  if (serviceOn !== true) {
    return record.alerts.service_disabled
      ? { alert: false, reason: '' }
      : { alert: true, reason: CREDIT_REASONS.DISABLED, record };
  }
  if (record.credits <= 0) {
    return record.alerts.empty
      ? { alert: false, reason: '' }
      : { alert: true, reason: CREDIT_REASONS.EMPTY, record };
  }
  if (record.credits <= LOW_CREDIT_THRESHOLD) {
    return record.alerts.low
      ? { alert: false, reason: '' }
      : { alert: true, reason: CREDIT_REASONS.LOW, record };
  }
  return { alert: false, reason: '', record };
}

export function markAlertSent(raw, reason, now = new Date().toISOString()) {
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code, now);
  const key = reason === CREDIT_REASONS.DISABLED
    ? 'service_disabled'
    : (reason === CREDIT_REASONS.EMPTY ? 'empty' : (reason === CREDIT_REASONS.LOW ? 'low' : ''));
  if (!key) return record;
  return { ...record, alerts: { ...record.alerts, [key]: now }, updated_at: now };
}

// Secret-free view for the dashboard (`GET /api/ai/credits`).
export function creditView(raw) {
  const record = normalizeCreditRecord(raw, raw?.brand_unique_code);
  return {
    brand_unique_code: record.brand_unique_code,
    credits: record.credits,
    free_credits: FREE_AI_REPLY_CREDITS,
    lifetime_used: record.lifetime_used,
    topups: record.topups,
    spent_bdt: record.spent_bdt,
    low_threshold: LOW_CREDIT_THRESHOLD,
    topup_amount_bdt: TOPUP_BDT_AMOUNT,
    topup_credits: TOPUP_CREDITS,
    state: creditState(record),
    can_reply: record.credits > 0,
    updated_at: record.updated_at,
  };
}

// The alert text sent through the existing 3-tier channel (alertTarget.js).
export function creditAlertText({ brandCode = '', brandName = '', credits = 0, reason = '' } = {}) {
  const label = brandName ? `${brandName} (${brandCode})` : brandCode;
  if (reason === CREDIT_REASONS.DISABLED) {
    return `⚠️ AI Reply service OFF — ${label}\nThe AI agent will not answer until the service is switched back ON.`;
  }
  if (reason === CREDIT_REASONS.EMPTY) {
    return `🚫 AI Reply credits finished — ${label}\nCredits: 0. No new AI reply will be sent. Top up ৳${TOPUP_BDT_AMOUNT} to add ${TOPUP_CREDITS} credits.`;
  }
  return `🔔 AI Reply credits low — ${label}\nCredits: ${credits} (threshold ${LOW_CREDIT_THRESHOLD}). Top up ৳${TOPUP_BDT_AMOUNT} to add ${TOPUP_CREDITS} credits.`;
}

export default {
  FREE_AI_REPLY_CREDITS,
  TOPUP_BDT_AMOUNT,
  TOPUP_CREDITS,
  LOW_CREDIT_THRESHOLD,
  CREDIT_KEY_PREFIX,
  CREDIT_REASONS,
  creditKey,
  initialCreditRecord,
  normalizeCreditRecord,
  creditState,
  canReply,
  consumeCredit,
  consumeCredits,
  applyTopup,
  alertDecision,
  markAlertSent,
  creditView,
  creditAlertText,
};
