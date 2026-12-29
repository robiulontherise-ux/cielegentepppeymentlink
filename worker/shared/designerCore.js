// Prompt 6 — Cloudflare Workflow AI Post & Page Designer: pure shared core.
//
// No `cloudflare:workers` import, so `node --test` drives every rule directly.
// This module owns the SAFETY contract that the Worker routes, the Workflow
// steps and the Designer Studio UI all share:
//
//   1. Social-domain link allowlist — inside a post/description only social
//      platform domains (or internal brand/relative paths) may be linked.
//      Anything else is a structured RED ALERT that blocks Save/Publish.
//   2. Manual & AI HTML/CSS/Tailwind code safety validator — clean sandboxed
//      markup passes; <script>, javascript:, data:text/html, on*= handlers,
//      unscoped global CSS and non-social <iframe> are RED ALERT violations.
//   3. Safe design blocks — a closed schema (hero, feature_grid, testimonial,
//      pricing, faq, cta, product_showcase, course_showcase, post_body,
//      custom_safe_code) with top/middle/bottom placement, grid columns and
//      category assignment. Every block is validated/sanitized here.
//   4. SEO & accessibility metadata — meta_title, meta_description, slug,
//      og_title, og_description, image alt suggestions and validated JSON-LD
//      (Product | Course | Article | FAQPage).
//   5. Built-in example templates for E-commerce and EdTech (one-click load).
//   6. ShapeShifter crop math — round-corners (0–100 slider → 0–50% radius)
//      and circle crop (diameter = min(w,h)), plus the metadata fallback.
//
// Hard rules (docs/PROMPT_5_6_FINAL_PLAN.md §0 + Prompt 6 brief):
//   * NO Neon, NO Hyperdrive, NO `pg`, NO new KV namespaces.
//   * Never print/log/hardcode any token or secret.
//   * WhatsApp Business Cloud API, TikTok Social Bot and legacy MecoPay
//     references stay REMOVED — they are never allowlisted or templated.

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

export const DESIGNER_MODEL = '@cf/deepseek-ai/deepseek-v4.1-flash-1214';
export const DESIGNER_MODEL_RPM = 20;

// Credits deducted through the existing `socialagent-ai-worker` credit DO
// (`AiCreditObject`, one wallet per brand). Configurable constants.
export const DESIGNER_CREDIT_FULL_GENERATION = 35;
export const DESIGNER_CREDIT_SINGLE_BLOCK = 12;

// Per-brand workflow trigger guard protecting the DeepSeek 20 RPM quota.
export const DESIGNER_RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const DESIGNER_RATE_LIMIT_MAX_PER_WINDOW = 3;

export const DESIGNER_SITE_TYPES = Object.freeze(['ecommerce', 'edtech']);

export const DESIGN_BLOCK_TYPES = Object.freeze([
  'hero',
  'feature_grid',
  'testimonial',
  'pricing',
  'faq',
  'cta',
  'product_showcase',
  'course_showcase',
  'post_body',
  'custom_safe_code',
]);

export const BLOCK_PLACEMENTS = Object.freeze(['top', 'middle', 'bottom']);

export const MAX_DESIGN_BLOCKS = 24;
export const MAX_BLOCK_TEXT_CHARS = 4000;
export const MAX_CUSTOM_CODE_CHARS = 12000;
export const MAX_DESIGN_TITLE_CHARS = 160;
export const MAX_DESIGN_SUMMARY_CHARS = 400;

// Structured red-alert error shape used by every validator in this module.
// `ok:false` + `red_alert:true` is the single signal the UI renders as a red
// alert and the server uses to block Save/Publish (HTTP 422).
export function redAlert(code, message, detail = {}) {
  return { ok: false, red_alert: true, code, message, ...detail };
}

// ---------------------------------------------------------------------------
// 1. Social-domain link allowlist
// ---------------------------------------------------------------------------

// Hosts (and their subdomains) that may be linked from inside a post.
// `whatsapp.com`/`wa.me` are deliberately NOT here: the WhatsApp Business
// Cloud API surface was removed and must never come back through links.
export const SOCIAL_LINK_HOSTS = Object.freeze([
  'facebook.com',
  'fb.com',
  'fb.watch',
  'youtube.com',
  'youtu.be',
  'rumble.com',
  'instagram.com',
  't.me',
  'telegram.me',
  'x.com',
  'twitter.com',
  'linkedin.com',
  'pinterest.com',
  'twitch.tv',
  'vimeo.com',
  'dailymotion.com',
  'ok.ru',
  'vk.com',
  'reddit.com',
  'threads.net',
  'tiktok.com',
]);

// Shorteners that redirect to social posts. NOTE: this is only about LINKS a
// client pastes into a post body — the removed "TikTok Social Bot" product
// surface is a different thing and stays removed (see plan §0).
const SOCIAL_HOST_SET = new Set(SOCIAL_LINK_HOSTS);

export function isSocialHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!host) return false;
  if (SOCIAL_HOST_SET.has(host)) return true;
  // Subdomains of an allowlisted platform (m.facebook.com, music.youtube.com…)
  for (const allowed of SOCIAL_HOST_SET) {
    if (host.endsWith('.' + allowed)) return true;
  }
  return false;
}

