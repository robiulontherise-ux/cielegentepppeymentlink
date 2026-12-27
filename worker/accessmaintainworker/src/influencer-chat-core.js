// Pure state machine for the single `InfluencerChatObject` Durable Object.
//
// One object holds every influencer payout thread:
//   threads[influencer_id] = {
//     influencer_id (lowercase email), messages[], payout_history[], updated_at
//   }
//
// Messages are 2-way (`from: 'influencer' | 'admin'`). A payout request is a message
// with `kind: 'payout_request'` plus the influencer's own earnings summary. `Payment
// Done` (Super Admin only) appends to `payout_history` with `paid_at`, `amount` and
// `notes`, and pushes a live status message the influencer sees immediately.
//
// Cross-user IDOR is impossible because the Worker always derives `influencer_id` from
// the verified JWT and passes it as the object's thread key.

export const CHAT_TEXT_MAX = 2000;
export const CHAT_HISTORY_MAX = 300;
export const PAYOUT_HISTORY_MAX = 100;

function text(value, max = 200) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) : '';
}

function money(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return 0;
  return Math.round(parsed * 100) / 100;
}

function int(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export function normalizeInfluencerId(value) {
  const id = text(value, 200).toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) ? id : '';
}

export function emptyChatState() {
  return { version: 1, threads: {}, counter: 0 };
}

export function normalizeMessage(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const id = text(source.id, 80);
  if (!id) return null;
  return {
    id,
    from: source.from === 'admin' ? 'admin' : 'influencer',
    kind: ['message', 'payout_request', 'payout_status'].includes(String(source.kind || ''))
      ? String(source.kind)
      : 'message',
    text: text(source.text, CHAT_TEXT_MAX),
    at: text(source.at, 40),
    by_email: text(source.by_email, 200),
    summary: source.summary && typeof source.summary === 'object'
      ? {
        currency: text(source.summary.currency, 8) || 'BDT',
        commission_earned: money(source.summary.commission_earned),
        net_sales: money(source.summary.net_sales),
        buyers: int(source.summary.buyers, 0),
        nsave: text(source.summary.nsave, 200),
        usdt: text(source.summary.usdt, 200),
        mfs: text(source.summary.mfs, 200),
      }
      : null,
  };
}

export function normalizeThread(raw, influencerId = '') {
  const source = raw && typeof raw === 'object' ? raw : {};
  const id = normalizeInfluencerId(source.influencer_id || influencerId);
  const messages = (Array.isArray(source.messages) ? source.messages : [])
    .map((entry) => normalizeMessage(entry))
    .filter(Boolean)
    .slice(-CHAT_HISTORY_MAX);
  const payoutHistory = (Array.isArray(source.payout_history) ? source.payout_history : [])
    .map((entry) => ({
      id: text(entry?.id, 80),
      amount: money(entry?.amount),
      currency: text(entry?.currency, 8) || 'BDT',
      paid_at: text(entry?.paid_at, 40),
      notes: text(entry?.notes, 500),
      by_email: text(entry?.by_email, 200),
    }))
    .filter((entry) => entry.id)
    .slice(-PAYOUT_HISTORY_MAX);
  return {
    influencer_id: id,
    messages,
    payout_history: payoutHistory,
    updated_at: text(source.updated_at, 40),
  };
}

export function normalizeChatState(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const threads = {};
  for (const [key, entry] of Object.entries(source.threads && typeof source.threads === 'object' ? source.threads : {})) {
    const id = normalizeInfluencerId(key);
    if (!id) continue;
    threads[id] = normalizeThread(entry, id);
  }
  return { version: 1, threads, counter: int(source.counter, 0) };
}

function nextId(prefix, counter, now) {
  return `${prefix}-${now.toString(36).toUpperCase()}-${String(counter).padStart(3, '0')}`;
}


export function appendMessage(state, {
  influencerId,
  from = 'influencer',
  kind = 'message',
  body = '',
  summary = null,
  byEmail = '',
  now = Date.now(),
} = {}) {
  const normalized = normalizeChatState(state);
  const id = normalizeInfluencerId(influencerId);
  if (!id) return { ok: false, error: 'invalid_influencer_id', state: normalized };
  const message = text(body, CHAT_TEXT_MAX);
  const wantsPayout = kind === 'payout_request';
  if (!message && !wantsPayout && !summary) {
    return { ok: false, error: 'empty_message', state: normalized };
  }
  const counter = normalized.counter + 1;
  const thread = normalizeThread(normalized.threads[id], id);
  const entry = normalizeMessage({
    id: nextId('MSG', counter, now),
    from,
    kind: wantsPayout ? 'payout_request' : (kind === 'payout_status' ? 'payout_status' : 'message'),
    text: message || (wantsPayout ? 'Payout request' : ''),
    at: new Date(now).toISOString(),
    by_email: byEmail,
    summary,
  });
  thread.messages = [...thread.messages, entry].slice(-CHAT_HISTORY_MAX);
  thread.updated_at = entry.at;
  normalized.counter = counter;
  normalized.threads[id] = thread;
  return { ok: true, state: normalized, thread, message: entry };
}

