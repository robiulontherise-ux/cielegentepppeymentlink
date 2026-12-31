// socialagent-ai-worker — route: socialagent.site/api/ai/*
//
//   GET  /health (also /api/ai/health)
//        -> { ok: true, service: "socialagent-ai-worker", ai: true, queue: true, neon: false }
//   GET  /api/ai/credits?brand=            JWT + tenant check (403 for another client)
//   POST /internal/ai/credits/topup        HMAC-signed: ৳200 -> +3,000 credits
//   POST /internal/ai/credits/status       HMAC-signed: read-only wallet view
//   POST /internal/ai/social/ingest        HMAC-signed: 200 + Queue push (Messenger/IG/WA/TG)
//   POST /internal/ai/web/message          HMAC-signed fast path (No-Code + custom site)
//   POST /internal/ai/web/voice            HMAC-signed fast path (Whisper -> text pipeline)
//
// Storage is 100% Cloudflare: BRAND_KV, SOCIAL_AGENT_WEBSITE_SERVICE_KV, the
// `AiCreditObject` Durable Object, Workers AI and the `social-agent-ai-queue` Queue.
// No Neon, no Supabase. `src/index.js` has no `cloudflare:workers` import, so the whole
// router runs under `node --test`.

import { normalizeBrandCode, readBrandRecord } from '../../shared/brandStore.js';
import { alertDecision, CREDIT_REASONS } from '../../shared/aiCredits.js';
import { readAiSignatureHeaders, signedAiHeaders, verifyAiRequest } from '../../shared/aiSignature.js';
import {
  jsonError,
  jsonResponse,
  readKvJson,
  requireSectionAuth,
} from '../../shared/sectionRuntime.js';
import { consumeReplyCredit, notifyCreditAlert, readCredits, topupCredits } from './credits.js';
import { AiQueueRetryError, generateAiReply, transcribeVoice } from './engine.js';
import { composeSocialText, normalizeChannel, readSocialAgentConfig, sendSocialReply } from './social-send.js';
import { appendSocialChatTurns, readSocialChatHistory } from './social-chat-store.js';
import {
  AI_DLQ,
  AI_TEXT_QUEUES,
  AI_VOICE_QUEUES,
  buildTranscriptJob,
  buildVoiceJob,
  invalidateBrandCache,
  isVoiceJob,
  isVoiceQueue,
  isTextQueue,
  selectQueue,
  readCachedReply,
  writeCachedReply,
} from '../../shared/aiQueues.js';

export const SERVICE_NAME = 'socialagent-ai-worker';
export const REPLY_STORE_PREFIX = 'ai:reply:';
export const REPLY_STORE_TTL_SECONDS = 3600;
const MAX_BODY_BYTES = 8 * 1024 * 1024; // voice notes are base64, so allow a few MB

function normalizePath(pathname) {
  const raw = String(pathname || '/').replace(/\/+$/, '') || '/';
  if (raw.startsWith('/api/ai/')) return raw.slice('/api/ai'.length);
  if (raw === '/api/ai') return '/';
  return raw;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('origin') || '';
  const allowed = String(env?.ALLOWED_ORIGINS || '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!origin || !allowed.includes(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': 'authorization,content-type,x-requested-with,x-ai-action,x-ai-brand,x-ai-timestamp,x-ai-signature',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    vary: 'Origin',
  };
}

function withCors(response, request, env) {
  const headers = corsHeaders(request, env);
  if (!Object.keys(headers).length) return response;
  const merged = new Headers(response.headers);
  for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  return new Response(response.body, { status: response.status, headers: merged });
}

// Verifies the HMAC block and returns the parsed JSON body. Unsigned / stale / wrong
// action is always a 401 — never a bypass.
//
// Two secrets are accepted:
//   1. the platform HMAC_SECRET (apiworker / checkoutworker / custom-web-ai-worker), and
//   2. the per-brand `webagent:proxy:{brand}` secret issued to that brand's No-Code
//      Client Worker (`AI_PROXY_SECRET`), so the global secret never reaches a per-site
//      Worker.
async function verifyWithProxySecret(env, headers, raw) {
  const brand = String(headers.brand || '').trim();
  if (!brand) return { ok: false, error: 'invalid_signature' };
  const record = await readKvJson(env?.BRAND_KV, `webagent:proxy:${brand}`, null);
  const secret = String(record?.secret || '');
  if (secret.length < 32) return { ok: false, error: 'invalid_signature' };
  return verifyAiRequest(secret, { ...headers, body: raw });
}