// Internal brand / relative paths are always allowed: `/category/...`,
// `#anchor`, `?query`, `mailto:`/`tel:` and same-site relative references.
export function isInternalPath(value) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return true;
  if (/^(mailto|tel):/i.test(raw)) return true;
  if (raw.startsWith('#') || raw.startsWith('?')) return true;
  if (raw.startsWith('//')) return false; // protocol-relative external — must be checked as a host
  if (raw.startsWith('/')) return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return false; // has a scheme → external URL
  return true; // bare relative reference (e.g. "category/general")
}

// Classifies one link target.
//   -> { ok:true, kind:'internal'|'social' } | redAlert('non_social_link', …)
export function validateSocialLink(value, { field = 'link', brandHost = '' } = {}) {
  const raw = String(value === null || value === undefined ? '' : value).trim();
  if (!raw) return { ok: true, kind: 'internal', empty: true };
  const lower = raw.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('data:text/html') || lower.startsWith('vbscript:')) {
    return redAlert('unsafe_link_scheme', `Unsafe link scheme in ${field}: only https social links or internal paths are allowed.`, { field, url: raw.slice(0, 200) });
  }
  if (isInternalPath(raw)) return { ok: true, kind: 'internal' };
  let parsed;
  try {
    parsed = new URL(raw.startsWith('//') ? `https:${raw}` : raw);
  } catch {
    return redAlert('invalid_link', `Invalid link in ${field}. Use a social platform URL or an internal path.`, { field, url: raw.slice(0, 200) });
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return redAlert('unsafe_link_scheme', `Unsafe link scheme in ${field}: only http/https social links are allowed.`, { field, url: raw.slice(0, 200) });
  }
  const host = parsed.hostname.toLowerCase();
  const brand = String(brandHost || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  if (brand && (host === brand || host.endsWith('.' + brand))) return { ok: true, kind: 'internal' };
  if (isSocialHost(host)) return { ok: true, kind: 'social', host };
  return redAlert(
    'non_social_link',
    `Non-social external link blocked in ${field}: ${host}. Only social platform links (Facebook, YouTube, Rumble, Instagram, Telegram, X, LinkedIn…) or internal brand paths are allowed inside a post.`,
    { field, url: raw.slice(0, 200), host },
  );
}

// Extracts every href/src/action URL from an HTML fragment.
export function extractHtmlUrls(html) {
  const source = String(html || '');
  const urls = [];
  const re = /\b(?:href|src|action|poster)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let match;
  while ((match = re.exec(source)) !== null) {
    const url = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (url) urls.push(url);
  }
  return urls;
}

// Plain-text URL scan (a description that mentions a raw URL counts as a link).
export function extractTextUrls(text) {
  const source = String(text || '');
  const urls = [];
  const re = /\b(?:https?:\/\/|www\.)[^\s<>"')]+/gi;
  let match;
  while ((match = re.exec(source)) !== null) urls.push(match[0].replace(/[.,;]+$/, ''));
  return urls;
}

// Validates EVERY link found in a set of fields. Returns the first red alert
// (with the offending field + URL) or { ok:true, checked:n }.
export function validatePostLinks({ texts = [], html = '', fields = [], brandHost = '' } = {}) {
  let checked = 0;
  for (const entry of texts) {
    const field = typeof entry === 'object' && entry ? String(entry.field || 'description') : 'description';
    const value = typeof entry === 'object' && entry ? String(entry.value || '') : String(entry || '');
    for (const url of extractTextUrls(value)) {
      checked += 1;
      const verdict = validateSocialLink(url, { field, brandHost });
      if (!verdict.ok) return verdict;
    }
    // A bare field value that IS a link (button url, cta href…) is checked too.
    if (/^(https?:)?\/\//i.test(value.trim()) || value.trim().startsWith('/')) {
      checked += 1;
      const verdict = validateSocialLink(value.trim(), { field, brandHost });
      if (!verdict.ok) return verdict;
    }
  }
  for (const url of extractHtmlUrls(html)) {
    checked += 1;
    const verdict = validateSocialLink(url, { field: 'html', brandHost });
    if (!verdict.ok) return verdict;
  }
  for (const entry of fields) {
    checked += 1;
    const verdict = validateSocialLink(entry?.value ?? entry, { field: entry?.field || 'link', brandHost });
    if (!verdict.ok) return verdict;
  }
  return { ok: true, checked };
}

// ---------------------------------------------------------------------------
// 2. Manual & AI HTML/CSS/Tailwind code safety validator
// ---------------------------------------------------------------------------

const FORBIDDEN_TAGS = Object.freeze([
  'script', 'style', 'object', 'embed', 'form', 'input', 'button', 'select',
  'textarea', 'base', 'link', 'meta', 'title', 'frame', 'frameset', 'applet',
]);

// <iframe> is allowed ONLY for allowlisted social embeds.
export const SOCIAL_EMBED_HOSTS = Object.freeze([
  'facebook.com', 'youtube.com', 'youtu.be', 'rumble.com', 'instagram.com',
  'x.com', 'twitter.com', 'linkedin.com', 'vimeo.com', 'twitch.tv',
]);

function isSocialEmbedHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/^www\./, '');
  return SOCIAL_EMBED_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

