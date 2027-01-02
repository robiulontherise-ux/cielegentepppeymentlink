// KV storage for billingworker payment sessions.
//
// Layout (all in SOCIAL_AGENT_WEBSITE_SERVICE_KV):
//   pay_session:{session_id}              -> full session JSON            (15 min TTL)
//   pay_session_index:invoice:{invoice}   -> session_id                   (15 min TTL)
//   pay_lock:phone:{method}:{phone}       -> { session_id, invoice_no }   (15 min TTL)
//   pay_lock:amount:{method}:{amount}     -> { session_id, invoice_no }   (15 min TTL)
//
// The phone lock is what blocks a second Nagad session while the first is still live.
// The amount lock makes the Rizon / RedotPay unique-cent amount unambiguous.

import {
  PAYMENT_TTL_SECONDS,
  matchEmailToSession,
  matchSmsToSession,
  normalizeSenderPhone,
  normalizeTrxId,
  paymentSessionView,
  sessionIsActive,
} from './payment-core.js';

export function paymentSessionKey(sessionId) {
  return `pay_session:${String(sessionId || '').trim()}`;
}

export function paymentInvoiceIndexKey(invoiceNo) {
  return `pay_session_index:invoice:${String(invoiceNo || '').trim()}`;
}

export function paymentPhoneLockKey(method, phone) {
  const normalized = normalizeSenderPhone(phone) || String(phone || '').trim();
  return `pay_lock:phone:${String(method || '').trim().toLowerCase()}:${normalized}`;
}

export function paymentAmountLockKey(method, amount) {
  const num = Number(amount || 0);
  const formatted = Number.isFinite(num) ? num.toFixed(5) : '0.00000';
  return `pay_lock:amount:${String(method || '').trim().toLowerCase()}:${formatted}`;
}

export async function readPaymentJson(kv, key) {
  if (!kv) return null;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    return typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    return null;
  }
}

export async function writePaymentJson(kv, key, value, ttlSeconds = PAYMENT_TTL_SECONDS) {
  if (!kv || !key) return false;
  try {
    await kv.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
    return true;
  } catch {
    return false;
  }
}

export async function deletePaymentKey(kv, key) {
  if (!kv || !key || typeof kv.delete !== 'function') return false;
  try {
    await kv.delete(key);
    return true;
  } catch {
    return false;
  }
}

async function activeLockedSession(kv, key, now) {
  const lock = await readPaymentJson(kv, key);
  if (!lock?.session_id) return null;
  const session = await readPaymentJson(kv, paymentSessionKey(lock.session_id));
  if (!session || !sessionIsActive(session, now)) return null;
  return session;
}