async function readSignedBody(request, env, expectedAction) {
  const raw = await request.text().catch(() => '');
  if (raw.length > MAX_BODY_BYTES) {
    return { ok: false, response: jsonError(413, 'payload_too_large', 'The body is too large.') };
  }
  const headers = readAiSignatureHeaders(request);
  if (!headers.signature || headers.action !== expectedAction) {
    return { ok: false, response: jsonError(401, 'invalid_signature', 'A valid HMAC signature is required.') };
  }
  let verified = await verifyAiRequest(env?.HMAC_SECRET, { ...headers, body: raw });
  if (!verified.ok) verified = await verifyWithProxySecret(env, headers, raw);
  if (!verified.ok) {
    return { ok: false, response: jsonError(401, verified.error || 'invalid_signature', 'A valid HMAC signature is required.') };
  }
  let value = {};
  if (raw) {
    try {
      value = JSON.parse(raw);
    } catch {
      return { ok: false, response: jsonError(400, 'invalid_json', 'The request body is not valid JSON.') };
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, response: jsonError(400, 'invalid_json', 'The request body must be a JSON object.') };
  }
  return { ok: true, value };
}

// Resolves `{ code, brand, clientId, brandId, name, hostname }` from a brand code or a
// client/brand pair. An unknown brand is `null` (the caller answers 404).
export async function resolveBrandContext(env, { brand = '', clientId = '', brandId = '' } = {}) {
  const owner = String(clientId || '').trim();
  const id = String(brandId || '').trim();
  let code = normalizeBrandCode(brand);
  if (!code && owner && id) {
    const record = await readKvJson(env?.BRAND_KV, `brand:${owner}:${id}`, null);
    code = normalizeBrandCode(record?.brand_unique_code || record?.brand_code || '');
  }
  if (!code) return null;
  const brandRecord = await readBrandRecord(env, code);
  const raw = brandRecord.raw && typeof brandRecord.raw === 'object' ? brandRecord.raw : {};
  return {
    code: brandRecord.brandUniqueCode || code,
    brand: brandRecord,
    clientId: String(brandRecord.clientId || owner || raw.client_id || '').trim(),
    brandId: String(id || raw.brand_id || raw.id || '').trim(),
    name: String(brandRecord.name || raw.brand_name || raw.site_name || '').trim(),
    hostname: String(brandRecord.hostname || '').trim(),
    serviceOn: brandRecord.registered === true && brandRecord.status !== 'off',
    whatsappSocialAgentEnabled: raw.whatsapp_social_agent_enabled !== false && brandRecord.whatsapp_social_agent_enabled !== false,
  };
}

async function maybeAlert(env, context, record, serviceOn) {
  const decision = alertDecision(record, { serviceOn });
  if (!decision.alert) return null;
  return notifyCreditAlert(env, {
    brandCode: context.code,
    brandName: context.name,
    clientId: context.clientId,
    credits: record?.credits || 0,
    reason: decision.reason,
  });
}

// ---------------------------------------------------------------------------
// Reply pipeline (service ON + credits > 0 -> AI -> atomic -1 -> alert)
// ---------------------------------------------------------------------------

