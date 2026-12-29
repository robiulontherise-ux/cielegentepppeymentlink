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
  markAlertSent,
  normalizeCreditRecord,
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
 *   GET  /state      -> current wallet (creates the 3,000 free credits on first read)
 *   POST /consume    -> atomic -1 (refuses at 0: `insufficient_credits`)
 *   POST /consume-n  -> atomic -N for priced actions (Prompt 6 Designer: 35/12)
 *   POST /topup      -> +3,000 for ৳200 (any other amount is `invalid_amount`)
 *   POST /alert      -> records that the once-only alert was sent
 */
export async function handleCreditOp(storage, op, payload = {}, brandCode = '', now = new Date().toISOString()) {
  const code = String(brandCode || payload.brand_unique_code || '').trim();
  const action = String(op || 'state').trim().toLowerCase().replace(/^\/+/, '');
  const current = await readStoredCredits(storage, code);

  if (action === 'state' || action === 'peek') {
    // First read of a brand creates the wallet with the 3,000 free credits.
    const stored = await storage.get(CREDIT_STORAGE_KEY);
    if (!stored) await writeStoredCredits(storage, current);
    return { status: 200, body: { ok: true, record: current, view: creditView(current) } };
  }

  if (action === 'consume') {
    const result = consumeCredit(current, now);
    if (!result.ok) {
      return {
        status: 200,
        body: { ok: false, error: CREDIT_REASONS.INSUFFICIENT, record: current, view: creditView(current) },
      };
    }
    await writeStoredCredits(storage, result.record);
    return { status: 200, body: { ok: true, record: result.record, view: creditView(result.record) } };
  }

  if (action === 'consume-n') {
    const result = consumeCredits(current, payload.amount ?? payload.credits_cost, now);
    if (!result.ok) {
      return {
        status: 200,
        body: { ok: false, error: result.error || CREDIT_REASONS.INSUFFICIENT, charged: 0, record: current, view: creditView(current) },
      };
    }
    await writeStoredCredits(storage, result.record);
    return { status: 200, body: { ok: true, charged: result.charged, record: result.record, view: creditView(result.record) } };
  }

  if (action === 'topup') {
    const result = applyTopup(current, {
      amountBdt: payload.amount_bdt ?? payload.amountBdt,
      credits: payload.credits,
      now,
    });
    if (!result.ok) {
      return { status: 400, body: { ok: false, error: result.error, record: current, view: creditView(current) } };
    }
    await writeStoredCredits(storage, result.record);
    return {
      status: 200,
      body: { ok: true, added_credits: result.added_credits, record: result.record, view: creditView(result.record) },
    };
  }

  if (action === 'alert') {
    const next = markAlertSent(current, payload.reason, now);
    await writeStoredCredits(storage, next);
    return { status: 200, body: { ok: true, record: next, view: creditView(next) } };
  }

  return { status: 404, body: { ok: false, error: 'unknown_credit_op' } };
}

export default { CREDIT_STORAGE_KEY, readStoredCredits, writeStoredCredits, handleCreditOp };
