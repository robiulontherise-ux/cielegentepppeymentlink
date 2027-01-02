// Pure AiCreditObject state machine (no `cloudflare:workers` import, so `node --test`
// drives it directly with a fake storage).
//
// The DO is the single writer for one brand's wallet, which makes `-1` per successful
// reply and `+3000` per ৳200 top-up atomic by construction.

import {
  applyTopup,
  consumeCredit,
  consumeCredits,
  creditView,
  expireCycleIfDue,
  markAlertSent,
  normalizeCreditRecord,
  renewMonthlyCycle,
  CREDIT_REASONS,
} from '../../shared/aiCredits.js';

export const CREDIT_STORAGE_KEY = 'record';

export async function readStoredCredits(storage, brandCode) {
  const raw = await storage.get(CREDIT_STORAGE_KEY);
  return normalizeCreditRecord(raw, brandCode);
}

export async function writeStoredCredits(storage, record) {
  await storage.put(CREDIT_STORAGE_KEY, record);
  return record;
}

/**
 * One request handler for the DO. `op` is the path after `/credits`.
 *
 *   GET  /state       -> current wallet (creates the 3,000 free credits on first read)
 *   POST /consume     -> atomic -1 (refuses at 0 or expired cycle)
 *   POST /consume-n   -> atomic -N for priced actions (Prompt 6 Designer: 35/12)
 *   POST /topup       -> allowlisted credit packs (3k AI / 1k notify / 500 courier)
 *   POST /renew-cycle -> expires stale monthly credits and starts a fresh 30-day cycle
 *   POST /alert       -> records that the once-only alert was sent
 */
export async function handleCreditOp(storage, op, payload = {}, brandCode = '', now = new Date().toISOString()) {
  const code = String(brandCode || payload.brand_unique_code || '').trim();
  const action = String(op || 'state').trim().toLowerCase().replace(/^\/+/, '');
  const current = await readStoredCredits(storage, code);

  if (action === 'state' || action === 'peek') {
    // First read of a brand creates the wallet with the 3,000 free credits.
    const stored = await storage.get(CREDIT_STORAGE_KEY);
    const checked = expireCycleIfDue(current, now);
    if (!stored || (checked.expired && checked.expired_credits > 0)) {
      await writeStoredCredits(storage, checked.record);
    }
    return { status: 200, body: { ok: true, record: checked.record, view: creditView(checked.record, now) } };
  }

  if (action === 'consume') {
    const result = consumeCredit(current, now);
    if (!result.ok) {
      if (result.expired_credits > 0) await writeStoredCredits(storage, result.record);
      return {
        status: 200,
        body: { ok: false, error: result.error || CREDIT_REASONS.INSUFFICIENT, record: result.record, view: creditView(result.record, now) },
      };
    }
    await writeStoredCredits(storage, result.record);
    return { status: 200, body: { ok: true, record: result.record, view: creditView(result.record, now) } };
  }

  if (action === 'consume-n') {
    const result = consumeCredits(current, payload.amount ?? payload.credits_cost, now);
    if (!result.ok) {
      if (result.expired_credits > 0) await writeStoredCredits(storage, result.record);
      return {
        status: 200,
        body: { ok: false, error: result.error || CREDIT_REASONS.INSUFFICIENT, charged: 0, record: result.record, view: creditView(result.record, now) },
      };
    }
    await writeStoredCredits(storage, result.record);
    return { status: 200, body: { ok: true, charged: result.charged, record: result.record, view: creditView(result.record, now) } };
  }

  if (action === 'topup') {
    const result = applyTopup(current, {
      amountBdt: payload.amount_bdt ?? payload.amountBdt,
      credits: payload.credits,
      packId: payload.pack_id ?? payload.packId ?? '',
      now,
    });
    if (!result.ok) {
      return { status: 400, body: { ok: false, error: result.error, record: current, view: creditView(current, now) } };
    }
    await writeStoredCredits(storage, result.record);
    return {
      status: 200,
      body: { ok: true, pack_id: result.pack_id, added_credits: result.added_credits, expired_credits: result.expired_credits || 0, record: result.record, view: creditView(result.record, now) },
    };
  }

  if (action === 'renew-cycle') {
    const result = renewMonthlyCycle(current, {
      includedCredits: payload.included_credits ?? payload.credits,
      days: payload.days,
      now,
    });
    if (!result.ok) {
      return { status: 400, body: { ok: false, error: result.error, record: current, view: creditView(current, now) } };
    }
    await writeStoredCredits(storage, result.record);
    return {
      status: 200,
      body: { ok: true, added_credits: result.added_credits, expired_credits: result.expired_credits || 0, cycle_expires_at: result.cycle_expires_at, record: result.record, view: creditView(result.record, now) },
    };
  }

  if (action === 'alert') {
    const next = markAlertSent(current, payload.reason, now);
    await writeStoredCredits(storage, next);
    return { status: 200, body: { ok: true, record: next, view: creditView(next, now) } };
  }

  return { status: 404, body: { ok: false, error: 'unknown_credit_op' } };
}

export default { CREDIT_STORAGE_KEY, readStoredCredits, writeStoredCredits, handleCreditOp };
