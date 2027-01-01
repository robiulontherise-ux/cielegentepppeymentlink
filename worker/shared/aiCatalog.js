// Zero-hallucination catalog for the AI Reply engine (pure, no Cloudflare imports).
//
// The model may ONLY answer with `{ "reply": "...", "product_ids": ["..."] }`.
// It never writes a price, a stock number, an image or a URL: this module joins the
// returned ids with the REAL catalog rows read from BRAND_KV and the Worker itself
// attaches price / stock / image / Gadget authenticity + the server-signed `?s=1` link.

import { normalizeCatalogProductType, validateSafeCatalogUrl } from './canonicalSchema.js';

export const CATALOG_LIMIT = 60;
export const MAX_REPLY_CHARS = 1200;

export const AUTHENTICITY_LABELS = Object.freeze({
  original: 'Original',
  master_copy: 'Master Copy',
  copy: 'Copy',
});

function text(value, max = 200) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function money(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.round(numeric * 100) / 100 : 0;
}

function stockOf(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 ? Math.trunc(numeric) : -1;
}

function safeImage(value) {
  const raw = text(value, 500);
  if (!raw) return '';
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : '';
  } catch {
    return '';
  }
}

function slugOf(value) {
  const slug = text(value, 120).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z0-9][a-z0-9-]{0,119}$/.test(slug) ? slug : '';
}

// One catalog row. `id` is the ONLY handle the model may return.
export function normalizeCatalogItem(row = {}) {
  const slug = slugOf(row.slug);
  const id = slug || text(row.id, 120);
  if (!id) return null;
  const rawType = text(row.product_type || row.type, 32).toLowerCase();
  const authenticity = text(row.authenticity_type, 24).toLowerCase();
  const courseId = text(row.course_id, 60);
  const isCourse = rawType === 'course' || row.row_type === 'course' || Boolean(courseId);
  const normalizedType = rawType
    ? normalizeCatalogProductType(rawType, row)
    : (isCourse ? 'course' : 'digital');
  const stockStatusRaw = text(row.stock_status, 24).toLowerCase();
  const stock = stockOf(row.stock);
  const stockStatus = stockStatusRaw || (stock === 0 ? 'outofstock' : 'instock');
  const productUrl = validateSafeCatalogUrl(row.product_url || row.permalink || '');
  const sourceRaw = text(row.source, 24).toLowerCase();
  const source = ['nocode', 'woocommerce', 'custom'].includes(sourceRaw) ? sourceRaw : '';
  return {
    id,
    slug,
    sku: text(row.sku, 80),
    title: text(row.title || row.name, 160),
    category: slugOf(row.category_slug || row.category) || 'general',
    type: normalizedType,
    product_type: normalizedType,
    price: money(row.price),
    currency: text(row.currency, 8).toUpperCase() || 'BDT',
    stock,
    stock_status: stockStatus,
    image: safeImage(row.thumb_url || row.thumbnail || row.image_url || row.og_image),
    description: text(row.description || row.description_short || row.body || row.summary, 400),
    authenticity: AUTHENTICITY_LABELS[authenticity] ? authenticity : '',
    link_id: text(row.link_id || row.paylink_id, 64),
    course_id: courseId,
    product_url: productUrl,
    requires_login: row.requires_login === true || row.requires_login === 'true' || isCourse,
    source,
    active: row.active !== false && row.isHidden !== true && stockStatus !== 'outofstock',
  };
}

// Merges the No-Code `posts_index` summaries with the full `post:` records (stock +
// authenticity) and the Website-Builder catalog rows. The first occurrence wins.
export function buildCatalog({ posts = [], details = [], products = [] } = {}) {
  const out = [];
  const seen = new Set();
  const push = (raw) => {
    const item = normalizeCatalogItem(raw);
    if (!item || !item.active || !item.title) return;
    if (seen.has(item.id)) return;
    seen.add(item.id);
    out.push(item);
  };
  for (const row of products) push(row);
  const detailBySlug = new Map();
  for (const row of details) {
    const item = normalizeCatalogItem(row);
    if (item) detailBySlug.set(item.slug || item.id, row);
  }
  for (const row of posts) {
    const slug = slugOf(row.slug);
    const merged = { ...row, ...(detailBySlug.get(slug) || {}) };
    push(merged);
  }
  for (const row of details) push(row);
  return out.slice(0, CATALOG_LIMIT);
}

