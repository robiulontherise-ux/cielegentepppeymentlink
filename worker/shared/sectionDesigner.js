// Prompt 6 — Designer Studio routes (site-write-worker, `/api/site/write/designer/*`).
//
// Tenant-isolated with the same `requireBrand` ownership check every Site
// route uses (`assertBrandOwned` → 401 without a session, 403 for another
// client's brand). Storage reuses the EXISTING KV namespaces only:
//
//   SOCIAL_AGENT_WEBSITE_SERVICE_KV
//     section:site:{client}:{brand}:designer_draft      -> working draft
//     section:site:{client}:{brand}:designer_published  -> live snapshot
//     section:site:{client}:{brand}:designer_history    -> rollback stack
//   BRAND_KV
//     designer:rate:{brand_unique_code}                 -> 20 RPM guard window
//
// Publishing writes the normal `posts` document row + the No-Code mirror
// (`posts_index:{brand}:{cat}` / `post:{brand}:{cat}:{slug}`) through the
// exact same helpers as the Website Builder, so the shared safe block
// renderer on the storefront sees the identical record. NO Neon, NO new KV.
//
// AI generation is delegated to the Cloudflare Workflow on
// `socialagent-ai-worker` (env.DESIGNER_WORKFLOW). When the binding is not
// configured the route still validates + saves drafts — generation simply
// reports `workflow_unavailable` instead of inventing content.

import { assertBrandOwned, jsonError, readKvJson, writeKvJson } from './sectionRuntime.js';
import {
  DESIGNER_CREDIT_FULL_GENERATION,
  DESIGNER_CREDIT_SINGLE_BLOCK,
  assertPublishable,
  buildSeoMetadata,
  composerView,
  designerRateKey,
  draftToPostFields,
  exampleTemplates,
  loadExampleTemplate,
  nextRateRecord,
  normalizeDesignBlocks,
  normalizeShapeMetadata,
  normalizeSiteKind,
  orderBlocks,
  rateLimitExceeded,
  serpPreview,
  storedSiteTypeToDesigner,
  validateDesignBlocks,
} from './designerCore.js';
import {
  normalizePostRow,
  readSettings,
  sectionKey,
  upsertDocumentRow,
} from './sectionStore.js';

const SITE_KV = (env) => env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
const BRAND_KV = (env) => env?.BRAND_KV;

function draftKey(clientId, brandId) {
  return sectionKey('site', clientId, 'designer_draft', brandId);
}
function publishedKey(clientId, brandId) {
  return sectionKey('site', clientId, 'designer_published', brandId);
}
function historyKey(clientId, brandId) {
  return sectionKey('site', clientId, 'designer_history', brandId);
}

function settingsKey(clientId, brandId) {
  return sectionKey('site', clientId, 'settings', brandId);
}

async function requireBrand(env, auth, brandId) {
  const owned = await assertBrandOwned(env, auth, brandId);
  return owned.ok ? owned : { response: owned.response };
}

function brandCodeOf(owned) {
  return String(owned?.brand?.brand_unique_code || owned?.brand?.brandUniqueCode || '').trim();
}

async function designerContext(env, auth, brandId) {
  const owned = await requireBrand(env, auth, brandId);
  if (owned.response) return owned;
  const brandCode = brandCodeOf(owned);
  if (!brandCode) {
    return { response: jsonError(409, 'brand_code_missing', 'This brand has no unique code yet.') };
  }
  return { brandId, brandCode, brand: owned.brand };
}

async function readSiteKind(env, clientId, brandId, brand) {
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const raw = settings?.site_type || brand?.site_type || brand?.raw?.site_type || '';
  return storedSiteTypeToDesigner(raw);
}