export async function replyForBrand(env, context, { text = '', channel = 'web', history = [], config = null, chatId = '' } = {}) {
  if (!context.serviceOn) {
    const wallet = await readCredits(env, context.code);
    await maybeAlert(env, context, wallet?.record || null, false);
    return { ok: false, status: 200, error: CREDIT_REASONS.DISABLED };
  }
  const normalizedChannel = normalizeChannel(channel);
  const whatsappOptedOut =
    context.whatsappSocialAgentEnabled === false
    || context.brand?.whatsapp_social_agent_enabled === false
    || context.brand?.raw?.whatsapp_social_agent_enabled === false;
  if (normalizedChannel === 'whatsapp_baileys' && whatsappOptedOut) {
    return { ok: false, status: 200, skipped: true, reason: 'whatsapp_social_agent_disabled', error: 'whatsapp_social_agent_disabled' };
  }

  const wallet = await readCredits(env, context.code);
  if (!wallet) return { ok: false, status: 503, error: 'credits_unavailable' };
  if (wallet.view.credits <= 0) {
    await maybeAlert(env, context, wallet.record, true);
    return { ok: false, status: 200, error: CREDIT_REASONS.INSUFFICIENT, credits: wallet.view };
  }

  const agentDoc = config || (context.clientId && context.brandId
    ? await readKvJson(
      env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
      `section:site:${context.clientId.toLowerCase()}:${context.brandId}:agent_web`,
      null,
    )
    : null);
  const agent = agentDoc && typeof agentDoc.config === 'object' ? agentDoc.config : {};

  const result = await generateAiReply(env, {
    brandCode: context.code,
    brandName: context.name,
    hostname: context.hostname,
    clientId: context.clientId,
    brandId: context.brandId,
    text,
    channel,
    chatId,
    history,
    agentName: String(agent.agentName || agent.name || '').trim(),
    extraPrompt: String(agent.agentPrompt || '').trim(),
    language: String(agent.language || '').trim(),
  });

  // A successful reply costs exactly 1 credit. If the wallet raced to 0 the reply is
  // withheld (never a free reply past the balance).
  const consumed = await consumeReplyCredit(env, context.code);
  if (!consumed.ok) {
    return { ok: false, status: 200, error: CREDIT_REASONS.INSUFFICIENT, credits: consumed.view };
  }
  await maybeAlert(env, context, consumed.record, true);

  return { ok: true, status: 200, ...result, credits: consumed.view };
}