// Compact catalog text for the system prompt: id + title + category + type + REAL price + stock.
export function catalogPromptText(catalog = []) {
  const lines = (Array.isArray(catalog) ? catalog : [])
    .slice(0, CATALOG_LIMIT)
    .map((item) => `${item.id} | ${item.title} | ${item.category} | type:${item.product_type || item.type || 'digital'} | ${item.price} ${item.currency} | stock:${item.stock < 0 ? 'unknown' : item.stock}`);
  return lines.length ? lines.join('\n') : '(no products in the catalog yet)';
}

// Tolerant JSON extraction: a fenced block, a bare object, or plain prose.
export function parseAiJson(raw) {
  const source = String(raw === null || raw === undefined ? '' : raw).trim();
  if (!source) return { reply: '', product_ids: [] };
  const candidates = [source];
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) candidates.push(fenced[1].trim());
  const first = source.indexOf('{');
  const last = source.lastIndexOf('}');
  if (first !== -1 && last > first) candidates.push(source.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object') {
        const ids = Array.isArray(parsed.product_ids)
          ? parsed.product_ids
          : (Array.isArray(parsed.products) ? parsed.products : []);
        return {
          reply: String(parsed.reply || parsed.message || '').trim(),
          product_ids: ids.map((id) => text(id, 120)).filter(Boolean).slice(0, 8),
        };
      }
    } catch {
      // try the next candidate
    }
  }
  return { reply: source, product_ids: [] };
}

// The model never owns a price or a URL: strip every URL and every price/currency
// mention it tried to write. The real numbers come from the catalog cards below.
export function sanitizeModelReply(raw) {
  let out = String(raw === null || raw === undefined ? '' : raw)
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/\bwww\.\S+/gi, '')
    .replace(/৳\s*\d[\d,.]*/g, '')
    .replace(/\b\d[\d,.]*\s*(?:টাকা|taka|tk|bdt)\b/gi, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\s+([,.!?।])/g, '$1')
    .trim();
  if (out.length > MAX_REPLY_CHARS) out = `${out.slice(0, MAX_REPLY_CHARS - 1)}…`;
  return out;
}

export function resolveProductIds(ids = [], catalog = []) {
  const byId = new Map((Array.isArray(catalog) ? catalog : []).map((item) => [item.id, item]));
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(ids) ? ids : []) {
    const id = text(raw, 120);
    const item = byId.get(id);
    if (!item || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out.slice(0, 4);
}

// Product cards sent to the widget. `linkFor(item)` returns the exact synced product URL
// (for website brands) or the SERVER-side signed `?s=1` payment link (for link-only brands).
export function buildProductCards(items = [], { linkFor = () => '' } = {}) {
  return (Array.isArray(items) ? items : []).map((item) => ({
    id: item.id,
    name: item.title,
    price: item.price,
    currency: item.currency,
    stock: item.stock,
    image: item.image,
    authenticity: AUTHENTICITY_LABELS[item.authenticity] || '',
    product_type: item.product_type || item.type || 'digital',
    requires_login: Boolean(item.requires_login),
    source: item.source || '',
    product_url: item.product_url || '',
    link: String(linkFor(item) || ''),
  }));
}

export default {
  CATALOG_LIMIT,
  AUTHENTICITY_LABELS,
  normalizeCatalogItem,
  buildCatalog,
  catalogPromptText,
  parseAiJson,
  sanitizeModelReply,
  resolveProductIds,
  buildProductCards,
};