function brandHostOf(brand, settings) {
  const raw = settings?.domain || settings?.subdomain || brand?.hostname || brand?.domain || '';
  return String(raw || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
}

function normalizeDraft(raw = {}, { siteKind = 'ecommerce', brandHost = '' } = {}) {
  const blocks = orderBlocks(normalizeDesignBlocks(raw?.blocks || []));
  const seo = buildSeoMetadata({
    title: raw?.title || '',
    summary: raw?.summary || '',
    siteKind,
    blocks,
    brandHost,
    category: raw?.category || 'general',
    imageUrl: raw?.thumbnail || '',
  });
  return {
    title: String(raw?.title || '').slice(0, 160),
    summary: String(raw?.summary || '').slice(0, 400),
    category: String(raw?.category || 'general').trim().toLowerCase() || 'general',
    site_kind: normalizeSiteKind(raw?.site_kind || raw?.siteKind || siteKind),
    thumbnail: String(raw?.thumbnail || '').slice(0, 500),
    keywords: Array.isArray(raw?.keywords) ? raw.keywords.slice(0, 20).map((k) => String(k).slice(0, 40)) : [],
    blocks,
    seo,
    shape: normalizeShapeMetadata(raw?.shape || {}),
    brand_host: brandHost,
    updated_at: new Date().toISOString(),
  };
}

async function readDraft(env, clientId, brandId) {
  const stored = await readKvJson(SITE_KV(env), draftKey(clientId, brandId), null);
  return stored && typeof stored === 'object' ? stored : null;
}

async function readPublished(env, clientId, brandId) {
  const stored = await readKvJson(SITE_KV(env), publishedKey(clientId, brandId), null);
  return stored && typeof stored === 'object' ? stored : null;
}

async function readHistory(env, clientId, brandId) {
  const stored = await readKvJson(SITE_KV(env), historyKey(clientId, brandId), null);
  return Array.isArray(stored) ? stored : [];
}

function publicDraft(draft) {
  if (!draft) return null;
  return {
    ...draft,
    serp: serpPreview(draft.seo || {}, { brandHost: draft.brand_host || '', category: draft.category || 'general' }),
  };
}

// ---------------------------------------------------------------------------
// No-Code mirror — identical record shape to sectionSite.syncNoCodePost.
// Duplicated (not imported) because sectionSite does not export it; keeping
// the two in sync is covered by worker/test/prompt6-designer.test.js.
// ---------------------------------------------------------------------------

function slugOf(value, fallback = '') {
  const slug = String(value === null || value === undefined ? '' : value)
    .trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 80);
  return /^[a-z0-9][a-z0-9-]{0,119}$/.test(slug) ? slug : fallback;
}

async function syncNoCodePost(env, brandCode, row) {
  if (!brandCode) return false;
  const kv = BRAND_KV(env);
  if (!kv || typeof kv.put !== 'function') return false;
  const category = slugOf(row?.category_slug || row?.category, 'general');
  const slug = slugOf(row?.slug) || slugOf(row?.id);
  if (!slug) return false;
  const indexPath = `posts_index:${brandCode}:${category}`;
  const postPath = `post:${brandCode}:${category}:${slug}`;
  const existingIndex = await readKvJson(kv, indexPath, []);
  const index = Array.isArray(existingIndex) ? existingIndex : [];
  const serial = Number(row.serial) > 0 ? Math.floor(Number(row.serial)) : index.length + 1;
  const productType = String(row.product_type || 'digital').toLowerCase();
  const record = {
    slug,
    category,
    title: row.title || '',
    body: row.content || '',
    price: Number(row.price) || 0,
    product_type: productType,
    product_category: productType === 'digital' ? 'edtech' : 'ecommerce',
    type: productType,
    thumb_url: row.thumbnail || '',
    buttons: Array.isArray(row?.digital_settings?.buttons) ? row.digital_settings.buttons.slice(0, 6) : [],
    seoTitle: row.seo_title || '',
    seoDescription: row.seo_description || '',
    seoKeywords: Array.isArray(row.seo_keywords) ? row.seo_keywords : [],
    og_image: row.og_image || row.thumbnail || '',
    isHidden: row.is_hidden === true,
    course_id: row.course_id || '',
    serial,
    updatedAt: Date.now(),
    // Prompt 6 shared safe blocks + SEO + ShapeShifter metadata. Older
    // storefront builds ignore these fields; the Designer renderer uses them.
    design_blocks: Array.isArray(row.design_blocks) ? row.design_blocks : [],
    design_seo: row.design_seo && typeof row.design_seo === 'object' ? row.design_seo : null,
    shape: row.shape && typeof row.shape === 'object' ? row.shape : { shape: 'none', radius_pct: 0 },
    rating: Number(row.rating) || 0,
    rating_count: Number(row.rating_count) || 0,
  };
  const summary = {
    slug,
    title: record.title,
    category,
    serial,
    thumb_url: record.thumb_url,
    type: record.type,
    product_category: record.product_category,
    price: record.price,
    isHidden: record.isHidden,
    course_id: record.course_id,
    rating: record.rating,
    rating_count: record.rating_count,
  };
  const next = [...index.filter((item) => String(item?.slug || '') !== slug), summary];
  const [postOk] = await Promise.all([
    writeKvJson(kv, postPath, record),
    writeKvJson(kv, indexPath, next),
  ]);
  return postOk;
}