// Returns `{ ok, session, error, existing }`. `amount_collision` means the caller should
// pick another unique cent value and retry.
export async function startPaymentSession(kv, session, now = Date.now()) {
  if (!kv || !session?.session_id) return { ok: false, error: 'invalid_session' };

  const invoiceLock = await activeLockedSession(kv, paymentInvoiceIndexKey(session.invoice_no), now);
  if (invoiceLock && invoiceLock.session_id !== session.session_id) {
    return { ok: false, error: 'invoice_locked', existing: paymentSessionView(invoiceLock, now) };
  }

  if (session.method === 'nagad') {
    const phoneLock = await activeLockedSession(kv, paymentPhoneLockKey('nagad', session.sender_phone), now);
    if (phoneLock && phoneLock.session_id !== session.session_id) {
      return { ok: false, error: 'phone_locked', existing: paymentSessionView(phoneLock, now) };
    }
  } else {
    const amountLock = await activeLockedSession(kv, paymentAmountLockKey(session.method, session.amount), now);
    if (amountLock && amountLock.session_id !== session.session_id) {
      return { ok: false, error: 'amount_collision' };
    }
  }

  const stored = {
    ...session,
    qr_payload: session.qr_payload || '',
    updated_at: new Date(now).toISOString(),
  };
  const writes = [
    writePaymentJson(kv, paymentSessionKey(stored.session_id), stored),
    writePaymentJson(kv, paymentInvoiceIndexKey(stored.invoice_no), {
      session_id: stored.session_id,
      invoice_no: stored.invoice_no,
    }),
  ];
  if (stored.method === 'nagad') {
    writes.push(writePaymentJson(kv, paymentPhoneLockKey('nagad', stored.sender_phone), {
      session_id: stored.session_id,
      invoice_no: stored.invoice_no,
    }));
  } else {
    writes.push(writePaymentJson(kv, paymentAmountLockKey(stored.method, stored.amount), {
      session_id: stored.session_id,
      invoice_no: stored.invoice_no,
    }));
  }
  const results = await Promise.all(writes);
  if (results.some((entry) => entry !== true)) return { ok: false, error: 'storage_failed' };

  // Optimistic post-write lock verification prevents two concurrent requests that both
  // observed an empty lock from overwriting each other's unique amount or phone slot.
  const lockKey = stored.method === 'nagad'
    ? paymentPhoneLockKey('nagad', stored.sender_phone)
    : paymentAmountLockKey(stored.method, stored.amount);
  const confirmedLock = await readPaymentJson(kv, lockKey);
  if (confirmedLock && confirmedLock.session_id && confirmedLock.session_id !== stored.session_id) {
    await Promise.all([
      deletePaymentKey(kv, paymentSessionKey(stored.session_id)),
      deletePaymentKey(kv, paymentInvoiceIndexKey(stored.invoice_no)),
    ]);
    return {
      ok: false,
      error: stored.method === 'nagad' ? 'phone_locked' : 'amount_collision',
    };
  }
  return { ok: true, session: stored };
}

export async function getPaymentSession(kv, sessionId) {
  return readPaymentJson(kv, paymentSessionKey(sessionId));
}

export async function savePaymentSession(kv, session, ttlSeconds = PAYMENT_TTL_SECONDS) {
  if (!session?.session_id) return false;
  return writePaymentJson(kv, paymentSessionKey(session.session_id), session, ttlSeconds);
}

export async function findPaymentSessionByPhone(kv, method, phone) {
  const lock = await readPaymentJson(kv, paymentPhoneLockKey(method, phone));
  if (!lock?.session_id) return null;
  return getPaymentSession(kv, lock.session_id);
}

export async function findPaymentSessionByAmount(kv, method, amount) {
  const lock = await readPaymentJson(kv, paymentAmountLockKey(method, amount));
  if (!lock?.session_id) return null;
  return getPaymentSession(kv, lock.session_id);
}

export async function releasePaymentSession(kv, session) {
  if (!session) return;
  await Promise.all([
    deletePaymentKey(kv, paymentInvoiceIndexKey(session.invoice_no)),
    session.method === 'nagad'
      ? deletePaymentKey(kv, paymentPhoneLockKey('nagad', session.sender_phone))
      : deletePaymentKey(kv, paymentAmountLockKey(session.method, session.amount)),
  ]);
}

export async function markPaymentSessionPaid(kv, session, { trxId = '', amount = 0, now = Date.now() } = {}) {
  if (!session) return null;
  const paid = {
    ...session,
    status: 'paid',
    paid_at: new Date(now).toISOString(),
    trx_id: String(trxId || '').slice(0, 80),
    paid_amount: Number(amount) || session.amount,
    updated_at: new Date(now).toISOString(),
  };
  await savePaymentSession(kv, paid);
  await releasePaymentSession(kv, paid);
  return paid;
}

// SMS webhook lookup: the phone lock points at the one live Nagad session.
export async function matchSmsPayment(kv, { senderPhone, amount, now = Date.now() } = {}) {
  const session = await findPaymentSessionByPhone(kv, 'nagad', senderPhone);
  if (!session) return { matched: false, reason: 'no_active_session', session: null };
  const result = matchSmsToSession(session, { senderPhone, amount, now });
  return { ...result, session };
}