export async function storeReply(env, { brandCode = '', conversationId = '', payload = null } = {}) {
  const kv = env?.BRAND_KV;
  const code = String(brandCode || '').trim();
  const id = String(conversationId || 'default').replace(/[^A-Za-z0-9_.:@-]/g, '').slice(0, 120);
  if (!kv || typeof kv.put !== 'function' || !code || !id) return false;
  try {
    await kv.put(`${REPLY_STORE_PREFIX}${code}:${id}`, JSON.stringify(payload || {}), {
      expirationTtl: REPLY_STORE_TTL_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

function base64ToBytes(value) {
  const raw = String(value || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!raw) return new Uint8Array(0);
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return new Uint8Array(0);
  }
}

export const MAX_VOICE_BYTES = 2 * 1024 * 1024;
export const VOICE_TOO_LARGE_NOTICE = 'Sorry, that voice note is too large (max 2 MB). Please send a text message or a shorter voice note. / ভয়েস নোটটি বড় হয়ে গেছে, অনুগ্রহ করে টেক্সট বা ছোট ভয়েস নোট পাঠান।';

// Decoded-size estimate for base64 audio WITHOUT decoding: floor(len*3/4) - padding.
// Used to reject >2 MiB voice notes before any Whisper call (never silently slice).
export function decodedBase64Bytes(value) {
  const raw = String(value || '').replace(/^data:[^,]*,/, '').replace(/\s+/g, '');
  if (!raw) return 0;
  const padding = (raw.match(/=+$/) || [''])[0].length;
  return Math.max(0, Math.floor(raw.length * 3 / 4) - padding);
}

// No-Code guest history dispatch. ONLY when the caller explicitly sends
// `store_guest_history === true` with a non-empty guest_session_id (the No-Code
// client's handleAgentProxy does; the Custom widget never does, so its turns are
// written exactly once by custom-web-ai-worker — no double-writes). The turn is
// text/transcript + reply ONLY (raw audio is never sent), HMAC-signed, and fired
// via ctx.waitUntil so a history failure can never block or fail the AI reply.
export const GUEST_HISTORY_ACTION = 'guest_history';

export async function dispatchGuestHistory(env, { brandCode = '', guestSessionId = '', userText = '', transcript = '', assistantText = '' } = {}) {
  const target = env?.CUSTOM_WEB_AI_WORKER;
  const brand = String(brandCode || '').trim();
  const session = String(guestSessionId || '').trim();
  if (!target || typeof target.fetch !== 'function' || !brand || !session) return { ok: false, skipped: true };
  const secret = String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
  if (secret.length < 32) return { ok: false, skipped: true, error: 'hmac_secret_missing' };
  const body = JSON.stringify({
    brand_code: brand,
    guest_session_id: session,
    user_text: String(userText || '').trim().slice(0, 2000),
    transcript: String(transcript || '').trim().slice(0, 2000),
    assistant_text: String(assistantText || '').trim().slice(0, 2000),
  });
  try {
    const headers = await signedAiHeaders(secret, { action: GUEST_HISTORY_ACTION, brand, body });
    const response = await target.fetch(new Request('https://custom-web-ai-worker/internal/web-chat-history', {
      method: 'POST',
      headers,
      body,
    }));
    return { ok: response.ok, status: response.status };
  } catch {
    return { ok: false };
  }
}

function maybeStoreGuestHistory(ctx, env, body, turn) {
  if (body?.store_guest_history !== true) return;
  const guestSessionId = String(body?.guest_session_id || '').trim();
  if (!guestSessionId) return;
  const task = dispatchGuestHistory(env, { guestSessionId, ...turn }).catch(() => null);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
}

// One Queue message -> one reply. Throwing (AiQueueRetryError) makes the Queue retry,
// then the dead-letter queue after `max_retries`.
export async function processJob(env, job = {}) {
  const type = String(job.type || 'social').toLowerCase();
  const channel = normalizeChannel(job.channel);
  const senderId = String(job.sender_id || job.conversation_id || '').slice(0, 120);
  const context = await resolveBrandContext(env, {
    brand: job.brand,
    clientId: job.client_id,
    brandId: job.brand_id,
  });
  if (!context) return { ok: false, skipped: true, error: 'unknown_brand' };

  // Voice-note safety guard: a >2 MB audio file is never handed to Whisper. The customer
  // gets a polite text asking for a text message or a shorter voice note.
  if (job.audio_base64) {
    const audioBytes = base64ToBytes(job.audio_base64).byteLength;
    if (audioBytes > MAX_VOICE_BYTES) {
      if (type === 'social' && senderId) {
        await sendSocialReply(env, {
          channel,
          recipient: senderId,
          text: VOICE_TOO_LARGE_NOTICE,
          brandCode: context.code,
        }).catch(() => null);
      }
      return { ok: false, skipped: true, error: 'voice_too_large', bytes: audioBytes };
    }
  }

  let text = String(job.text || '').trim();
  let transcript = '';
  if (type === 'voice' || job.audio_base64) {
    const transcription = await transcribeVoice(env, base64ToBytes(job.audio_base64));
    if (!transcription.ok) throw new AiQueueRetryError(transcription.error || 'transcription_failed');
    transcript = transcription.text;
    text = transcription.text;
  }
  if (!text) return { ok: false, skipped: true, error: 'empty_message' };

  // Server-side chat history (sharded SQLite DO): the last 10 turns for this exact
  // (brand, platform, chat_id) thread. A stored history wins over whatever the caller sent.
  const storedHistory = type === 'social' && senderId
    ? await readSocialChatHistory(env, { brandCode: context.code, platform: channel, chatId: senderId, limit: 10 })
    : [];
  const history = storedHistory.length ? storedHistory : job.history;

  // Brand-scoped KV cache (5-15 min): a common question answers in <50ms and does NOT
  // consume a second credit. A product/config update bumps the cache version.
  let result = await readCachedReply(env, { brandCode: context.code, text, channel });
  if (result) {
    result = { ...result, ok: true, cache: 'hit' };
  } else {
    result = await replyForBrand(env, context, {
      text,
      channel,
      history,
      chatId: senderId,
    });
    if (!result.ok) return { ok: false, error: result.error, credits: result.credits || null };
    await writeCachedReply(env, {
      brandCode: context.code,
      text,
      channel,
      payload: result,
    });
    result = { ...result, cache: 'miss' };
  }

  // Persist BOTH turns right after the AI responds (trim-on-write keeps 10 per thread).
  if (type === 'social' && senderId) {
    await appendSocialChatTurns(env, {
      brandCode: context.code,
      platform: channel,
      chatId: senderId,
      userText: text,
      replyText: result.reply,
    });
  }

  const conversationId = String(job.conversation_id || job.sender_id || 'default');
  await storeReply(env, {
    brandCode: context.code,
    conversationId,
    payload: {
      reply: result.reply,
      products: result.products,
      language: result.language,
      channel: result.channel,
      model: result.model,
      transcript,
      created_at: new Date().toISOString(),
    },
  });

  let delivery = null;
  if (type === 'social' && job.sender_id) {
    const socialConfig = await readSocialAgentConfig(env, { clientId: context.clientId, brandId: context.brandId });
    delivery = await sendSocialReply(env, {
      channel: result.channel,
      recipient: job.sender_id,
      text: composeSocialText(result),
      config: socialConfig,
      brandCode: context.code,
    });
  }

  return {
    ok: true,
    reply: result.reply,
    products: result.products,
    credits: result.credits,
    cache: result.cache || 'miss',
    delivery,
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

async function handleHealth(env = {}) {
  // `hmac_secret` is reported as a boolean (never the value): the platform hops
  // (apiworker / checkoutworker / custom-web-ai-worker) sign with HMAC_SECRET, so a
  // missing secret is a real outage and must be visible in /health.
  const hmac = String(env?.HMAC_SECRET || env?.hmac_secret || '').trim();
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    ai: true,
    queue: true,
    neon: false,
    storage: 'kv+durable-objects+queues',
    hmac_secret: hmac.length >= 32,
    brand_proxy_secret: 'kv webagent:proxy:{brand}',
    // Sharded Social chat history DO: 8 fixed shards per brand, 10-message thread trim.
    social_chat_store: Boolean(env?.SOCIAL_CHAT_STORE),
    queues: {
      voice: AI_VOICE_QUEUES,
      text: AI_TEXT_QUEUES,
      dlq: AI_DLQ,
    },
    cache: { scope: 'brand', ttl_seconds: 600, invalidate: 'POST /internal/ai/cache/invalidate' },
    models: {
      primary: '@cf/google/gemma-4-26b-a4b-it',
      fallback: '@cf/meta/llama-3.1-8b-instruct-fast',
      whisper: '@cf/openai/whisper-large-v3-turbo',
    },
    time: new Date().toISOString(),
  });
}

// GET /api/ai/credits?brand=<brand_unique_code> — JWT + tenant check.
async function handleCreditsRead(request, env) {
  const auth = await requireSectionAuth(request, env, { write: false, clientScoped: true });
  if (!auth.ok) return auth.response;
  const url = new URL(request.url);
  const context = await resolveBrandContext(env, {
    brand: url.searchParams.get('brand') || url.searchParams.get('brand_unique_code') || '',
    brandId: url.searchParams.get('brand_id') || '',
    clientId: auth.clientId,
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  if (context.clientId && context.clientId !== auth.clientId) {
    return jsonError(403, 'cross_tenant_denied', 'This brand belongs to another client.');
  }
  const wallet = await readCredits(env, context.code);
  if (!wallet) return jsonError(503, 'credits_unavailable', 'The AI credit wallet is not configured.');
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: context.code,
    brand_name: context.name,
    service_on: context.serviceOn,
    credits: wallet.view,
  });
}

// POST /internal/ai/credits/topup — HMAC-signed, ৳200 -> +3,000 credits.
async function handleTopup(request, env) {
  const signed = await readSignedBody(request, env, 'credits_topup');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  const result = await topupCredits(env, context.code, {
    amountBdt: body.amount_bdt ?? body.amount ?? 200,
    credits: body.credits,
  });
  if (!result.ok) {
    const status = result.error === 'credits_unavailable' ? 503 : 400;
    return jsonError(status, result.error || 'topup_failed', 'The top-up could not be applied.');
  }
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: context.code,
    added_credits: result.added_credits,
    credits: result.view,
  });
}

// POST /internal/ai/credits/status — HMAC-signed read-only wallet probe (client workers).
async function handleCreditsStatus(request, env) {
  const signed = await readSignedBody(request, env, 'credits_status');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  const wallet = await readCredits(env, context.code);
  if (!wallet) return jsonError(503, 'credits_unavailable', 'The AI credit wallet is not configured.');
  return jsonResponse({
    ok: true,
    service: SERVICE_NAME,
    brand_unique_code: context.code,
    service_on: context.serviceOn,
    credits: wallet.view,
  });
}

// Splits a batch: audio -> ai-voice-queue (Whisper), text -> ai-text-queue.
// `env.AI_QUEUE` is the text producer binding; `env.AI_VOICE_QUEUE` is the voice one.
export async function enqueueJobs(env, jobs = []) {
  const voice = jobs.filter((job) => isVoiceJob(job)).map((job) => buildVoiceJob(job));
  const text = jobs.filter((job) => !isVoiceJob(job));
  const sendSharded = async (list, kind) => {
    if (!list.length) return 0;
    const groups = new Map();
    for (const body of list) {
      const queue = selectQueue(env, body, kind);
      if (!queue) throw new Error('queue_unavailable');
      const current = groups.get(queue) || [];
      current.push(body);
      groups.set(queue, current);
    }
    for (const [queue, bodies] of groups) {
      if (typeof queue.sendBatch === 'function') await queue.sendBatch(bodies.map((body) => ({ body })));
      else if (typeof queue.send === 'function') await Promise.all(bodies.map((body) => queue.send(body)));
      else throw new Error('queue_unavailable');
    }
    return list.length;
  };
  const queuedVoice = await sendSharded(voice, 'voice');
  const queuedText = await sendSharded(text, 'text');
  return { voice: queuedVoice, text: queuedText, total: queuedVoice + queuedText };
}

// POST /internal/ai/social/ingest — 200 OK immediately, then the Queue does the work.
async function handleSocialIngest(request, env) {
  const signed = await readSignedBody(request, env, 'social_ingest');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');

  const channel = normalizeChannel(body.channel);
  if (channel === 'whatsapp_baileys' && context.whatsappSocialAgentEnabled === false) {
    return jsonResponse({
      ok: true,
      service: SERVICE_NAME,
      queued: 0,
      skipped: true,
      reason: 'whatsapp_social_agent_disabled',
      channel,
    }, 200);
  }

  if (!selectQueue(env, { brand: context.code, sender_id: body.sender_id || body.conversation_id || '' }, 'text')
    && !selectQueue(env, { brand: context.code, sender_id: body.sender_id || body.conversation_id || '' }, 'voice')) {
    return jsonError(503, 'queue_unavailable', 'The AI queue is not configured.');
  }

  const rawMessages = Array.isArray(body.messages) ? body.messages.slice(0, 25) : [body];
  const jobs = [];
  for (const entry of rawMessages) {
    if (!entry || typeof entry !== 'object') continue;
    const text = String(entry.text || '').trim();
    const audio = String(entry.audio_base64 || '').trim();
    if (!text && !audio) continue;
    // Decoded >2 MiB voice is rejected cleanly here (skipped, never silently
    // truncated): slicing base64 would corrupt the audio and still bill Whisper.
    if (audio && decodedBase64Bytes(audio) > MAX_VOICE_BYTES) continue;
    jobs.push({
      type: audio ? 'voice' : 'social',
      brand: context.code,
      client_id: context.clientId,
      brand_id: context.brandId,
      channel,
      text: text.slice(0, 4000),
      audio_base64: audio || '',
      sender_id: String(entry.sender_id || entry.from || '').slice(0, 120),
      conversation_id: String(entry.conversation_id || entry.thread_id || entry.sender_id || '').slice(0, 120),
      history: Array.isArray(entry.history) ? entry.history.slice(-8) : [],
      received_at: new Date().toISOString(),
    });
  }
  if (!jobs.length) return jsonResponse({ ok: true, service: SERVICE_NAME, queued: 0 });

  try {
    const queued = await enqueueJobs(env, jobs);
    // 200 immediately: Whisper / Gemma run in the consumer, never in this request.
    return jsonResponse({ ok: true, service: SERVICE_NAME, queued: queued.total, voice_queued: queued.voice, text_queued: queued.text, channel }, 200);
  } catch {
    return jsonError(503, 'queue_unavailable', 'The AI queue rejected the job.');
  }
}

function replyError(error, context) {
  const reason = String(error?.reason || error?.message || 'ai_error').slice(0, 120);
  const status = error instanceof AiQueueRetryError ? 503 : 502;
  return jsonResponse({
    ok: false,
    service: SERVICE_NAME,
    brand_unique_code: context?.code || '',
    error: reason,
  }, status);
}

// POST /internal/ai/web/message — fast path (1-2s) used by the No-Code / custom site.
async function handleWebMessage(request, env, ctx) {
  const signed = await readSignedBody(request, env, 'web_message');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  const text = String(body.text || '').trim();
  const cached = await readCachedReply(env, { brandCode: context.code, text, channel: 'web' });
  if (cached) {
    maybeStoreGuestHistory(ctx, env, body, { brandCode: context.code, userText: text, assistantText: cached.reply || '' });
    return jsonResponse({
      ok: true,
      service: SERVICE_NAME,
      brand_unique_code: context.code,
      reply: cached.reply,
      products: cached.products,
      language: cached.language,
      model: cached.model,
      cache: 'hit',
      credits: null,
    });
  }
  try {
    const result = await replyForBrand(env, context, {
      text,
      channel: 'web',
      history: body.history,
    });
    if (!result.ok) {
      return jsonResponse({
        ok: false,
        service: SERVICE_NAME,
        brand_unique_code: context.code,
        error: result.error,
        credits: result.credits || null,
      }, result.status || 200);
    }
    await writeCachedReply(env, { brandCode: context.code, text, channel: 'web', payload: result });
    maybeStoreGuestHistory(ctx, env, body, { brandCode: context.code, userText: text, assistantText: result.reply || '' });
    return jsonResponse({
      ok: true,
      service: SERVICE_NAME,
      brand_unique_code: context.code,
      reply: result.reply,
      products: result.products,
      language: result.language,
      model: result.model,
      cache: 'miss',
      credits: result.credits,
    });
  } catch (error) {
    return replyError(error, context);
  }
}

// POST /internal/ai/web/voice — Whisper -> the same text pipeline (fast path).
async function handleWebVoice(request, env, ctx) {
  const signed = await readSignedBody(request, env, 'web_voice');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  const audio = String(body.audio_base64 || '').trim();
  if (!audio) return jsonError(400, 'missing_audio', 'audio_base64 is required.');
  // Decoded >2 MiB guard BEFORE Whisper: never billed, never stored.
  if (decodedBase64Bytes(audio) > MAX_VOICE_BYTES) {
    return jsonError(413, 'voice_too_large', VOICE_TOO_LARGE_NOTICE);
  }

  const transcription = await transcribeVoice(env, base64ToBytes(audio));
  if (!transcription.ok) {
    return jsonError(422, transcription.error || 'transcription_failed', 'The voice note could not be transcribed.');
  }
  const cached = await readCachedReply(env, { brandCode: context.code, text: transcription.text, channel: 'web' });
  if (cached) {
    maybeStoreGuestHistory(ctx, env, body, { brandCode: context.code, transcript: transcription.text, assistantText: cached.reply || '' });
    return jsonResponse({
      ok: true,
      service: SERVICE_NAME,
      brand_unique_code: context.code,
      transcript: transcription.text,
      whisper_model: transcription.model,
      reply: cached.reply,
      products: cached.products,
      language: cached.language,
      model: cached.model,
      cache: 'hit',
      credits: null,
    });
  }
  try {
    const result = await replyForBrand(env, context, {
      text: transcription.text,
      channel: 'web',
      history: body.history,
    });
    if (!result.ok) {
      return jsonResponse({
        ok: false,
        service: SERVICE_NAME,
        brand_unique_code: context.code,
        error: result.error,
        transcript: transcription.text,
        credits: result.credits || null,
      }, result.status || 200);
    }
    await writeCachedReply(env, {
      brandCode: context.code,
      text: transcription.text,
      channel: 'web',
      payload: result,
    });
    maybeStoreGuestHistory(ctx, env, body, { brandCode: context.code, transcript: transcription.text, assistantText: result.reply || '' });
    return jsonResponse({
      ok: true,
      service: SERVICE_NAME,
      brand_unique_code: context.code,
      transcript: transcription.text,
      whisper_model: transcription.model,
      reply: result.reply,
      products: result.products,
      language: result.language,
      model: result.model,
      credits: result.credits,
    });
  } catch (error) {
    return replyError(error, context);
  }
}

// POST /internal/ai/cache/invalidate — HMAC-signed: a product / agent-config update
// bumps the brand's cache version, so the next question is a cache miss.
async function handleCacheInvalidate(request, env) {
  const signed = await readSignedBody(request, env, 'cache_invalidate');
  if (!signed.ok) return signed.response;
  const body = signed.value;
  const context = await resolveBrandContext(env, {
    brand: body.brand || body.brand_unique_code || '',
    clientId: body.client_id || '',
    brandId: body.brand_id || '',
  });
  if (!context) return jsonError(404, 'brand_not_found', 'This brand does not exist.');
  const result = await invalidateBrandCache(env, context.code);
  return jsonResponse({
    ok: result.ok === true,
    service: SERVICE_NAME,
    brand_unique_code: context.code,
    version: result.version,
  });
}

export async function handleRequest(request, env = {}, ctx) {
  const url = new URL(request.url);
  const path = normalizePath(url.pathname);
  const method = String(request.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    return withCors(new Response(null, { status: 204 }), request, env);
  }

  let response;
  if (method === 'GET' && path === '/health') {
    response = await handleHealth(env);
  } else if (method === 'GET' && path === '/credits') {
    response = await handleCreditsRead(request, env);
  } else if (method === 'POST' && path === '/internal/ai/credits/topup') {
    response = await handleTopup(request, env);
  } else if (method === 'POST' && path === '/internal/ai/credits/status') {
    response = await handleCreditsStatus(request, env);
  } else if (method === 'POST' && path === '/internal/ai/social/ingest') {
    response = await handleSocialIngest(request, env);
  } else if (method === 'POST' && path === '/internal/ai/cache/invalidate') {
    response = await handleCacheInvalidate(request, env);
  } else if (method === 'POST' && path === '/internal/ai/web/message') {
    response = await handleWebMessage(request, env, ctx);
  } else if (method === 'POST' && path === '/internal/ai/web/voice') {
    response = await handleWebVoice(request, env, ctx);
  } else if (['/health', '/credits', '/internal/ai/credits/topup', '/internal/ai/credits/status',
    '/internal/ai/social/ingest', '/internal/ai/cache/invalidate', '/internal/ai/web/message', '/internal/ai/web/voice'].includes(path)) {
    response = jsonError(405, 'method_not_allowed', 'Use the documented HTTP method for this endpoint.');
  } else {
    response = jsonError(404, 'not_found', 'This AI endpoint does not exist.');
  }

  return withCors(response, request, env);
}

// Queue consumer.
//   ai-voice-queue : Whisper ONLY -> transcript job pushed to ai-text-queue -> ack.
//   ai-text-queue  : Gemma -> llama fallback -> cache write -> ack.
// `ai_busy` / Whisper failures retry, then the dead-letter queue takes over after
// `max_retries` (3).
export async function handleQueue(batch, env = {}) {
  const results = [];
  const queueName = String(batch?.queue || '');
  for (const message of (batch?.messages || [])) {
    const job = message?.body || {};
    try {
      if (isVoiceQueue(queueName)) {
        // Decoded >2 MiB guard BEFORE Whisper: ack without retry (no Whisper
        // billing), send the polite notice for social threads (same pattern as
        // processJob), and never store raw audio.
        const audioBytes = decodedBase64Bytes(job.audio_base64);
        if (audioBytes > MAX_VOICE_BYTES) {
          const senderId = String(job.sender_id || job.conversation_id || '').slice(0, 120);
          if (String(job.type || '').toLowerCase() === 'social' && senderId) {
            const context = await resolveBrandContext(env, {
              brand: job.brand,
              clientId: job.client_id,
              brandId: job.brand_id,
            }).catch(() => null);
            if (context) {
              await sendSocialReply(env, {
                channel: normalizeChannel(job.channel),
                recipient: senderId,
                text: VOICE_TOO_LARGE_NOTICE,
                brandCode: context.code,
              }).catch(() => null);
            }
          }
          results.push({ id: message?.id || '', ok: false, skipped: true, error: 'voice_too_large', bytes: audioBytes });
          if (typeof message?.ack === 'function') message.ack();
          continue;
        }
        const transcription = await transcribeVoice(env, base64ToBytes(job.audio_base64));
        if (!transcription.ok) throw new AiQueueRetryError(transcription.error || 'transcription_failed');
        const nextJob = buildTranscriptJob(job, transcription.text);
        const textQueue = selectQueue(env, nextJob, 'text');
        if (!textQueue || (typeof textQueue.send !== 'function' && typeof textQueue.sendBatch !== 'function')) {
          throw new AiQueueRetryError('text_queue_unavailable');
        }
        if (typeof textQueue.sendBatch === 'function') await textQueue.sendBatch([{ body: nextJob }]);
        else await textQueue.send(nextJob);
        results.push({ id: message?.id || '', ok: true, stage: 'transcribed', queued: 'sharded-text' });
        if (typeof message?.ack === 'function') message.ack();
        continue;
      }
      if (queueName && !isTextQueue(queueName)) {
        // Unknown queues are ignored rather than accidentally processing a non-AI batch.
        if (typeof message?.ack === 'function') message.ack();
        results.push({ id: message?.id || '', ok: false, skipped: true, error: 'unknown_queue' });
        continue;
      }
      const result = await processJob(env, job);
      results.push({ id: message?.id || '', ok: result.ok !== false, error: result.error || '', cache: result.cache || '' });
      if (typeof message?.ack === 'function') message.ack();
    } catch (error) {
      const reason = error?.reason || error?.message || 'ai_error';
      results.push({ id: message?.id || '', ok: false, error: reason, retry: true });
      if (typeof message?.retry === 'function') {
        message.retry({ delaySeconds: error instanceof AiQueueRetryError ? 30 : 10 });
      }
    }
  }
  return results;
}

export default {
  fetch: handleRequest,
  queue: handleQueue,
};