// ---------------------------------------------------------------------------
// Rate limit (per brand, BRAND_KV window counter — protects DeepSeek 20 RPM)
// ---------------------------------------------------------------------------

async function checkRateLimit(env, brandCode) {
  const kv = BRAND_KV(env);
  const key = designerRateKey(brandCode);
  if (!kv || !key) return { ok: true, limited: false };
  const record = await readKvJson(kv, key, null);
  if (rateLimitExceeded(record)) {
    return {
      ok: false,
      limited: true,
      response: jsonError(429, 'designer_rate_limited', 'Designer generation is rate-limited per brand (max 3 runs per minute) to protect the AI quota. Please wait a moment and retry.'),
    };
  }
  await writeKvJson(kv, key, nextRateRecord(record));
  return { ok: true, limited: false };
}

// ---------------------------------------------------------------------------
// Route handlers
// ---------------------------------------------------------------------------

async function handleDesignerBootstrap({ env, auth, clientId, query }) {
  const brandId = String(query.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const siteKind = await readSiteKind(env, clientId, brandId, ctx.brand);
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const brandHost = brandHostOf(ctx.brand, settings);
  const draft = await readDraft(env, clientId, brandId);
  const published = await readPublished(env, clientId, brandId);
  return {
    ok: true,
    brand_unique_code: ctx.brandCode,
    site_kind: siteKind,
    composer: composerView(siteKind),
    credits: {
      full_generation: DESIGNER_CREDIT_FULL_GENERATION,
      single_block: DESIGNER_CREDIT_SINGLE_BLOCK,
    },
    model: '@cf/deepseek-ai/deepseek-v4.1-flash-1214',
    model_rpm: 20,
    draft: draft ? publicDraft(draft) : null,
    published: published ? publicDraft(published) : null,
    has_published: Boolean(published),
  };
}

async function handleDesignerExamples({ env, auth, clientId, query }) {
  const brandId = String(query.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const siteKind = normalizeSiteKind(query.site_kind || await readSiteKind(env, clientId, brandId, ctx.brand));
  return {
    ok: true,
    site_kind: siteKind,
    composer: composerView(siteKind),
    templates: [exampleTemplates(siteKind), exampleTemplates(siteKind === 'edtech' ? 'ecommerce' : 'edtech')],
  };
}

async function handleDesignerLoadExample({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const siteKind = normalizeSiteKind(body?.site_kind || await readSiteKind(env, clientId, brandId, ctx.brand));
  const loaded = loadExampleTemplate(siteKind, { includeCustomCode: body?.include_custom_code === true });
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const draft = normalizeDraft({
    title: loaded.title,
    summary: loaded.summary,
    category: 'general',
    site_kind: siteKind,
    blocks: loaded.blocks,
  }, { siteKind, brandHost: brandHostOf(ctx.brand, settings) });
  const ok = await writeKvJson(SITE_KV(env), draftKey(clientId, brandId), draft);
  if (!ok) return jsonError(503, 'kv_write_failed', 'The example draft could not be saved.');
  return { ok: true, draft: publicDraft(draft), site_kind: siteKind, composer: composerView(siteKind) };
}

async function handleDesignerSaveDraft({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const brandHost = brandHostOf(ctx.brand, settings);
  const siteKind = normalizeSiteKind(body?.site_kind || await readSiteKind(env, clientId, brandId, ctx.brand));
  const incoming = body?.draft && typeof body.draft === 'object' ? body.draft : body;
  const draft = normalizeDraft({ ...incoming, site_kind: siteKind }, { siteKind, brandHost });
  // A draft may be saved with violations (the editor shows them live), but
  // the response always reports the red-alert verdict so the UI can block
  // Publish. Save itself never publishes.
  const verdict = validateDesignBlocks(draft.blocks, { brandHost });
  const ok = await writeKvJson(SITE_KV(env), draftKey(clientId, brandId), draft);
  if (!ok) return jsonError(503, 'kv_write_failed', 'The draft could not be saved.');
  return {
    ok: true,
    saved: true,
    published: false,
    valid: verdict.ok === true,
    red_alert: verdict.ok ? null : { code: verdict.code, message: verdict.message, field: verdict.field || null },
    draft: publicDraft(draft),
  };
}

async function handleDesignerValidate({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const brandHost = brandHostOf(ctx.brand, settings);
  const incoming = body?.draft && typeof body.draft === 'object' ? body.draft : body;
  const siteKind = normalizeSiteKind(incoming?.site_kind || await readSiteKind(env, clientId, brandId, ctx.brand));
  const draft = normalizeDraft({ ...incoming, site_kind: siteKind }, { siteKind, brandHost });
  const verdict = validateDesignBlocks(draft.blocks, { brandHost });
  const publishable = assertPublishable({ ...draft, brand_host: brandHost });
  return {
    ok: true,
    valid: verdict.ok === true && publishable.ok === true,
    red_alert: verdict.ok ? (publishable.ok ? null : { code: publishable.code, message: publishable.message }) : { code: verdict.code, message: verdict.message, field: verdict.field || null },
    seo: draft.seo,
    serp: serpPreview(draft.seo, { brandHost, category: draft.category }),
  };
}

async function handleDesignerPublish({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const brandHost = brandHostOf(ctx.brand, settings);
  const stored = body?.draft && typeof body.draft === 'object'
    ? normalizeDraft(body.draft, { siteKind: normalizeSiteKind(body.draft.site_kind || body.site_kind), brandHost })
    : await readDraft(env, clientId, brandId);
  if (!stored) return jsonError(404, 'draft_not_found', 'No designer draft exists for this brand yet.');
  const draft = normalizeDraft(stored, { siteKind: stored.site_kind || 'ecommerce', brandHost });
  const verdict = assertPublishable({ ...draft, brand_host: brandHost });
  if (!verdict.ok) {
    // Structured red alert — Save/Publish is BLOCKED with the exact violation.
    return jsonError(422, verdict.code || 'designer_validation_failed', verdict.message || 'The draft failed validation.', {
      red_alert: true,
      field: verdict.field || null,
    });
  }
  const fields = draftToPostFields(draft, {});
  const row = normalizePostRow({
    brand_id: brandId,
    title: fields.title,
    slug: fields.slug,
    category_slug: fields.category_slug,
    content: fields.content,
    thumbnail: fields.thumbnail,
    product_type: fields.product_type,
    summary: fields.summary,
    seo_title: fields.seo_title,
    seo_description: fields.seo_description,
    seo_keywords: fields.seo_keywords,
    og_image: fields.og_image,
    design_blocks: fields.design_blocks,
    design_seo: fields.design_seo,
    shape: fields.shape,
    digital_settings: {
      design_blocks: fields.design_blocks,
      design_seo: fields.design_seo,
      shape: fields.shape,
      designer_published_at: fields.updated_at,
    },
  });
  const saved = await upsertDocumentRow(SITE_KV(env), sectionKey('site', clientId, 'posts', brandId), row);
  const mirrored = await syncNoCodePost(env, ctx.brandCode, saved).catch(() => false);
  // Snapshot as the published version; keep the previous one for rollback.
  const previous = await readPublished(env, clientId, brandId);
  const history = await readHistory(env, clientId, brandId);
  const nextHistory = previous ? [previous, ...history].slice(0, 10) : history.slice(0, 10);
  await writeKvJson(SITE_KV(env), historyKey(clientId, brandId), nextHistory);
  const publishedDraft = { ...draft, published_at: fields.updated_at, post_slug: saved.slug };
  await writeKvJson(SITE_KV(env), publishedKey(clientId, brandId), publishedDraft);
  return {
    ok: true,
    published: true,
    post: { id: saved.id, slug: saved.slug, title: saved.title },
    nocode_synced: mirrored === true,
    draft: publicDraft(publishedDraft),
  };
}

async function handleDesignerRollback({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const history = await readHistory(env, clientId, brandId);
  const previous = history[0] || null;
  if (!previous) return jsonError(404, 'no_previous_version', 'There is no previous published version to roll back to.');
  const settings = await readSettings(SITE_KV(env), settingsKey(clientId, brandId)).catch(() => null);
  const brandHost = brandHostOf(ctx.brand, settings);
  const draft = normalizeDraft(previous, { siteKind: previous.site_kind || 'ecommerce', brandHost });
  const verdict = assertPublishable({ ...draft, brand_host: brandHost });
  if (!verdict.ok) {
    return jsonError(422, verdict.code || 'designer_validation_failed', verdict.message || 'The previous version failed validation and cannot be restored.', { red_alert: true });
  }
  const fields = draftToPostFields(draft, {});
  const row = normalizePostRow({
    brand_id: brandId,
    title: fields.title,
    slug: fields.slug,
    category_slug: fields.category_slug,
    content: fields.content,
    thumbnail: fields.thumbnail,
    product_type: fields.product_type,
    summary: fields.summary,
    seo_title: fields.seo_title,
    seo_description: fields.seo_description,
    seo_keywords: fields.seo_keywords,
    og_image: fields.og_image,
    design_blocks: fields.design_blocks,
    design_seo: fields.design_seo,
    shape: fields.shape,
    digital_settings: {
      design_blocks: fields.design_blocks,
      design_seo: fields.design_seo,
      shape: fields.shape,
      designer_rolled_back_at: fields.updated_at,
    },
  });
  const saved = await upsertDocumentRow(SITE_KV(env), sectionKey('site', clientId, 'posts', brandId), row);
  const mirrored = await syncNoCodePost(env, ctx.brandCode, saved).catch(() => false);
  const current = await readPublished(env, clientId, brandId);
  const nextHistory = [current, ...history.slice(1)].filter(Boolean).slice(0, 10);
  await writeKvJson(SITE_KV(env), historyKey(clientId, brandId), nextHistory);
  await writeKvJson(SITE_KV(env), publishedKey(clientId, brandId), { ...draft, published_at: fields.updated_at, post_slug: saved.slug });
  await writeKvJson(SITE_KV(env), draftKey(clientId, brandId), draft);
  return {
    ok: true,
    rolled_back: true,
    post: { id: saved.id, slug: saved.slug, title: saved.title },
    nocode_synced: mirrored === true,
    draft: publicDraft(draft),
  };
}

// AI generation is delegated to the durable Cloudflare Workflow on
// socialagent-ai-worker. The Workflow binding name is DESIGNER_WORKFLOW; the
// worker entry must export the workflow class (see ai-worker/worker-entry.js).
// Credits are charged by the Workflow steps (35 full / 12 single block)
// through the existing credit DO — never here.
async function handleDesignerGenerate({ env, auth, clientId, body }) {
  const brandId = String(body?.brand_id || '').trim();
  const ctx = await designerContext(env, auth, brandId);
  if (ctx.response) return ctx.response;
  const workflow = env?.DESIGNER_WORKFLOW;
  if (!workflow || typeof workflow.create !== 'function') {
    return jsonError(503, 'workflow_unavailable', 'The AI Designer workflow is not configured on this deployment yet. Draft editing, examples and publishing still work.');
  }
  const limited = await checkRateLimit(env, ctx.brandCode);
  if (limited.response) return limited.response;
  const siteKind = normalizeSiteKind(body?.site_kind || await readSiteKind(env, clientId, brandId, ctx.brand));
  const singleBlock = body?.block_id ? true : false;
  // Single-block regeneration replaces exactly one block of the saved draft;
  // the Workflow needs the current blocks to splice the replacement in.
  let existingBlocks = [];
  if (singleBlock) {
    const currentDraft = await readDraft(env, clientId, brandId).catch(() => null);
    existingBlocks = normalizeDesignBlocks(currentDraft?.blocks || []);
  }
  const instance = await workflow.create({
    id: `designer-${ctx.brandCode}-${Date.now()}`,
    params: {
      brand_code: ctx.brandCode,
      client_id: clientId,
      brand_id: brandId,
      site_kind: siteKind,
      mode: singleBlock ? 'single_block' : 'full',
      prompt: String(body?.prompt || '').slice(0, 2000),
      title: String(body?.title || '').slice(0, 160),
      language: body?.language === 'bn' ? 'bn' : 'en',
      category: slugOf(body?.category, 'general') || 'general',
      block_id: String(body?.block_id || ''),
      existing_blocks: existingBlocks,
      credits: singleBlock ? DESIGNER_CREDIT_SINGLE_BLOCK : DESIGNER_CREDIT_FULL_GENERATION,
    },
  });
  return {
    ok: true,
    workflow_id: instance?.id || '',
    status: 'running',
    credits_cost: singleBlock ? DESIGNER_CREDIT_SINGLE_BLOCK : DESIGNER_CREDIT_FULL_GENERATION,
    note: 'Generation runs as a durable Cloudflare Workflow (4 steps). Poll the designer bootstrap route — the finished draft appears there and is never auto-published.',
  };
}

export const DESIGNER_READ_ROUTES = [
  { method: 'GET', path: '/designer/bootstrap', handler: handleDesignerBootstrap },
  { method: 'GET', path: '/designer/examples', handler: handleDesignerExamples },
];

export const DESIGNER_WRITE_ROUTES = [
  { method: 'POST', path: '/designer/load-example', handler: handleDesignerLoadExample },
  { method: 'POST', path: '/designer/draft', handler: handleDesignerSaveDraft },
  { method: 'POST', path: '/designer/validate', handler: handleDesignerValidate },
  { method: 'POST', path: '/designer/publish', handler: handleDesignerPublish },
  { method: 'POST', path: '/designer/rollback', handler: handleDesignerRollback },
  { method: 'POST', path: '/designer/generate', handler: handleDesignerGenerate },
];

// Pure helpers exported for tests / the Workflow steps.
export {
  draftKey,
  publishedKey,
  historyKey,
  normalizeDraft,
  syncNoCodePost,
  checkRateLimit,
};

export default {
  DESIGNER_READ_ROUTES,
  DESIGNER_WRITE_ROUTES,
};