// Unscoped selectors that would leak out of the sandboxed container.
const GLOBAL_CSS_RE = /(?:^|[,{]\s*)(html|body|\*|:root)\s*[,{]/i;
const CSS_URL_RE = /url\s*\(\s*['"]?\s*(javascript:|data:text\/html)/i;
const CSS_IMPORT_RE = /@import/i;
const CSS_EXPRESSION_RE = /(?:expression|behavior\s*|-moz-binding)\s*\(/i;

export function validateCustomCode(code, { field = 'custom_safe_code' } = {}) {
  const source = String(code === null || code === undefined ? '' : code);
  if (!source.trim()) return { ok: true, empty: true };
  if (source.length > MAX_CUSTOM_CODE_CHARS) {
    return redAlert('code_too_large', `Custom code exceeds ${MAX_CUSTOM_CODE_CHARS} characters.`, { field });
  }
  const lower = source.toLowerCase();

  // <script> and friends — never, in any form.
  for (const tag of FORBIDDEN_TAGS) {
    if (new RegExp(`<\\s*${tag}(\\s|>|/)`, 'i').test(source)) {
      return redAlert('forbidden_tag', `Forbidden <${tag}> tag in ${field}: scripts, forms and page-level tags are not allowed inside a post block.`, { field, tag });
    }
  }
  if (/<\s*\/?\s*(script|iframe)\b/i.test(source) && /javascript:/i.test(source)) {
    return redAlert('unsafe_scheme', `javascript: URLs are forbidden in ${field}.`, { field });
  }
  if (/javascript\s*:/i.test(source)) {
    return redAlert('unsafe_scheme', `javascript: URLs are forbidden in ${field}.`, { field });
  }
  if (/data\s*:\s*text\/html/i.test(source)) {
    return redAlert('unsafe_scheme', `data:text/html URLs are forbidden in ${field}.`, { field });
  }
  if (/vbscript\s*:/i.test(source)) {
    return redAlert('unsafe_scheme', `vbscript: URLs are forbidden in ${field}.`, { field });
  }
  // Inline event handlers: onclick=, onerror=, onload= …
  const handler = source.match(/\bon[a-z]+\s*=/i);
  if (handler) {
    return redAlert('inline_handler', `Inline event handler "${handler[0].replace(/\s*=\s*$/, '')}" is forbidden in ${field}: remove all on*= attributes.`, { field, handler: handler[0] });
  }
  // srcdoc / arbitrary attributes that smuggle markup.
  if (/\bsrcdoc\s*=/i.test(source)) {
    return redAlert('forbidden_attribute', `srcdoc attribute is forbidden in ${field}.`, { field });
  }
  // <iframe>: social embeds only.
  const iframeRe = /<\s*iframe\b[^>]*\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`>]+))/gi;
  let iframe;
  while ((iframe = iframeRe.exec(source)) !== null) {
    const src = (iframe[1] ?? iframe[2] ?? iframe[3] ?? '').trim();
    let host = '';
    try { host = new URL(src.startsWith('//') ? `https:${src}` : src).hostname; } catch { host = ''; }
    if (!host || !isSocialEmbedHost(host)) {
      return redAlert('non_social_iframe', `Non-social <iframe> blocked in ${field}${host ? ` (${host})` : ''}: only Facebook / YouTube / Rumble / Instagram / X / LinkedIn / Vimeo / Twitch embeds are allowed.`, { field, host });
    }
  }
  if (/<\s*iframe\b/i.test(source) && !iframeRe.test(source)) {
    // An iframe without a parseable src is still an iframe.
    return redAlert('non_social_iframe', `Blocked <iframe> without an allowlisted social src in ${field}.`, { field });
  }
  // Unscoped global CSS resets.
  const styleBlocks = [...source.matchAll(/<\s*style\b[^>]*>([\s\S]*?)<\s*\/\s*style\s*>/gi)].map((m) => m[1]);
  const cssText = styleBlocks.join('\n');
  // A <style> tag itself is forbidden above; still scan any CSS-looking text
  // (style="…" attributes and bare CSS pasted by the client).
  const cssCandidates = [cssText, ...[...source.matchAll(/style\s*=\s*"([^"]*)"|style\s*=\s*'([^']*)'/gi)].map((m) => m[1] ?? m[2] ?? '')];
  for (const css of cssCandidates) {
    if (GLOBAL_CSS_RE.test(css) || /^\s*(html|body|\*|:root)\s*\{/i.test(css)) {
      return redAlert('unscoped_global_css', `Unscoped global CSS selector in ${field}: html / body / * / :root overrides are not allowed. Scope every rule inside the post container (e.g. ".p6-block …").`, { field });
    }
    if (CSS_URL_RE.test(css)) {
      return redAlert('unsafe_css_url', `Unsafe CSS url() in ${field}.`, { field });
    }
    if (CSS_IMPORT_RE.test(css)) {
      return redAlert('css_import_forbidden', `@import is forbidden in ${field}.`, { field });
    }
    if (CSS_EXPRESSION_RE.test(css)) {
      return redAlert('unsafe_css', `Unsafe CSS expression in ${field}.`, { field });
    }
  }
  if (lower.includes('<!--') && /\[if/i.test(source)) {
    return redAlert('conditional_comment', `Conditional comments are forbidden in ${field}.`, { field });
  }
  // Link allowlist applies inside custom code too (href/src targets).
  for (const url of extractHtmlUrls(source)) {
    const verdict = validateSocialLink(url, { field });
    if (!verdict.ok) return verdict;
  }
  // Layout-bounds guard: absurd fixed widths that break the container.
  const width = source.match(/\bwidth\s*:\s*(\d{4,})\s*px/i);
  if (width) {
    return redAlert('layout_overflow', `Fixed width ${width[1]}px in ${field} breaks the layout bounds. Use max-width:100% instead.`, { field });
  }
  return { ok: true };
}

// Convenience: validate a whole list of HTML/CSS fragments at once.
export function validateCodeFragments(fragments = []) {
  for (const fragment of fragments) {
    const verdict = validateCustomCode(fragment?.code ?? fragment, { field: fragment?.field || 'custom_safe_code' });
    if (!verdict.ok) return verdict;
  }
  return { ok: true };
}

// ---------------------------------------------------------------------------
// 3. Safe design blocks
// ---------------------------------------------------------------------------

function cleanText(value, max = MAX_BLOCK_TEXT_CHARS) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function slugify(value, fallback = '') {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return /^[a-z0-9][a-z0-9-]{0,79}$/.test(slug) ? slug : fallback;
}

export function normalizeSiteKind(value, fallback = 'ecommerce') {
  const kind = String(value || '').trim().toLowerCase();
  if (kind === 'edtech' || kind === 'digital' || kind === 'course' || kind === 'courses' || kind === 'lms') return 'edtech';
  if (kind === 'ecommerce' || kind === 'shop' || kind === 'store') return 'ecommerce';
  return fallback === 'edtech' ? 'edtech' : 'ecommerce';
}

// Which composer a brand sees (Prompt 6 §2):
//   ecommerce -> E-commerce composer only
//   edtech    -> EdTech composer (main) + E-commerce composer (side button)
export function composerView(siteKind) {
  const kind = normalizeSiteKind(siteKind);
  if (kind === 'edtech') {
    return {
      site_kind: 'edtech',
      primary: 'edtech',
      show_ecommerce_side_button: true,
      composers: ['edtech', 'ecommerce'],
    };
  }
  return {
    site_kind: 'ecommerce',
    primary: 'ecommerce',
    show_ecommerce_side_button: false,
    composers: ['ecommerce'],
  };
}

// The existing storefront stores EdTech as `digital` (CUSTOMER_SITE_TYPES);
// `edtech` is the Designer-facing alias. Both directions are explicit.
export function designerSiteTypeToStored(kind) {
  return normalizeSiteKind(kind) === 'edtech' ? 'digital' : 'ecommerce';
}
export function storedSiteTypeToDesigner(kind) {
  return normalizeSiteKind(kind) === 'edtech' ? 'edtech' : 'ecommerce';
}

function gridColumns(value, fallback = 3) {
  const numeric = Math.trunc(Number(value));
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(4, Math.max(1, numeric));
}

function placementOf(value, fallback = 'middle') {
  const placement = String(value || '').trim().toLowerCase();
  return BLOCK_PLACEMENTS.includes(placement) ? placement : fallback;
}

function stringList(value, { maxItems = 12, maxChars = 200 } = {}) {
  const list = Array.isArray(value) ? value : [];
  return list.slice(0, maxItems).map((entry) => cleanText(entry, maxChars)).filter(Boolean);
}

function linkList(value, maxItems = 8) {
  const list = Array.isArray(value) ? value : [];
  return list.slice(0, maxItems)
    .map((entry) => ({
      label: cleanText(entry?.label || entry?.title, 80),
      url: cleanText(entry?.url || entry?.href, 500),
    }))
    .filter((entry) => entry.label || entry.url);
}

// One safe block. Unknown types / overlong text are clamped, never trusted.
// Returns the normalized block (validation of links/code happens separately
// so the caller can surface the exact red-alert violation).
export function normalizeDesignBlock(raw = {}, index = 0) {
  const type = String(raw?.type || 'post_body').trim().toLowerCase();
  const safeType = DESIGN_BLOCK_TYPES.includes(type) ? type : 'post_body';
  const block = {
    id: cleanText(raw?.id, 64) || `block-${index + 1}-${safeType}`,
    type: safeType,
    placement: placementOf(raw?.placement),
    category: slugify(raw?.category, 'general') || 'general',
    columns: gridColumns(raw?.columns, safeType === 'feature_grid' || safeType.includes('showcase') ? 3 : 1),
    heading: cleanText(raw?.heading || raw?.title, 160),
    subheading: cleanText(raw?.subheading || raw?.subtitle, 240),
    body: cleanText(raw?.body || raw?.text || raw?.content, MAX_BLOCK_TEXT_CHARS),
    image_url: cleanText(raw?.image_url || raw?.image || raw?.thumbnail, 500),
    image_alt: cleanText(raw?.image_alt || raw?.alt, 200),
    cta_label: cleanText(raw?.cta_label || raw?.button_label, 80),
    cta_url: cleanText(raw?.cta_url || raw?.button_url || raw?.href, 500),
    items: stringList(raw?.items),
    links: linkList(raw?.links),
    code: safeType === 'custom_safe_code' ? cleanText(raw?.code || raw?.html, MAX_CUSTOM_CODE_CHARS) : '',
  };
  // Showcase blocks reference real catalog rows by slug — the server joins
  // price/stock/rating at render time, the model never writes them.
  if (safeType === 'product_showcase' || safeType === 'course_showcase') {
    block.item_slugs = stringList(raw?.item_slugs || raw?.items, { maxItems: 12, maxChars: 120 })
      .map((slug) => slugify(slug)).filter(Boolean);
    block.items = [];
  }
  if (safeType === 'pricing') {
    block.price = Math.max(0, Number(raw?.price) || 0);
    block.currency = (cleanText(raw?.currency, 8).toUpperCase() || 'BDT');
  }
  if (safeType === 'faq') {
    const faqs = Array.isArray(raw?.faqs) ? raw.faqs : [];
    block.faqs = faqs.slice(0, 12).map((entry) => ({
      q: cleanText(entry?.q || entry?.question, 300),
      a: cleanText(entry?.a || entry?.answer, 1200),
    })).filter((entry) => entry.q || entry.a);
  }
  if (safeType === 'testimonial') {
    block.author = cleanText(raw?.author, 120);
    block.role = cleanText(raw?.role, 120);
    const rating = Number(raw?.rating);
    block.rating = Number.isFinite(rating) ? Math.min(5, Math.max(0, rating)) : 0;
  }
  return block;
}

export function normalizeDesignBlocks(rawBlocks = []) {
  const list = Array.isArray(rawBlocks) ? rawBlocks : [];
  return list.slice(0, MAX_DESIGN_BLOCKS).map((block, index) => normalizeDesignBlock(block, index));
}

// Ordering invariant: top → middle → bottom, stable inside each placement.
export function orderBlocks(blocks = []) {
  const rank = { top: 0, middle: 1, bottom: 2 };
  return (Array.isArray(blocks) ? blocks : [])
    .map((block, index) => ({ block, index }))
    .sort((a, b) => (rank[a.block?.placement] ?? 1) - (rank[b.block?.placement] ?? 1) || a.index - b.index)
    .map((entry) => entry.block);
}

// Validates every block: social links (cta/links/body text/custom code) and
// the custom-code safety rules. First violation wins (structured red alert).
export function validateDesignBlocks(blocks = [], { brandHost = '' } = {}) {
  const list = normalizeDesignBlocks(blocks);
  for (const block of list) {
    const linkVerdict = validatePostLinks({
      texts: [
        { field: `${block.type}.body`, value: block.body },
        { field: `${block.type}.cta_url`, value: block.cta_url },
        ...block.links.map((link, i) => ({ field: `${block.type}.links[${i}].url`, value: link.url })),
      ],
      html: block.type === 'custom_safe_code' ? block.code : '',
      brandHost,
    });
    if (!linkVerdict.ok) return linkVerdict;
    if (block.type === 'custom_safe_code') {
      const codeVerdict = validateCustomCode(block.code, { field: 'custom_safe_code' });
      if (!codeVerdict.ok) return codeVerdict;
    }
    if (block.image_url) {
      const img = validateSocialLink(block.image_url, { field: `${block.type}.image_url`, brandHost });
      // Images are NOT link-checked against the social allowlist (R2/CDN hosts
      // are legitimate); only dangerous schemes are rejected there.
      if (!img.ok && img.code === 'unsafe_link_scheme') return img;
    }
  }
  return { ok: true, blocks: list };
}

// ---------------------------------------------------------------------------
// 4. SEO & accessibility metadata + JSON-LD
// ---------------------------------------------------------------------------

export function buildSeoMetadata({ title = '', summary = '', siteKind = 'ecommerce', blocks = [], brandHost = '', category = 'general', imageUrl = '' } = {}) {
  const kind = normalizeSiteKind(siteKind);
  const cleanTitle = cleanText(title, MAX_DESIGN_TITLE_CHARS);
  const metaTitle = cleanTitle.slice(0, 70);
  const metaDescription = cleanText(summary, 180);
  const slug = slugify(cleanTitle, 'post');
  const ogTitle = metaTitle;
  const ogDescription = metaDescription;
  const imageAlts = [];
  for (const block of normalizeDesignBlocks(blocks)) {
    if (block.image_url) {
      imageAlts.push({
        src: block.image_url,
        alt: block.image_alt || block.heading || cleanTitle,
      });
    }
  }
  const faqBlock = normalizeDesignBlocks(blocks).find((block) => block.type === 'faq' && block.faqs?.length);
  const base = brandHost ? `https://${String(brandHost).replace(/^https?:\/\//, '').replace(/\/+$/, '')}` : '';
  const url = base ? `${base}/category/${slugify(category, 'general')}/${slug}` : `/category/${slugify(category, 'general')}/${slug}`;
  let jsonLd = null;
  if (kind === 'edtech') {
    jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'Course',
      name: cleanTitle,
      description: metaDescription,
      url,
      ...(imageUrl ? { image: imageUrl } : {}),
    };
  } else if (faqBlock) {
    jsonLd = {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: faqBlock.faqs.map((faq) => ({
        '@type': 'Question',
        name: faq.q,
        acceptedAnswer: { '@type': 'Answer', text: faq.a },
      })),
    };
  } else {
    const pricing = normalizeDesignBlocks(blocks).find((block) => block.type === 'pricing');
    jsonLd = {
      '@context': 'https://schema.org',
      '@type': pricing ? 'Product' : 'Article',
      name: cleanTitle,
      headline: cleanTitle,
      description: metaDescription,
      url,
      ...(imageUrl ? { image: imageUrl } : {}),
      ...(pricing && pricing.price > 0 ? {
        offers: {
          '@type': 'Offer',
          price: pricing.price,
          priceCurrency: pricing.currency || 'BDT',
          availability: 'https://schema.org/InStock',
        },
      } : {}),
    };
  }
  const valid = validateJsonLd(jsonLd);
  return {
    meta_title: metaTitle,
    meta_description: metaDescription,
    slug,
    og_title: ogTitle,
    og_description: ogDescription,
    og_image: cleanText(imageUrl, 500),
    image_alts: imageAlts,
    json_ld: valid.ok ? jsonLd : null,
    json_ld_type: jsonLd ? jsonLd['@type'] : '',
    json_ld_valid: valid.ok,
  };
}

// A JSON-LD document is valid only when it is a schema.org object with a
// known @type and the required name/headline field for that type.
const JSON_LD_TYPES = Object.freeze(['Product', 'Course', 'Article', 'FAQPage']);

export function validateJsonLd(doc) {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return redAlert('invalid_json_ld', 'JSON-LD must be an object.');
  if (doc['@context'] !== 'https://schema.org') return redAlert('invalid_json_ld', 'JSON-LD @context must be https://schema.org.');
  if (!JSON_LD_TYPES.includes(doc['@type'])) return redAlert('invalid_json_ld', `JSON-LD @type must be one of ${JSON_LD_TYPES.join(', ')}.`);
  if (doc['@type'] === 'FAQPage') {
    if (!Array.isArray(doc.mainEntity) || !doc.mainEntity.length) return redAlert('invalid_json_ld', 'FAQPage JSON-LD needs at least one Question.');
  } else if (!String(doc.name || doc.headline || '').trim()) {
    return redAlert('invalid_json_ld', `${doc['@type']} JSON-LD needs a name.`);
  }
  return { ok: true };
}

// Google SERP preview snippet (title + breadcrumb URL + description).
export function serpPreview(seo = {}, { brandHost = '', category = 'general' } = {}) {
  const host = String(brandHost || 'your-site.com').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  return {
    title: seo.meta_title || '',
    url: `https://${host} › ${slugify(category, 'general')} › ${seo.slug || ''}`,
    description: seo.meta_description || '',
    json_ld_valid: seo.json_ld_valid === true,
    json_ld_type: seo.json_ld_type || '',
  };
}

// ---------------------------------------------------------------------------
// 5. Built-in example templates (E-commerce + EdTech, one-click load)
// ---------------------------------------------------------------------------

const ECOMMERCE_EXAMPLE_BLOCKS = [
  {
    type: 'hero', placement: 'top', category: 'general', columns: 1,
    heading: 'New arrival — quality you can trust',
    subheading: 'Fast delivery inside Bangladesh. Cash on delivery available.',
    cta_label: 'Shop now', cta_url: '/shop',
  },
  {
    type: 'product_showcase', placement: 'middle', category: 'general', columns: 3,
    heading: 'Featured products', item_slugs: [],
  },
  {
    type: 'feature_grid', placement: 'middle', category: 'general', columns: 3,
    heading: 'Why shop with us?',
    items: ['100% authentic products', 'Cash on delivery', 'Easy 7-day replacement', 'Fast customer support'],
  },
  {
    type: 'testimonial', placement: 'middle', category: 'general', columns: 1,
    body: 'The product quality is excellent and delivery was very fast. Highly recommended!',
    author: 'Happy customer', rating: 5,
  },
  {
    type: 'cta', placement: 'bottom', category: 'general', columns: 1,
    heading: 'Order today',
    subheading: 'Send us a message or place your order from the product page.',
    cta_label: 'See products', cta_url: '/shop',
  },
];

const EDTECH_EXAMPLE_BLOCKS = [
  {
    type: 'hero', placement: 'top', category: 'general', columns: 1,
    heading: 'Learn skills that get you hired',
    subheading: 'Recorded lessons, live classes and exams — all in one place.',
    cta_label: 'Browse courses', cta_url: '/shop',
  },
  {
    type: 'course_showcase', placement: 'middle', category: 'general', columns: 3,
    heading: 'Popular courses', item_slugs: [],
  },
  {
    type: 'feature_grid', placement: 'middle', category: 'general', columns: 3,
    heading: 'What you get',
    items: ['Lifetime access to recordings', 'Live class sessions', 'Exam & result reports', 'Certificate on completion'],
  },
  {
    type: 'pricing', placement: 'middle', category: 'general', columns: 1,
    heading: 'Course fee', price: 0, currency: 'BDT',
    body: 'One-time payment. Instant access after payment confirmation.',
  },
  {
    type: 'faq', placement: 'bottom', category: 'general', columns: 1,
    heading: 'Frequently asked questions',
    faqs: [
      { q: 'How do I access the course?', a: 'After payment, open My Courses from your account — lessons unlock instantly.' },
      { q: 'Can I watch on mobile?', a: 'Yes, the course player works on any phone or computer browser.' },
    ],
  },
];

const CUSTOM_CODE_EXAMPLE = {
  ecommerce: '<section class="p6-safe">\n  <h2>Weekend offer</h2>\n  <p>Use the product buttons below to order. No script, no tracking — just content.</p>\n</section>',
  edtech: '<section class="p6-safe">\n  <h2>New batch admission open</h2>\n  <p>Enrol from the course page and your lessons appear under My Courses.</p>\n</section>',
};

export function exampleTemplates(siteKind) {
  const kind = normalizeSiteKind(siteKind);
  const blocks = kind === 'edtech' ? EDTECH_EXAMPLE_BLOCKS : ECOMMERCE_EXAMPLE_BLOCKS;
  return {
    site_kind: kind,
    title: kind === 'edtech' ? 'Example: Course landing post' : 'Example: Product post',
    summary: kind === 'edtech'
      ? 'A ready-made course post. Edit every block, then Save Draft or Publish.'
      : 'A ready-made product post. Edit every block, then Save Draft or Publish.',
    blocks: normalizeDesignBlocks(blocks),
    custom_code_example: CUSTOM_CODE_EXAMPLE[kind],
  };
}

export function loadExampleTemplate(siteKind, { includeCustomCode = false } = {}) {
  const template = exampleTemplates(siteKind);
  const blocks = [...template.blocks];
  if (includeCustomCode) {
    blocks.push(normalizeDesignBlock({
      type: 'custom_safe_code', placement: 'bottom', category: 'general',
      heading: 'Custom section', code: template.custom_code_example,
    }, blocks.length));
  }
  return {
    site_kind: template.site_kind,
    title: template.title,
    summary: template.summary,
    blocks: orderBlocks(blocks),
  };
}

// ---------------------------------------------------------------------------
// 6. ShapeShifter crop math + metadata fallback
// ---------------------------------------------------------------------------

// Round Corners tab: slider 0–100 maps linearly to a 0–50% border radius.
export function roundRadiusPct(slider) {
  const numeric = Number(slider);
  if (!Number.isFinite(numeric)) return 0;
  const clamped = Math.min(100, Math.max(0, numeric));
  return Math.round((clamped / 100) * 50 * 100) / 100;
}

// Circle Crop tab: auto-centered circular clip, diameter = min(w, h).
export function circleCropRect(width, height) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  const diameter = Math.min(w, h);
  return {
    diameter,
    radius: diameter / 2,
    offset_x: Math.max(0, (w - diameter) / 2),
    offset_y: Math.max(0, (h - diameter) / 2),
    width: w,
    height: h,
  };
}

// Normalized ShapeShifter metadata stored with the post when the canvas PNG
// path is not used. Rendering is pure CSS masking (border-radius / clip-path
// + object-cover) so edges blend with zero harsh box edges.
export function normalizeShapeMetadata(raw = {}) {
  const shape = String(raw?.shape || '').trim().toLowerCase();
  if (shape === 'circle') {
    return { shape: 'circle', radius_pct: 50 };
  }
  if (shape === 'round') {
    return { shape: 'round', radius_pct: roundRadiusPct(raw?.radius_pct ?? raw?.radiusPct ?? raw?.slider) };
  }
  return { shape: 'none', radius_pct: 0 };
}

// CSS for the metadata fallback (scoped class names only — no global leak).
export function shapeCss(metadata) {
  const meta = normalizeShapeMetadata(metadata);
  if (meta.shape === 'circle') {
    return 'border-radius:50%;clip-path:circle(50% at 50% 50%);object-fit:cover;';
  }
  if (meta.shape === 'round' && meta.radius_pct > 0) {
    return `border-radius:${meta.radius_pct}%;object-fit:cover;`;
  }
  return 'object-fit:cover;';
}

// Canvas draw geometry for the primary path: where the (possibly cropped)
// image is drawn so the exported PNG is transparent outside the shape.
export function canvasShapeGeometry({ width = 0, height = 0, shape = 'round', radiusPct = 0 } = {}) {
  const w = Math.max(0, Number(width) || 0);
  const h = Math.max(0, Number(height) || 0);
  if (shape === 'circle') {
    const rect = circleCropRect(w, h);
    return { shape: 'circle', draw_width: rect.diameter, draw_height: rect.diameter, offset_x: rect.offset_x, offset_y: rect.offset_y, radius_px: rect.radius };
  }
  const pct = Math.min(50, Math.max(0, Number(radiusPct) || 0));
  return {
    shape: 'round',
    draw_width: w,
    draw_height: h,
    offset_x: 0,
    offset_y: 0,
    radius_px: Math.round((pct / 100) * Math.min(w, h) * 100) / 100,
  };
}

// ---------------------------------------------------------------------------
// Draft / publish / rollback invariants
// ---------------------------------------------------------------------------

// A draft is NEVER publishable while any red alert exists; publishing also
// requires at least one block (or a title+body). Rollback always restores
// the previous published snapshot and keeps the newer one as history.
export function assertPublishable(draft = {}) {
  if (!draft || typeof draft !== 'object') return redAlert('draft_missing', 'No draft exists to publish.');
  const blocks = normalizeDesignBlocks(draft.blocks || []);
  if (!blocks.length && !String(draft.title || '').trim()) {
    return redAlert('empty_draft', 'Nothing to publish: add a title or at least one block first.');
  }
  const verdict = validateDesignBlocks(blocks, { brandHost: draft.brand_host || draft.brandHost || '' });
  if (!verdict.ok) return verdict;
  const seo = draft.seo && typeof draft.seo === 'object' ? draft.seo : null;
  if (seo && seo.json_ld && !validateJsonLd(seo.json_ld).ok) {
    return redAlert('invalid_json_ld', 'The SEO JSON-LD is invalid. Fix it before publishing.');
  }
  if (draft.custom_code) {
    const codeVerdict = validateCustomCode(draft.custom_code);
    if (!codeVerdict.ok) return codeVerdict;
  }
  return { ok: true, blocks };
}

// Builds the published post fields from a validated draft. `content` stays a
// plain-text/markdown body for the existing No-Code renderer; the structured
// blocks ride along in `design_blocks` for the shared safe renderer.
export function draftToPostFields(draft = {}, { now = new Date().toISOString() } = {}) {
  const blocks = orderBlocks(normalizeDesignBlocks(draft.blocks || []));
  const seo = draft.seo && typeof draft.seo === 'object' ? draft.seo : buildSeoMetadata({
    title: draft.title || '',
    summary: draft.summary || '',
    siteKind: draft.site_kind || draft.siteKind || 'ecommerce',
    blocks,
    brandHost: draft.brand_host || draft.brandHost || '',
    category: draft.category || 'general',
    imageUrl: draft.thumbnail || '',
  });
  const bodyParts = [];
  for (const block of blocks) {
    if (block.heading) bodyParts.push(block.heading);
    if (block.body) bodyParts.push(block.body);
    if (block.type === 'faq') {
      for (const faq of block.faqs || []) bodyParts.push(`${faq.q}\n${faq.a}`);
    }
    if (block.type === 'custom_safe_code' && block.code) bodyParts.push(block.code);
  }
  return {
    title: cleanText(draft.title || blocks[0]?.heading || 'Untitled', MAX_DESIGN_TITLE_CHARS),
    slug: slugify(seo.slug || draft.slug, 'post'),
    category_slug: slugify(draft.category, 'general') || 'general',
    content: bodyParts.join('\n\n').slice(0, 60000),
    summary: cleanText(draft.summary || seo.meta_description, MAX_DESIGN_SUMMARY_CHARS),
    thumbnail: cleanText(draft.thumbnail || seo.og_image || blocks.find((b) => b.image_url)?.image_url || '', 500),
    seo_title: cleanText(seo.meta_title, 70),
    seo_description: cleanText(seo.meta_description, 180),
    seo_keywords: stringList(draft.keywords, { maxItems: 20, maxChars: 40 }),
    og_image: cleanText(seo.og_image || draft.thumbnail || '', 500),
    design_blocks: blocks,
    design_seo: seo,
    shape: normalizeShapeMetadata(draft.shape || {}),
    product_type: normalizeSiteKind(draft.site_kind || draft.siteKind) === 'edtech' ? 'digital' : 'physical',
    updated_at: now,
  };
}

// Per-brand rate-limit key + window check (KV-stored counters; the Workflow
// step also enforces it before any DeepSeek call).
export function designerRateKey(brandCode) {
  const code = String(brandCode || '').trim();
  return code ? `designer:rate:${code}` : '';
}

export function rateLimitExceeded(record, now = Date.now()) {
  if (!record || typeof record !== 'object') return false;
  const windowStart = Number(record.window_start) || 0;
  const count = Number(record.count) || 0;
  if (!windowStart || now - windowStart >= DESIGNER_RATE_LIMIT_WINDOW_MS) return false;
  return count >= DESIGNER_RATE_LIMIT_MAX_PER_WINDOW;
}

export function nextRateRecord(record, now = Date.now()) {
  const windowStart = Number(record?.window_start) || 0;
  const count = Number(record?.count) || 0;
  if (!windowStart || now - windowStart >= DESIGNER_RATE_LIMIT_WINDOW_MS) {
    return { window_start: now, count: 1 };
  }
  return { window_start: windowStart, count: count + 1 };
}

export default {
  DESIGNER_MODEL,
  DESIGNER_MODEL_RPM,
  DESIGNER_CREDIT_FULL_GENERATION,
  DESIGNER_CREDIT_SINGLE_BLOCK,
  DESIGNER_RATE_LIMIT_WINDOW_MS,
  DESIGNER_RATE_LIMIT_MAX_PER_WINDOW,
  DESIGN_BLOCK_TYPES,
  BLOCK_PLACEMENTS,
  SOCIAL_LINK_HOSTS,
  SOCIAL_EMBED_HOSTS,
  redAlert,
  isSocialHost,
  isInternalPath,
  validateSocialLink,
  validatePostLinks,
  validateCustomCode,
  validateCodeFragments,
  normalizeSiteKind,
  composerView,
  designerSiteTypeToStored,
  storedSiteTypeToDesigner,
  normalizeDesignBlock,
  normalizeDesignBlocks,
  orderBlocks,
  validateDesignBlocks,
  buildSeoMetadata,
  validateJsonLd,
  serpPreview,
  exampleTemplates,
  loadExampleTemplate,
  roundRadiusPct,
  circleCropRect,
  normalizeShapeMetadata,
  shapeCss,
  canvasShapeGeometry,
  assertPublishable,
  draftToPostFields,
  designerRateKey,
  rateLimitExceeded,
  nextRateRecord,
};
