// Credit wallet helpers used by the AI worker router + queue consumer.
//
// The wallet itself lives in `AiCreditObject` (one DO per brand). This module only
// talks to the binding, and sends the once-only 3-tier alert through the EXISTING
// `worker/shared/alertTarget.js` (alert_telegram_chat_id -> login telegram_chat_id -> email).

import { alertBotToken, resolveAlertTarget, sendTelegramAlert } from '../../shared/alertTarget.js';
import { creditAlertText, creditView, CREDIT_REASONS } from '../../shared/aiCredits.js';
import { readKvJson } from '../../shared/sectionRuntime.js';

export function creditStub(env, brandCode) {
  const namespace = env?.AI_CREDITS_DO;
  const code = String(brandCode || '').trim();
  if (!namespace || typeof namespace.idFromName !== 'function' || !code) return null;
  try {
    return namespace.get(namespace.idFromName(`credits:${code}`));
  } catch {
    return null;
  }
}

async function callStub(stub, path, { method = 'POST', body = null, brandCode = '' } = {}) {
  if (!stub || typeof stub.fetch !== 'function') return null;
  const url = `https://ai-credits${path}?brand=${encodeURIComponent(brandCode)}`;
  const response = await stub.fetch(new Request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
  }));
  const data = await response.json().catch(() => null);
  return data && typeof data === 'object' ? data : null;
}

// Current wallet. `null` means the DO binding is not configured (never a fake balance).
export async function readCredits(env, brandCode) {
  const stub = creditStub(env, brandCode);
  const data = await callStub(stub, '/state', { method: 'GET', brandCode });
  if (!data?.record) return null;
  return { record: data.record, view: data.view || creditView(data.record) };
}

// Atomic `-1`. Returns `{ ok, view, error }`.
export async function consumeReplyCredit(env, brandCode) {
  const stub = creditStub(env, brandCode);
  const data = await callStub(stub, '/consume', { body: { brand_unique_code: brandCode }, brandCode });
  if (!data) return { ok: false, error: 'credits_unavailable', view: null };
  return { ok: data.ok === true, error: data.error || '', view: data.view || null, record: data.record || null };
}

// Atomic multi-credit charge for priced AI actions (Prompt 6 Designer:
// 35 full generation / 12 single-block). Returns `{ ok, charged, view, error }`.
export async function consumeDesignerCredits(env, brandCode, amount) {
  const stub = creditStub(env, brandCode);
  const data = await callStub(stub, '/consume-n', { body: { brand_unique_code: brandCode, amount }, brandCode });
  if (!data) return { ok: false, error: 'credits_unavailable', charged: 0, view: null };
  return { ok: data.ok === true, error: data.error || '', charged: Number(data.charged) || 0, view: data.view || null, record: data.record || null };
}

export async function topupCredits(env, brandCode, { amountBdt, credits } = {}) {
  const stub = creditStub(env, brandCode);
  const data = await callStub(stub, '/topup', {
    body: { brand_unique_code: brandCode, amount_bdt: amountBdt, credits },
    brandCode,
  });
  if (!data) return { ok: false, error: 'credits_unavailable' };
  return { ok: data.ok === true, error: data.error || '', added_credits: data.added_credits || 0, view: data.view || null };
}

export async function markCreditAlert(env, brandCode, reason) {
  const stub = creditStub(env, brandCode);
  await callStub(stub, '/alert', { body: { reason }, brandCode });
}

// Sends the once-only credit / service-OFF alert through the 3-tier target.
export async function notifyCreditAlert(env, { brandCode = '', brandName = '', clientId = '', credits = 0, reason = '' } = {}) {
  if (!reason) return { sent: false, tier: 'none' };
  const contact = (await readKvJson(env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV, `client:${clientId}:contact`, {})) || {};
  const target = resolveAlertTarget(contact, env);
  const text = creditAlertText({ brandCode, brandName, credits, reason });
  let sent = false;

  if (target.channel === 'telegram') {
    const result = await sendTelegramAlert(env, { chatId: target.chat_id, text });
    sent = result.ok === true;
  } else if (target.channel === 'email' && target.email) {
    const email = env?.EMAIL;
    if (email && typeof email.send === 'function') {
      try {
        await email.send({
          to: target.email,
          from: String(env.EMAIL_FROM || 'auth@socialagent.site'),
          subject: reason === CREDIT_REASONS.DISABLED
            ? `AI Reply service OFF — ${brandCode}`
            : (reason === CREDIT_REASONS.EMPTY ? `AI Reply credits finished — ${brandCode}` : `AI Reply credits low — ${brandCode}`),
          text,
        });
        sent = true;
      } catch {
        sent = false;
      }
    }
  }

  if (sent) await markCreditAlert(env, brandCode, reason);
  return { sent, tier: target.tier, channel: target.channel, bot_configured: Boolean(alertBotToken(env)) };
}

export default {
  creditStub,
  readCredits,
  consumeReplyCredit,
  consumeDesignerCredits,
  topupCredits,
  markCreditAlert,
  notifyCreditAlert,
};
