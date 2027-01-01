// AI Reply engine — hybrid concurrency, fallback, voice and the zero-hallucination join.
//
//   text   : @cf/google/gemma-4-26b-a4b-it  -> 429/error -> lighter verified model
//            -> both busy -> AiQueueRetryError (the Queue retries, never a broken reply)
//   voice  : @cf/openai/whisper-large-v3-turbo -> same text pipeline
//   output : `{ reply, product_ids }` ONLY. Price / stock / image / authenticity / the
//            signed `?s=1` link are attached by the Worker from the real catalog.
//
// Pure module (no `cloudflare:workers` import) so `node --test` drives it with a fake AI
// binding.

import {
  buildProductCards,
  catalogPromptText,
  parseAiJson,
  resolveProductIds,
  sanitizeModelReply,
} from '../../shared/aiCatalog.js';
import { validateSafeCatalogUrl } from '../../shared/canonicalSchema.js';
import { currentTimestamp, signCheckoutSignature } from '../../shared/checkoutSignature.js';
import { readKvJson } from '../../shared/sectionRuntime.js';
import { encryptSecret } from '../../shared/socialAgent.js';
import { readBrandCatalog } from './catalog-store.js';

export const DEFAULT_PRIMARY_MODEL = '@cf/google/gemma-4-26b-a4b-it';
export const DEFAULT_FALLBACK_MODEL = '@cf/meta/llama-3.1-8b-instruct-fast';
export const DEFAULT_WHISPER_MODEL = '@cf/openai/whisper-large-v3-turbo';
export const MAX_HISTORY_TURNS = 8;

export class AiQueueRetryError extends Error {
  constructor(reason = 'ai_busy', message = '') {
    super(message || reason);
    this.name = 'AiQueueRetryError';
    this.reason = reason;
  }
}

const BANGLA_RE = /[\u0980-\u09FF]/;
const BANGLISH_RE = /\b(koto|kemon|dam|daam|kinbo|kine|amar|apni|bhai|achen|valo|lagbe|pathao|taka|tk|order korbo)\b/i;

// Customer language match: Bangla script -> bn, romanised Bangla -> banglish, else en.
export function detectLanguage(text) {
  const raw = String(text === null || text === undefined ? '' : text);
  if (BANGLA_RE.test(raw)) return 'bn';
  if (BANGLISH_RE.test(raw)) return 'banglish';
  return 'en';
}

export function buildSystemPrompt({ brandName = '', agentName = '', language = 'en', catalogText = '', extraPrompt = '' } = {}) {
  const languageRule = language === 'bn'
    ? 'The customer wrote in Bengali. Reply ONLY in Bengali script.'
    : (language === 'banglish'
      ? 'The customer wrote in Banglish (romanised Bengali). Reply ONLY in Banglish, in the same style.'
      : 'The customer wrote in English. Reply ONLY in English.');
  return [
    `You are ${agentName || 'the AI sales assistant'} for the online store "${brandName || 'the brand'}".`,
    'You are a polite, short and helpful sales assistant. Never invent products, prices, stock, discounts or links.',
    'You may ONLY reference products from the CATALOG below, by their exact id.',
    'You must NOT write any price, currency amount, URL or link yourself — the system attaches the real price, image and payment link for every product id you return.',
    'Respect each item\'s product type strictly: NEVER promise courier delivery or Cash on Delivery (COD) for "digital" or "course" items, and NEVER promise instant download or digital unlock for "physical" items.',
    'Answer in at most 3 short sentences. Be warm and respectful.',
    languageRule,
    '',
    'Reply with STRICT JSON only: {"reply":"...","product_ids":["<catalog id>"]}',
    'Use an empty array when no catalog product is relevant.',
    extraPrompt ? `Extra brand instructions: ${extraPrompt}` : '',
    '',
    'CATALOG (id | title | category | type | real price | stock):',
    catalogText,
  ].filter(Boolean).join('\n');
}

function historyMessages(history = []) {
  return (Array.isArray(history) ? history : [])
    .slice(-MAX_HISTORY_TURNS * 2)
    .map((entry) => {
      const role = String(entry?.role || '').toLowerCase() === 'assistant' ? 'assistant' : 'user';
      const content = String(entry?.content || entry?.text || '').trim().slice(0, 800);
      return content ? { role, content } : null;
    })
    .filter(Boolean);
}

function modelText(result) {
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  return String(result.response || result.result?.response || result.text || result.choices?.[0]?.message?.content || '');
}

// Primary -> lighter verified fallback. Both busy is a queue retry, never a fake answer.
export async function runChatModel(env, messages, { primary, fallback } = {}) {
  const models = [
    primary || env?.AI_PRIMARY_MODEL || DEFAULT_PRIMARY_MODEL,
    fallback || env?.AI_FALLBACK_MODEL || DEFAULT_FALLBACK_MODEL,
  ].filter(Boolean);
  const ai = env?.AI;
  if (!ai || typeof ai.run !== 'function') return { ok: false, error: 'ai_binding_missing', tried: [] };
  const tried = [];
  for (const model of models) {
    tried.push(model);
    try {
      const result = await ai.run(model, { messages, max_tokens: 320, temperature: 0.4 });
      const text = modelText(result).trim();
      if (text) return { ok: true, text, model, tried };
    } catch (error) {
      // 429 / capacity / transient error -> the next model
    }
  }
  return { ok: false, error: 'ai_busy', tried };
}