export function markPaymentDone(state, {
  influencerId,
  amount = 0,
  currency = 'BDT',
  notes = '',
  byEmail = '',
  now = Date.now(),
} = {}) {
  const normalized = normalizeChatState(state);
  const id = normalizeInfluencerId(influencerId);
  if (!id) return { ok: false, error: 'invalid_influencer_id', state: normalized };
  const paid = money(amount);
  if (!paid) return { ok: false, error: 'invalid_amount', state: normalized };
  const counter = normalized.counter + 1;
  const thread = normalizeThread(normalized.threads[id], id);
  const stamp = new Date(now).toISOString();
  const record = {
    id: nextId('PAY', counter, now),
    amount: paid,
    currency: text(currency, 8).toUpperCase() || 'BDT',
    paid_at: stamp,
    notes: text(notes, 500),
    by_email: text(byEmail, 200),
  };
  thread.payout_history = [...thread.payout_history, record].slice(-PAYOUT_HISTORY_MAX);
  const statusMessage = normalizeMessage({
    id: nextId('MSG', counter, now),
    from: 'admin',
    kind: 'payout_status',
    text: `Payment Done — ${record.currency} ${record.amount.toFixed(2)}${record.notes ? ` · ${record.notes}` : ''}`,
    at: stamp,
    by_email: record.by_email,
  });
  thread.messages = [...thread.messages, statusMessage].slice(-CHAT_HISTORY_MAX);
  thread.updated_at = stamp;
  normalized.counter = counter;
  normalized.threads[id] = thread;
  return { ok: true, state: normalized, thread, payout: record, message: statusMessage };
}

export function readThread(state, influencerId, { limit = 100 } = {}) {
  const normalized = normalizeChatState(state);
  const id = normalizeInfluencerId(influencerId);
  if (!id) return null;
  const thread = normalizeThread(normalized.threads[id], id);
  const max = Math.min(Math.max(int(limit, 100), 1), CHAT_HISTORY_MAX);
  return { ...thread, messages: thread.messages.slice(-max) };
}

export function listThreads(state, { limit = 100 } = {}) {
  const normalized = normalizeChatState(state);
  const max = Math.min(Math.max(int(limit, 100), 1), 500);
  return Object.values(normalized.threads)
    .filter((thread) => thread.messages.length > 0)
    .sort((a, b) => Date.parse(b.updated_at || 0) - Date.parse(a.updated_at || 0))
    .slice(0, max)
    .map((thread) => ({
      influencer_id: thread.influencer_id,
      updated_at: thread.updated_at,
      last_message: thread.messages[thread.messages.length - 1] || null,
      message_count: thread.messages.length,
      payout_history: thread.payout_history,
    }));
}

// Payout summary message sent by the influencer's `Request Payout` button.
export function payoutSummaryText(summary = {}) {
  const currency = text(summary.currency, 8) || 'BDT';
  const earned = money(summary.commission_earned);
  const lines = [
    `Payout request — ${currency} ${earned.toFixed(2)}`,
    `Net sales: ${currency} ${money(summary.net_sales).toFixed(2)} · Buyers: ${int(summary.buyers, 0)}`,
  ];
  if (text(summary.nsave, 200)) lines.push(`nSave: ${text(summary.nsave, 200)}`);
  if (text(summary.usdt, 200)) lines.push(`USDT: ${text(summary.usdt, 200)}`);
  if (text(summary.mfs, 200)) lines.push(`MFS: ${text(summary.mfs, 200)}`);
  return lines.join('\n');
}

export default {
  CHAT_TEXT_MAX,
  CHAT_HISTORY_MAX,
  PAYOUT_HISTORY_MAX,
  normalizeInfluencerId,
  emptyChatState,
  normalizeChatState,
  normalizeThread,
  normalizeMessage,
  appendMessage,
  markPaymentDone,
  readThread,
  listThreads,
  payoutSummaryText,
};