// Email webhook lookup: the unique amount lock points at the one live Rizon / RedotPay
// session. The domain check is repeated here even though the Email Worker already did it.
export async function matchEmailPayment(kv, { method, from, amount, now = Date.now(), env = {} } = {}) {
  const session = await findPaymentSessionByAmount(kv, method, amount);
  if (!session) return { matched: false, reason: 'no_active_session', session: null };
  const result = matchEmailToSession(session, { from, amount, now, env });
  return { ...result, session };
}

// ---------- Replay-safe backup TrxID verification (fail-closed) ----------

export const VERIFIED_SMS_TTL_SECONDS = 24 * 60 * 60;
export const USED_TRX_TTL_SECONDS = 30 * 24 * 60 * 60;

export function verifiedSmsKey(trxId) {
  const id = normalizeTrxId(trxId);
  return id ? `pay_sms_verified:${id}` : '';
}

export function usedTrxKey(trxId) {
  const id = normalizeTrxId(trxId);
  return id ? `pay_trx_used:${id}` : '';
}

export async function isTrxUsed(kv, trxId) {
  const key = usedTrxKey(trxId);
  if (!kv || !key) return false;
  const existing = await readPaymentJson(kv, key);
  return Boolean(existing);
}

export async function markTrxUsed(kv, trxId, { invoiceNo = '', method = 'nagad', now = Date.now() } = {}) {
  const key = usedTrxKey(trxId);
  if (!kv || !key) return false;
  return writePaymentJson(kv, key, {
    trx_id: normalizeTrxId(trxId),
    invoice_no: String(invoiceNo || '').slice(0, 128),
    method: String(method || '').slice(0, 24),
    used_at: new Date(now).toISOString(),
  }, USED_TRX_TTL_SECONDS);
}

export async function recordIncomingSms(kv, { provider = 'nagad', senderPhone = '', amount = 0, trxId = '', now = Date.now() } = {}) {
  const normalizedTrx = normalizeTrxId(trxId);
  const key = verifiedSmsKey(normalizedTrx);
  if (!kv || !key || !(Number(amount) > 0)) return false;
  if (await isTrxUsed(kv, normalizedTrx)) return false;
  return writePaymentJson(kv, key, {
    provider: String(provider || 'nagad').trim().toLowerCase(),
    sender_phone: normalizeSenderPhone(senderPhone),
    amount: Math.round(Number(amount) * 100) / 100,
    trx_id: normalizedTrx,
    received_at: now,
  }, VERIFIED_SMS_TTL_SECONDS);
}

// Fail-closed backup TrxID lookup: ONLY matches a real HMAC-verified incoming SMS
// stored by the SMS webhook, with exact amount and unused TrxID.
export async function matchBackupTrx(kv, { session, trxId, now = Date.now() } = {}) {
  if (!session || session.method !== 'nagad') return { matched: false, reason: 'wrong_method', sms: null };
  const normalizedTrx = normalizeTrxId(trxId);
  if (!normalizedTrx) return { matched: false, reason: 'invalid_trx_id', sms: null };
  if (await isTrxUsed(kv, normalizedTrx)) return { matched: false, reason: 'trx_already_used', sms: null };
  const sms = await readPaymentJson(kv, verifiedSmsKey(normalizedTrx));
  if (!sms || sms.provider !== 'nagad') return { matched: false, reason: 'trx_not_found', sms: null };
  if (now - Number(sms.received_at || 0) > VERIFIED_SMS_TTL_SECONDS * 1000) {
    return { matched: false, reason: 'trx_expired', sms: null };
  }
  const received = Math.round(Number(sms.amount || 0) * 100);
  const expected = Math.round(Number(session.amount || session.base_amount || 0) * 100);
  if (!(received > 0) || received !== expected) {
    return { matched: false, reason: 'amount_mismatch', sms: null };
  }
  return { matched: true, reason: '', sms };
}