export async function transcribeVoice(env, bytes) {
  const model = env?.AI_WHISPER_MODEL || DEFAULT_WHISPER_MODEL;
  const ai = env?.AI;
  if (!ai || typeof ai.run !== 'function') return { ok: false, error: 'ai_binding_missing', model };
  if (!bytes || !bytes.byteLength) return { ok: false, error: 'empty_audio', model };
  try {
    const result = await ai.run(model, { audio: Array.from(new Uint8Array(bytes)) });
    const text = String(result?.text || result?.transcription || '').trim();
    if (text) return { ok: true, text, model };
  } catch {
    // fall through
  }
  return { ok: false, error: 'transcription_failed', model };
}

// Strict Social AI URL selection rule (zero hallucinated links):
//   1) Website brands (WooCommerce / Custom Website / No-Code Site) with a synced HTTPS
//      `product_url` -> return the EXACT `product_url`.
//   2) No-Code courses / posts with `hostname` -> build canonical `/course/{id}` or
//      `/category/{cat}/{slug}?s=1` URL on the brand's own host.
//   3) Link-Only / F-Commerce brands (no website) -> return the server-signed `?s=1`
//      payment link with AES-GCM encrypted `sctx`.
//   4) Otherwise return '' — never guess or fabricate a URL.
export async function buildCatalogLink(env, { brandCode = '', item = {}, hostname = '', socialContext = null } = {}) {
  const safeProductUrl = validateSafeCatalogUrl(item?.product_url || '');
  if (safeProductUrl) {
    return safeProductUrl;
  }

  const host = String(hostname || '').trim().toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  if (host && host.includes('.')) {
    if (item?.course_id) {
      return `https://${host}/course/${encodeURIComponent(String(item.course_id).trim())}`;
    }
    if (item?.slug) {
      return `https://${host}/category/${encodeURIComponent(item.category || 'general')}/${encodeURIComponent(item.slug)}?s=1`;
    }
  }

  const checkoutHost = String(env?.CHECKOUT_HOST || 'checkout.socialagent.site')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  const code = String(brandCode || '').trim();
  const linkId = String(item?.link_id || '').trim();
  if (code && linkId && env?.HMAC_SECRET) {
    const paylink = await readKvJson(env?.BRAND_KV, `paylink:${code}:${linkId}`, null);
    if (paylink) {
      const ts = currentTimestamp();
      try {
        const sig = await signCheckoutSignature({
          channel: 'pay',
          brandUniqueCode: code,
          recordId: linkId,
          payableAmount: paylink.payable_amount ?? paylink.amount ?? item.price ?? 0,
          ts,
        }, env.HMAC_SECRET);
        let query = `s=1&sig=${sig}&ts=${ts}`;
        if (socialContext && typeof socialContext === 'object') {
          const sctx = await encryptSecret(env, JSON.stringify(socialContext));
          if (sctx) query += `&sctx=${encodeURIComponent(sctx)}`;
        }
        return `https://${checkoutHost}/pay/${encodeURIComponent(code)}/${encodeURIComponent(linkId)}?${query}`;
      } catch {
        return '';
      }
    }
  }
  return '';
}

/**
 * Runs one reply through the full pipeline. The caller has already checked service ON
 * and `credits > 0`; this function does NOT consume a credit (the caller does that
 * after a successful reply, so a failed/queued job is free).
 */
export async function generateAiReply(env, {
  brandCode = '',
  brandName = '',
  hostname = '',
  clientId = '',
  brandId = '',
  text = '',
  channel = 'web',
  chatId = '',
  history = [],
  agentName = '',
  extraPrompt = '',
  language = '',
  catalog = null,
} = {}) {
  const message = String(text === null || text === undefined ? '' : text).trim();
  if (!message) return { ok: false, error: 'empty_message' };

  const items = Array.isArray(catalog)
    ? catalog
    : await readBrandCatalog(env, { brandCode, clientId, brandId, hostname });
  const lang = language || detectLanguage(message);
  const system = buildSystemPrompt({
    brandName,
    agentName,
    language: lang,
    catalogText: catalogPromptText(items),
    extraPrompt,
  });
  const messages = [
    { role: 'system', content: system },
    ...historyMessages(history),
    { role: 'user', content: message.slice(0, 1500) },
  ];

  const completion = await runChatModel(env, messages);
  if (!completion.ok) {
    throw new AiQueueRetryError(completion.error || 'ai_busy', 'Both Workers AI models are busy.');
  }

  const parsed = parseAiJson(completion.text);
  const reply = sanitizeModelReply(parsed.reply);
  const selected = resolveProductIds(parsed.product_ids, items);
  const socialChannel = ['messenger', 'instagram', 'telegram'].includes(String(channel || '').toLowerCase());
  const socialContext = socialChannel && String(chatId || '').trim()
    ? {
      source: 'social',
      channel: String(channel).toLowerCase(),
      chat_id: String(chatId).trim().slice(0, 120),
      brand_code: String(brandCode || '').trim(),
    }
    : null;
  const links = new Map();
  for (const item of selected) {
    links.set(item.id, await buildCatalogLink(env, { brandCode, item, hostname, socialContext }));
  }
  const products = buildProductCards(selected, { linkFor: (item) => links.get(item.id) || '' });

  return {
    ok: true,
    reply: reply || (lang === 'bn' ? 'ধন্যবাদ! আরও জানতে চাইলে লিখুন।' : 'Thank you! Ask me anything about our products.'),
    products,
    product_ids: selected.map((item) => item.id),
    language: lang,
    channel,
    model: completion.model,
    catalog_size: items.length,
    used_fallback: completion.tried.length > 1,
  };
}

export default {
  AiQueueRetryError,
  detectLanguage,
  buildSystemPrompt,
  runChatModel,
  transcribeVoice,
  buildCatalogLink,
  generateAiReply,
};