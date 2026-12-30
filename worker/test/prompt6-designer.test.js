// Prompt 6 — Cloudflare Workflow AI Post & Page Designer.
//
// Covers: social-domain allowlist (red alerts), custom HTML/CSS safety
// validator, website-type gating (E-commerce vs EdTech composers), credit
// charging (35 full / 12 single-block through the existing credit DO core),
// DeepSeek model + 20 RPM per-brand rate guard, ShapeShifter crop math and
// metadata fallback, draft/publish/rollback invariants, tenant isolation
// (401/403 via assertBrandOwned), Workflow step structure (exactly four
// durable steps), and clientTemplate <-> standalone worker byte sync.
//
//   cd worker && node --test test/prompt6-designer.test.js

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  DESIGNER_CREDIT_FULL_GENERATION,
  DESIGNER_CREDIT_SINGLE_BLOCK,
  DESIGNER_MODEL,
  DESIGNER_MODEL_RPM,
  assertPublishable,
  buildSeoMetadata,
  canvasShapeGeometry,
  circleCropRect,
  composerView,
  designerRateKey,
  designerSiteTypeToStored,
  draftToPostFields,
  exampleTemplates,
  isInternalPath,
  isSocialHost,
  loadExampleTemplate,
  nextRateRecord,
  normalizeDesignBlocks,
  normalizeShapeMetadata,
  normalizeSiteKind,
  orderBlocks,
  rateLimitExceeded,
  roundRadiusPct,
  shapeCss,
  storedSiteTypeToDesigner,
  validateCustomCode,
  validateDesignBlocks,
  validateJsonLd,
  validatePostLinks,
  validateSocialLink,
} from '../shared/designerCore.js';
import {
  DESIGNER_READ_ROUTES,
  DESIGNER_WRITE_ROUTES,
  checkRateLimit,
  draftKey,
  historyKey,
  normalizeDraft,
  publishedKey,
  syncNoCodePost,
} from '../shared/sectionDesigner.js';
import { normalizePostRow, sectionKey } from '../shared/sectionStore.js';
import { assertBrandOwned } from '../shared/sectionRuntime.js';
import { consumeCredits, normalizeCreditRecord } from '../shared/aiCredits.js';
import { handleCreditOp } from '../ai-worker/src/credit-core.js';
import {
  buildLayoutPrompt,
  chargeDesignerCredits,
  designerDraftKey,
  generateLayout,
  loadDesignerContext,
  regenerateSingleBlock,
  runDesignerPipeline,
} from '../ai-worker/src/designer-workflow-core.js';
import { buildClientWorkerSource } from '../middle-worker/src/clientTemplate.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..', '..');

const CLIENT_ID = 'client-owner-1';
const OTHER_CLIENT = 'client-other-2';
const BRAND_ID = 'brand-1';
const BRAND_CODE = 'acme-shop';

function makeKv(seed = {}) {
  const store = new Map(Object.entries(seed).map(([key, value]) => [
    key,
    typeof value === 'string' ? value : JSON.stringify(value),
  ]));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '', limit = 1000 } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).slice(0, limit).map((name) => ({ name })),
        list_complete: true,
        cursor: '',
      };
    },
  };
}

function makeStorage(seed = null) {
  let value = seed;
  return {
    async get() { return value; },
    async put(_key, next) { value = next; },
    snapshot() { return value; },
  };
}

// Fake Durable Object namespace backed by the real credit-core state machine,
// so credits.js helpers run against the exact production logic.
function makeCreditNamespace(initialCredits = 3000) {
  const storages = new Map();
  const storageFor = (name) => {
    if (!storages.has(name)) {
      const record = normalizeCreditRecord({ brand_unique_code: name.replace(/^credits:/, ''), credits: initialCredits });
      storages.set(name, makeStorage(record));
    }
    return storages.get(name);
  };
  return {
    idFromName(name) { return name; },
    get(name) {
      const storage = storageFor(name);
      return {
        async fetch(request) {
          const url = new URL(request.url);
          const brandCode = url.searchParams.get('brand') || '';
          const payload = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
          const { status, body } = await handleCreditOp(storage, url.pathname, payload, brandCode);
          return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
        },
      };
    },
    storages,
  };
}

function designerEnv({ credits = 3000, aiResponse = null } = {}) {
  const siteKv = makeKv();
  const brandKv = makeKv({
    [`brand:${CLIENT_ID}:${BRAND_ID}`]: {
      id: BRAND_ID,
      client_id: CLIENT_ID,
      brand_unique_code: BRAND_CODE,
      name: 'Acme Shop',
      site_type: 'ecommerce',
    },
    [`brand:${BRAND_CODE}`]: {
      brand_unique_code: BRAND_CODE,
      name: 'Acme Shop',
      site_type: 'ecommerce',
      raw: { site_type: 'ecommerce' },
    },
    [`posts_cats:${BRAND_CODE}`]: ['general'],
    [`posts_index:${BRAND_CODE}:general`]: [
      { slug: 'red-shoes', title: 'Red Shoes', category: 'general', price: 999 },
    ],
    [`post:${BRAND_CODE}:general:red-shoes`]: {
      slug: 'red-shoes', title: 'Red Shoes', category: 'general', price: 999, product_type: 'physical',
    },
  });
  return {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    BRAND_KV: brandKv,
    AI_CREDITS_DO: makeCreditNamespace(credits),
    AI: aiResponse === null ? undefined : {
      async run() { return { response: typeof aiResponse === 'string' ? aiResponse : JSON.stringify(aiResponse) }; },
    },
    DESIGNER_MODEL,
  };
}

function authFor(clientId = CLIENT_ID) {
  return { ok: true, clientId, email: 'owner@example.com', payload: null };
}

function routeHandler(routes, method, routePath) {
  const route = routes.find((entry) => entry.method === method && entry.path === routePath);
  assert.ok(route, `missing route ${method} ${routePath}`);
  return route.handler;
}

// ---------------------------------------------------------------------------
// 1. Social-domain link allowlist
// ---------------------------------------------------------------------------

test('social allowlist: platform + subdomain links pass, arbitrary external links are red alerts', () => {
  assert.equal(isSocialHost('facebook.com'), true);
  assert.equal(isSocialHost('m.facebook.com'), true);
  assert.equal(isSocialHost('www.youtube.com'), true);
  assert.equal(isSocialHost('rumble.com'), true);
  assert.equal(isSocialHost('t.me'), true);
  assert.equal(isSocialHost('example.com'), false);
  assert.equal(isSocialHost('evil-facebook.com'), false);
  assert.equal(isSocialHost('facebook.com.evil.com'), false);

  assert.equal(validateSocialLink('https://facebook.com/acme', { field: 'cta_url' }).ok, true);
  assert.equal(validateSocialLink('https://youtu.be/abc', { field: 'cta_url' }).kind, 'social');
  assert.equal(validateSocialLink('/shop', { field: 'cta_url' }).kind, 'internal');
  assert.equal(validateSocialLink('#top', { field: 'cta_url' }).ok, true);
  assert.equal(validateSocialLink('mailto:hi@acme.example', { field: 'cta_url' }).ok, true);

  const blocked = validateSocialLink('https://spammy-shop.example.com/buy', { field: 'cta_url' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.red_alert, true);
  assert.equal(blocked.code, 'non_social_link');
  assert.equal(blocked.field, 'cta_url');

  const protoRelative = validateSocialLink('//example.com/x', { field: 'cta_url' });
  assert.equal(protoRelative.ok, false);
  assert.equal(protoRelative.code, 'non_social_link');

  const jsScheme = validateSocialLink('javascript:alert(1)', { field: 'cta_url' });
  assert.equal(jsScheme.ok, false);
  assert.equal(jsScheme.code, 'unsafe_link_scheme');

  const dataHtml = validateSocialLink('data:text/html,<script>1</script>', { field: 'cta_url' });
  assert.equal(dataHtml.ok, false);
  assert.equal(dataHtml.code, 'unsafe_link_scheme');

  // Brand host links count as internal.
  assert.equal(validateSocialLink('https://shop.acme.com/x', { brandHost: 'acme.com' }).ok, true);
  assert.equal(isInternalPath('/category/general'), true);
  assert.equal(isInternalPath('https://example.com'), false);
});

test('validatePostLinks scans plain-text URLs and HTML href/src attributes', () => {
  const ok = validatePostLinks({
    texts: [{ field: 'post_body.body', value: 'Follow us https://facebook.com/acme for offers' }],
    html: '<a href="/shop">Shop</a>',
  });
  assert.equal(ok.ok, true);
  assert.ok(ok.checked >= 2);

  const badText = validatePostLinks({
    texts: [{ field: 'post_body.body', value: 'Buy cheap at https://deals.example.com/x now' }],
  });
  assert.equal(badText.ok, false);
  assert.equal(badText.code, 'non_social_link');

  const badHtml = validatePostLinks({ html: '<a href="https://example.com/steal">click</a>' });
  assert.equal(badHtml.ok, false);
  assert.equal(badHtml.field, 'html');
});

// ---------------------------------------------------------------------------
// 2. Custom HTML/CSS/Tailwind safety validator
// ---------------------------------------------------------------------------

test('custom code validator rejects script/handlers/global CSS/non-social iframes, allows clean markup', () => {
  assert.equal(validateCustomCode('<section class="p6-safe"><h2>Offer</h2><p>Text</p></section>').ok, true);
  assert.equal(validateCustomCode('<div class="p6-block" style="max-width:100%">ok</div>').ok, true);
  assert.equal(validateCustomCode('<iframe src="https://www.youtube.com/embed/abc"></iframe>').ok, true);

  const cases = [
    ['<script>alert(1)</script>', 'forbidden_tag'],
    ['<div onclick="steal()">x</div>', 'inline_handler'],
    ['<img src=x onerror=alert(1)>', 'inline_handler'],
    ['<a href="javascript:alert(1)">x</a>', 'unsafe_scheme'],
    ['<a href="data:text/html;base64,PHNjcmlwdD4=">x</a>', 'unsafe_scheme'],
    ['<style>body{margin:0}</style>', 'forbidden_tag'],
    ['<div style="* { box-sizing: border-box }">x</div>', 'unscoped_global_css'],
    ['<iframe src="https://example.com/embed"></iframe>', 'non_social_iframe'],
    ['<iframe srcdoc="<p>hi</p>"></iframe>', 'forbidden_attribute'],
    ['<form action="https://facebook.com/x"><p>f</p></form>', 'forbidden_tag'],
    ['<a href="https://example.com/x">x</a>', 'non_social_link'],
    ['<div style="width: 2400px">x</div>', 'layout_overflow'],
  ];
  for (const [code, expected] of cases) {
    const verdict = validateCustomCode(code);
    assert.equal(verdict.ok, false, `expected rejection for: ${code}`);
    assert.equal(verdict.red_alert, true);
    assert.equal(verdict.code, expected, `code for: ${code}`);
  }
});

// ---------------------------------------------------------------------------
// 3. Website-type gating + block schema
// ---------------------------------------------------------------------------

test('composer gating: ecommerce sees ecommerce only; edtech sees edtech + ecommerce side button', () => {
  assert.deepEqual(composerView('ecommerce'), {
    site_kind: 'ecommerce', primary: 'ecommerce', show_ecommerce_side_button: false, composers: ['ecommerce'],
  });
  const edtech = composerView('edtech');
  assert.equal(edtech.primary, 'edtech');
  assert.equal(edtech.show_ecommerce_side_button, true);
  assert.deepEqual(edtech.composers, ['edtech', 'ecommerce']);

  // Stored storefront kind mapping: digital <-> edtech.
  assert.equal(designerSiteTypeToStored('edtech'), 'digital');
  assert.equal(designerSiteTypeToStored('ecommerce'), 'ecommerce');
  assert.equal(storedSiteTypeToDesigner('digital'), 'edtech');
  assert.equal(storedSiteTypeToDesigner('ecommerce'), 'ecommerce');
  assert.equal(normalizeSiteKind('digital'), 'edtech');
  assert.equal(normalizeSiteKind('course'), 'edtech');
  assert.equal(normalizeSiteKind('shop'), 'ecommerce');
});

test('block normalization clamps unknown types, orders top/middle/bottom, validates links per block', () => {
  const blocks = normalizeDesignBlocks([
    { type: 'cta', placement: 'bottom', heading: 'Bottom' },
    { type: 'hero', placement: 'top', heading: 'Top' },
    { type: 'mystery-widget', placement: 'middle', heading: 'Fallback' },
    { type: 'feature_grid', placement: 'middle', columns: 99, items: ['a', 'b'] },
  ]);
  assert.equal(blocks[2].type, 'post_body', 'unknown block type falls back to post_body');
  assert.equal(blocks[3].columns, 4, 'columns clamped to 4');
  assert.deepEqual(orderBlocks(blocks).map((b) => b.placement), ['top', 'middle', 'middle', 'bottom']);

  const badLink = validateDesignBlocks([{ type: 'cta', cta_url: 'https://example.com/buy' }]);
  assert.equal(badLink.ok, false);
  assert.equal(badLink.code, 'non_social_link');

  const goodLink = validateDesignBlocks([{ type: 'cta', cta_url: 'https://facebook.com/acme', body: 'See https://youtube.com/watch?v=1' }]);
  assert.equal(goodLink.ok, true);

  const badCode = validateDesignBlocks([{ type: 'custom_safe_code', code: '<script>x</script>' }]);
  assert.equal(badCode.ok, false);
  assert.equal(badCode.code, 'forbidden_tag');
});

// ---------------------------------------------------------------------------
// 4. SEO metadata + JSON-LD
// ---------------------------------------------------------------------------

test('SEO metadata builds valid JSON-LD (Product / Course / FAQPage) and SERP fields', () => {
  const product = buildSeoMetadata({
    title: 'Red Shoes', summary: 'Comfy red shoes', siteKind: 'ecommerce',
    blocks: [{ type: 'pricing', price: 999, currency: 'BDT' }], brandHost: 'acme.com', category: 'general',
  });
  assert.equal(product.slug, 'red-shoes');
  assert.equal(product.json_ld_valid, true);
  assert.equal(product.json_ld_type, 'Product');
  assert.equal(product.json_ld.offers.price, 999);
  assert.equal(validateJsonLd(product.json_ld).ok, true);

  const course = buildSeoMetadata({
    title: 'Math Course', summary: 'Learn math', siteKind: 'edtech',
    blocks: [], brandHost: 'acme.com', category: 'courses',
  });
  assert.equal(course.json_ld_type, 'Course');
  assert.equal(course.json_ld_valid, true);

  const faq = buildSeoMetadata({
    title: 'FAQ Post', summary: 'Answers', siteKind: 'ecommerce',
    blocks: [{ type: 'faq', faqs: [{ q: 'How?', a: 'Easy.' }] }], brandHost: 'acme.com',
  });
  assert.equal(faq.json_ld_type, 'FAQPage');
  assert.equal(faq.json_ld_valid, true);

  assert.equal(validateJsonLd({ '@context': 'https://schema.org', '@type': 'Product' }).ok, false);
  assert.equal(validateJsonLd({ '@context': 'http://schema.org', '@type': 'Product', name: 'x' }).ok, false);
  assert.equal(validateJsonLd(null).ok, false);
});

// ---------------------------------------------------------------------------
// 5. Built-in examples
// ---------------------------------------------------------------------------

test('example templates exist for both site types and pass validation', () => {
  for (const kind of ['ecommerce', 'edtech']) {
    const template = exampleTemplates(kind);
    assert.equal(template.site_kind, kind);
    assert.ok(template.blocks.length >= 4);
    assert.equal(validateDesignBlocks(template.blocks).ok, true, `${kind} example must validate clean`);
    const loaded = loadExampleTemplate(kind, { includeCustomCode: true });
    assert.equal(validateDesignBlocks(loaded.blocks).ok, true);
    assert.ok(loaded.blocks.some((b) => b.type === 'custom_safe_code'));
  }
  assert.ok(exampleTemplates('ecommerce').blocks.some((b) => b.type === 'product_showcase'));
  assert.ok(exampleTemplates('edtech').blocks.some((b) => b.type === 'course_showcase'));
});

// ---------------------------------------------------------------------------
// 6. Credits (35 full / 12 single-block) through the existing DO core
// ---------------------------------------------------------------------------

test('consumeCredits is atomic: 35/12 charges, no partial charge, never negative', () => {
  assert.equal(DESIGNER_CREDIT_FULL_GENERATION, 35);
  assert.equal(DESIGNER_CREDIT_SINGLE_BLOCK, 12);

  const wallet = normalizeCreditRecord({ credits: 100 });
  const full = consumeCredits(wallet, DESIGNER_CREDIT_FULL_GENERATION);
  assert.equal(full.ok, true);
  assert.equal(full.charged, 35);
  assert.equal(full.record.credits, 65);

  const single = consumeCredits(full.record, DESIGNER_CREDIT_SINGLE_BLOCK);
  assert.equal(single.ok, true);
  assert.equal(single.record.credits, 53);

  const poor = consumeCredits(normalizeCreditRecord({ credits: 10 }), DESIGNER_CREDIT_FULL_GENERATION);
  assert.equal(poor.ok, false);
  assert.equal(poor.charged, 0);
  assert.equal(poor.record.credits, 10, 'refused charge leaves the wallet untouched');

  assert.equal(consumeCredits(wallet, 0).ok, false);
  assert.equal(consumeCredits(wallet, -5).ok, false);
});

test('credit DO /consume-n charges 35 then 12 and refuses when the wallet is short', async () => {
  const storage = makeStorage(normalizeCreditRecord({ credits: 40, brand_unique_code: BRAND_CODE }));
  const full = await handleCreditOp(storage, 'consume-n', { amount: 35 }, BRAND_CODE);
  assert.equal(full.body.ok, true);
  assert.equal(full.body.charged, 35);
  assert.equal(full.body.record.credits, 5);

  const refused = await handleCreditOp(storage, 'consume-n', { amount: 12 }, BRAND_CODE);
  assert.equal(refused.body.ok, false);
  assert.equal(refused.body.charged, 0);
  assert.equal(storage.snapshot().credits, 5);
});

// ---------------------------------------------------------------------------
// 7. DeepSeek model + per-brand rate guard (20 RPM)
// ---------------------------------------------------------------------------

test('model is the DeepSeek flash coding model with a 20 RPM quota guard', async () => {
  assert.equal(DESIGNER_MODEL, '@cf/deepseek-ai/deepseek-v4.1-flash-1214');
  assert.equal(DESIGNER_MODEL_RPM, 20);
  assert.equal(designerRateKey(BRAND_CODE), `designer:rate:${BRAND_CODE}`);

  const now = 1_700_000_000_000;
  assert.equal(rateLimitExceeded(null, now), false);
  assert.equal(rateLimitExceeded({ window_start: now, count: 2 }, now), false);
  assert.equal(rateLimitExceeded({ window_start: now, count: 3 }, now), true);
  assert.equal(rateLimitExceeded({ window_start: now - 61_000, count: 99 }, now), false, 'window resets after 60s');
  assert.deepEqual(nextRateRecord(null, now), { window_start: now, count: 1 });
  assert.deepEqual(nextRateRecord({ window_start: now, count: 1 }, now), { window_start: now, count: 2 });

  // Route-level guard: 3 generations per minute per brand, then 429.
  const env = designerEnv();
  for (let i = 0; i < 3; i += 1) {
    const verdict = await checkRateLimit(env, BRAND_CODE);
    assert.equal(verdict.ok, true, `run ${i + 1} within quota`);
  }
  const limited = await checkRateLimit(env, BRAND_CODE);
  assert.equal(limited.ok, false);
  assert.equal(limited.limited, true);
});

// ---------------------------------------------------------------------------
// 8. ShapeShifter math + metadata fallback
// ---------------------------------------------------------------------------

test('ShapeShifter: slider 0-100 maps to 0-50% radius; circle diameter is min(w,h); CSS fallback is scoped', () => {
  assert.equal(roundRadiusPct(0), 0);
  assert.equal(roundRadiusPct(100), 50);
  assert.equal(roundRadiusPct(40), 20);
  assert.equal(roundRadiusPct(150), 50);
  assert.equal(roundRadiusPct(-10), 0);

  assert.deepEqual(circleCropRect(800, 600), {
    diameter: 600, radius: 300, offset_x: 100, offset_y: 0, width: 800, height: 600,
  });
  assert.equal(circleCropRect(400, 900).diameter, 400);
  assert.equal(circleCropRect(0, 0).diameter, 0);

  assert.deepEqual(normalizeShapeMetadata({ shape: 'circle' }), { shape: 'circle', radius_pct: 50 });
  assert.deepEqual(normalizeShapeMetadata({ shape: 'round', slider: 40 }), { shape: 'round', radius_pct: 20 });
  assert.deepEqual(normalizeShapeMetadata({}), { shape: 'none', radius_pct: 0 });

  assert.match(shapeCss({ shape: 'circle' }), /border-radius:50%/);
  // radius_pct is stored on the 0-100 slider scale; CSS maps it to 0-50%.
  assert.match(shapeCss({ shape: 'round', radius_pct: 40 }), /border-radius:20%/);
  assert.doesNotMatch(shapeCss({ shape: 'circle' }), /(^|[;{]\s*)(html|body|\*|:root)\s*[,{]/);

  const geo = canvasShapeGeometry({ width: 800, height: 600, shape: 'circle' });
  assert.equal(geo.draw_width, 600);
  assert.equal(geo.offset_x, 100);
});

// ---------------------------------------------------------------------------
// 9. Draft / publish / rollback invariants
// ---------------------------------------------------------------------------

test('draft->post fields carry blocks+seo+shape; publishable check blocks red alerts and empty drafts', () => {
  const draft = normalizeDraft({
    title: 'Launch Post', summary: 'A launch', category: 'general', site_kind: 'ecommerce',
    blocks: [
      { type: 'hero', placement: 'top', heading: 'Hello', cta_label: 'Shop', cta_url: '/shop' },
      { type: 'product_showcase', placement: 'middle', item_slugs: ['red-shoes'] },
    ],
    shape: { shape: 'round', slider: 60 },
  }, { siteKind: 'ecommerce', brandHost: 'acme.com' });

  assert.equal(assertPublishable({ ...draft, brand_host: 'acme.com' }).ok, true);

  const fields = draftToPostFields(draft, {});
  assert.equal(fields.product_type, 'physical');
  assert.equal(fields.design_blocks.length, 2);
  assert.equal(fields.design_seo.slug, 'launch-post');
  assert.deepEqual(fields.shape, { shape: 'round', radius_pct: 15 });
  assert.match(fields.content, /Hello/);

  const edtechFields = draftToPostFields(normalizeDraft({
    title: 'Course Post', blocks: [{ type: 'hero', heading: 'Learn' }], site_kind: 'edtech',
  }, { siteKind: 'edtech' }), {});
  assert.equal(edtechFields.product_type, 'digital', 'edtech maps to stored digital type');

  const badDraft = normalizeDraft({
    title: 'Bad', blocks: [{ type: 'cta', cta_url: 'https://example.com/buy' }],
  }, { siteKind: 'ecommerce' });
  const blocked = assertPublishable({ ...badDraft, brand_host: 'acme.com' });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.red_alert, true);

  assert.equal(assertPublishable({ title: '', blocks: [] }).ok, false);
  assert.equal(assertPublishable(null).ok, false);
});

test('normalizePostRow preserves design_blocks/design_seo/shape for the No-Code mirror', () => {
  const row = normalizePostRow({
    brand_id: BRAND_ID, title: 'T', slug: 't', design_blocks: [{ type: 'hero' }],
    design_seo: { slug: 't' }, shape: { shape: 'circle', radius_pct: 50 },
  });
  assert.equal(row.design_blocks.length, 1);
  assert.equal(row.design_seo.slug, 't');
  assert.equal(row.shape.shape, 'circle');

  const plain = normalizePostRow({ brand_id: BRAND_ID, title: 'Plain', slug: 'plain' });
  assert.deepEqual(plain.design_blocks, []);
  assert.equal(plain.design_seo, null);
});

test('KV keys reuse the existing section pattern (no new namespaces)', () => {
  assert.equal(draftKey(CLIENT_ID, BRAND_ID), sectionKey('site', CLIENT_ID, 'designer_draft', BRAND_ID));
  assert.equal(publishedKey(CLIENT_ID, BRAND_ID), `section:site:${CLIENT_ID}:${BRAND_ID}:designer_published`);
  assert.equal(historyKey(CLIENT_ID, BRAND_ID), `section:site:${CLIENT_ID}:${BRAND_ID}:designer_history`);
  assert.equal(designerDraftKey(CLIENT_ID, BRAND_ID), draftKey(CLIENT_ID, BRAND_ID));
});

// ---------------------------------------------------------------------------
// 10. Tenant isolation (401/403) on Designer routes
// ---------------------------------------------------------------------------

test('tenant isolation: unauthenticated and cross-tenant brand access are rejected before any handler logic', async () => {
  const env = designerEnv();

  // 401 shape comes from requireSectionAuth in sectionRuntime (no session);
  // assertBrandOwned is the route-level guard every Designer handler runs.
  const missing = await assertBrandOwned(env, authFor(), '');
  assert.equal(missing.ok, false);
  assert.equal(missing.response.status, 400);

  const crossTenant = await assertBrandOwned(env, authFor(OTHER_CLIENT), BRAND_ID);
  assert.equal(crossTenant.ok, false);
  assert.equal(crossTenant.response.status, 404, 'brand owned by another client is invisible (404)');

  const ghost = await assertBrandOwned(env, authFor(), 'brand-that-does-not-exist');
  assert.equal(ghost.ok, false);
  assert.equal(ghost.response.status, 404);

  const owned = await assertBrandOwned(env, authFor(), BRAND_ID);
  assert.equal(owned.ok, true);
  assert.equal(owned.brand.brand_unique_code, BRAND_CODE);
});

test('bootstrap route returns composer gating + credit costs for the owning tenant only', async () => {
  const env = designerEnv();
  const bootstrap = routeHandler(DESIGNER_READ_ROUTES, 'GET', '/designer/bootstrap');

  const ok = await bootstrap({ env, auth: authFor(), clientId: CLIENT_ID, query: { brand_id: BRAND_ID } });
  assert.equal(ok.ok, true);
  assert.equal(ok.site_kind, 'ecommerce');
  assert.equal(ok.composer.primary, 'ecommerce');
  assert.equal(ok.composer.show_ecommerce_side_button, false);
  assert.equal(ok.credits.full_generation, 35);
  assert.equal(ok.credits.single_block, 12);
  assert.equal(ok.model, DESIGNER_MODEL);

  const denied = await bootstrap({ env, auth: authFor(OTHER_CLIENT), clientId: OTHER_CLIENT, query: { brand_id: BRAND_ID } });
  assert.ok(denied instanceof Response);
  assert.equal(denied.status, 404);
});

test('save-draft stores a draft without publishing; publish blocks red alerts with 422', async () => {
  const env = designerEnv();
  const save = routeHandler(DESIGNER_WRITE_ROUTES, 'POST', '/designer/draft');
  const publish = routeHandler(DESIGNER_WRITE_ROUTES, 'POST', '/designer/publish');

  const saved = await save({
    env, auth: authFor(), clientId: CLIENT_ID,
    body: {
      brand_id: BRAND_ID, site_kind: 'ecommerce',
      draft: {
        title: 'My Post', summary: 'Hi', category: 'general',
        blocks: [{ type: 'cta', cta_url: 'https://example.com/buy', cta_label: 'Buy' }],
      },
    },
  });
  assert.equal(saved.ok, true);
  assert.equal(saved.published, false);
  assert.equal(saved.valid, false);
  assert.equal(saved.red_alert.code, 'non_social_link');

  const storedDraft = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(draftKey(CLIENT_ID, BRAND_ID)));
  assert.equal(storedDraft.title, 'My Post');

  const blocked = await publish({ env, auth: authFor(), clientId: CLIENT_ID, body: { brand_id: BRAND_ID } });
  assert.ok(blocked instanceof Response);
  assert.equal(blocked.status, 422);
  const blockedBody = await blocked.json();
  assert.equal(blockedBody.red_alert, true);
  assert.equal(blockedBody.error, 'non_social_link');

  // Nothing was published into the posts document.
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(sectionKey('site', CLIENT_ID, 'posts', BRAND_ID)), false);
});

test('publish writes post + No-Code mirror with blocks; rollback restores the previous snapshot', async () => {
  const env = designerEnv();
  const publish = routeHandler(DESIGNER_WRITE_ROUTES, 'POST', '/designer/publish');
  const rollback = routeHandler(DESIGNER_WRITE_ROUTES, 'POST', '/designer/rollback');

  const first = await publish({
    env, auth: authFor(), clientId: CLIENT_ID,
    body: {
      brand_id: BRAND_ID,
      draft: {
        title: 'First Post', summary: 'One', category: 'general', site_kind: 'ecommerce',
        blocks: [{ type: 'hero', placement: 'top', heading: 'First heading', cta_url: '/shop' }],
      },
    },
  });
  assert.equal(first.ok, true);
  assert.equal(first.published, true);
  assert.equal(first.nocode_synced, true);

  const mirror = JSON.parse(env.BRAND_KV.store.get(`post:${BRAND_CODE}:general:first-post`));
  assert.equal(mirror.design_blocks.length, 1);
  assert.equal(mirror.design_blocks[0].heading, 'First heading');
  assert.equal(mirror.design_seo.slug, 'first-post');
  assert.ok(Array.isArray(JSON.parse(env.BRAND_KV.store.get(`posts_index:${BRAND_CODE}:general`))));

  const second = await publish({
    env, auth: authFor(), clientId: CLIENT_ID,
    body: {
      brand_id: BRAND_ID,
      draft: {
        title: 'Second Post', summary: 'Two', category: 'general', site_kind: 'ecommerce',
        blocks: [{ type: 'hero', placement: 'top', heading: 'Second heading', cta_url: '/shop' }],
      },
    },
  });
  assert.equal(second.ok, true);

  const rolled = await rollback({ env, auth: authFor(), clientId: CLIENT_ID, body: { brand_id: BRAND_ID } });
  assert.equal(rolled.ok, true);
  assert.equal(rolled.rolled_back, true);
  assert.equal(rolled.draft.title, 'First Post');

  const mirrorAfter = JSON.parse(env.BRAND_KV.store.get(`post:${BRAND_CODE}:general:first-post`));
  assert.equal(mirrorAfter.design_blocks[0].heading, 'First heading');
});

test('syncNoCodePost keeps the existing mirror record shape plus designer fields', async () => {
  const env = designerEnv();
  const ok = await syncNoCodePost(env, BRAND_CODE, {
    slug: 'direct-post', title: 'Direct', content: 'Body', category_slug: 'general',
    product_type: 'physical', price: 10, serial: 3, rating: 4.5, rating_count: 7,
    design_blocks: [{ type: 'hero', heading: 'H' }],
    design_seo: { slug: 'direct-post' },
    shape: { shape: 'round', radius_pct: 25 },
  });
  assert.equal(ok, true);
  const record = JSON.parse(env.BRAND_KV.store.get(`post:${BRAND_CODE}:general:direct-post`));
  assert.equal(record.product_category, 'ecommerce');
  assert.equal(record.rating, 4.5);
  assert.equal(record.rating_count, 7);
  assert.equal(record.shape.radius_pct, 25);
});

// ---------------------------------------------------------------------------
// 11. Workflow pipeline (pure core): context -> layout -> charge -> seo -> save
// ---------------------------------------------------------------------------

test('workflow core: full pipeline charges 35, saves a draft, never auto-publishes', async () => {
  const layoutJson = JSON.stringify({
    title: 'Generated Shoes Post',
    summary: 'Generated summary',
    blocks: [
      { type: 'hero', placement: 'top', heading: 'Generated hero', cta_url: '/shop' },
      { type: 'product_showcase', placement: 'middle', item_slugs: ['red-shoes'] },
    ],
  });
  const env = designerEnv({ aiResponse: layoutJson });
  const result = await runDesignerPipeline(env, {
    brand_code: BRAND_CODE, client_id: CLIENT_ID, brand_id: BRAND_ID,
    site_kind: 'ecommerce', mode: 'full', prompt: 'Sell shoes', category: 'general',
  });
  assert.equal(result.ok, true);
  assert.equal(result.charged, 35);
  assert.equal(result.model, DESIGNER_MODEL);
  assert.equal(result.published, false);
  assert.equal(result.draft.title, 'Generated Shoes Post');
  assert.equal(result.draft.validation.valid, true);
  assert.equal(result.credits.credits, 3000 - 35);

  const savedKey = designerDraftKey(CLIENT_ID, BRAND_ID);
  assert.ok(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(savedKey), 'draft saved to existing KV');
  const savedDraft = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(savedKey));
  assert.equal(savedDraft.source, 'workflow');
});

test('workflow core: single-block regeneration charges 12 and keeps the other blocks', async () => {
  const layoutJson = JSON.stringify({
    title: 'Unused', summary: '',
    blocks: [{ type: 'hero', placement: 'top', heading: 'Fresh hero', cta_url: '/shop' }],
  });
  const env = designerEnv({ aiResponse: layoutJson });
  const context = await loadDesignerContext(env, {
    brand_code: BRAND_CODE, client_id: CLIENT_ID, brand_id: BRAND_ID, site_kind: 'ecommerce',
  });
  const existing = [
    { id: 'block-1', type: 'hero', placement: 'top', heading: 'Old hero' },
    { id: 'block-2', type: 'cta', placement: 'bottom', heading: 'Keep me', cta_url: '/shop' },
  ];
  const result = await regenerateSingleBlock(env, context, { block_id: 'block-1', existing_blocks: existing });
  assert.equal(result.ok, true);
  assert.equal(result.blocks.length, 2);
  assert.equal(result.blocks[0].id, 'block-1');
  assert.equal(result.blocks[0].heading, 'Fresh hero');
  assert.equal(result.blocks[1].heading, 'Keep me');

  const charge = await chargeDesignerCredits(env, BRAND_CODE, 'single_block');
  assert.equal(charge.ok, true);
  assert.equal(charge.charged, 12);
});

test('workflow core: insufficient credits refuse the charge; missing AI binding fails cleanly', async () => {
  const layoutJson = JSON.stringify({ title: 'T', summary: 'S', blocks: [{ type: 'hero', heading: 'H' }] });
  const poorEnv = designerEnv({ credits: 20, aiResponse: layoutJson });
  const poor = await runDesignerPipeline(poorEnv, {
    brand_code: BRAND_CODE, client_id: CLIENT_ID, brand_id: BRAND_ID, site_kind: 'ecommerce', mode: 'full',
  });
  assert.equal(poor.ok, false);
  assert.equal(poor.error, 'insufficient_credits');
  assert.equal(poor.charged, 0);

  const noAiEnv = designerEnv({ aiResponse: null });
  const context = await loadDesignerContext(noAiEnv, { brand_code: BRAND_CODE, client_id: CLIENT_ID, brand_id: BRAND_ID });
  const failed = await generateLayout(noAiEnv, context, {});
  assert.equal(failed.ok, false);
  assert.equal(failed.error, 'ai_binding_missing');
  assert.equal(failed.model, DESIGNER_MODEL);

  const prompt = buildLayoutPrompt(context, { prompt: 'Write about shoes' });
  assert.match(prompt, /STRICT JSON/);
  assert.match(prompt, /facebook\.com/);
  assert.match(prompt, /red-shoes/, 'catalog slug is offered to the model');
});

test('workflow class declares exactly four durable steps with credit charge folded into the SEO step', async () => {
  const source = await readFile(path.join(here, '..', 'ai-worker', 'src', 'designer-workflow.js'), 'utf8');
  const stepNames = [...source.matchAll(/step\.do\('([^']+)'/g)].map((m) => m[1]);
  assert.deepEqual(stepNames, ['context-intent', 'structured-layout', 'seo-metadata', 'validation-draft-save']);
  assert.match(source, /chargeDesignerCredits/);
  assert.match(source, /DesignerWorkflow extends WorkflowEntrypoint/);
});

// ---------------------------------------------------------------------------
// 12. Route wiring + template sync + protected surfaces
// ---------------------------------------------------------------------------

test('site-write worker mounts every Designer route under /api/site/write/designer/*', async () => {
  assert.deepEqual(
    DESIGNER_READ_ROUTES.map((r) => `${r.method} ${r.path}`),
    ['GET /designer/bootstrap', 'GET /designer/examples'],
  );
  assert.deepEqual(
    DESIGNER_WRITE_ROUTES.map((r) => `${r.method} ${r.path}`),
    [
      'POST /designer/load-example',
      'POST /designer/draft',
      'POST /designer/validate',
      'POST /designer/publish',
      'POST /designer/rollback',
      'POST /designer/generate',
    ],
  );
  const entry = await readFile(path.join(ROOT, 'worker', 'site-write-worker', 'src', 'index.js'), 'utf8');
  assert.match(entry, /DESIGNER_READ_ROUTES/);
  assert.match(entry, /DESIGNER_WRITE_ROUTES/);

  const aiWrangler = await readFile(path.join(ROOT, 'worker', 'ai-worker', 'wrangler.toml'), 'utf8');
  assert.match(aiWrangler, /\[\[workflows\]\]/);
  assert.match(aiWrangler, /class_name = "DesignerWorkflow"/);
  assert.match(aiWrangler, new RegExp(DESIGNER_MODEL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const siteWrangler = await readFile(path.join(ROOT, 'worker', 'site-write-worker', 'wrangler.toml'), 'utf8');
  assert.match(siteWrangler, /binding = "DESIGNER_WORKFLOW"/);
  assert.match(siteWrangler, /service = "socialagent-ai-worker"/);
  assert.match(siteWrangler, /entrypoint = "DesignerWorkflow"/);
});

test('generate route reports workflow_unavailable (503) when the binding is absent, instead of inventing content', async () => {
  const env = designerEnv();
  delete env.DESIGNER_WORKFLOW;
  const generate = routeHandler(DESIGNER_WRITE_ROUTES, 'POST', '/designer/generate');
  const response = await generate({ env, auth: authFor(), clientId: CLIENT_ID, body: { brand_id: BRAND_ID } });
  assert.ok(response instanceof Response);
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'workflow_unavailable');
});

test('clientTemplate and the standalone No-Code client worker stay byte-synchronized', async () => {
  const standalone = await readFile(path.join(ROOT, 'worker', 'nocode-client-worker', 'src', 'index.js'), 'utf8');
  assert.equal(buildClientWorkerSource(), standalone);
});

test('storefront renderer includes the rating badge + scoped designer blocks and resolves showcase slugs', async () => {
  const source = await readFile(path.join(ROOT, 'worker', 'middle-worker', 'src', 'clientTemplate.js'), 'utf8');
  assert.match(source, /rating-badge/);
  assert.match(source, /renderDesignBlocks\(post, catalogBySlug\)/);
  assert.match(source, /fetchMiddleData\(env, '\/api\/nc\/v1\/posts', ctx\)/);
  assert.match(source, /\.post-box \.p6-grid/);
  // Scoped CSS only: no bare global selectors leaked by the designer styles.
  assert.doesNotMatch(source, /(^|[,{]\s*)(html|body|:root)\s*[,{][^}]*p6-/);
});

test('Dashboard sidebar has NO standalone Designer tab — the Designer lives inside the Website Builder Admin Panel', async () => {
  const dashboard = await readFile(path.join(ROOT, 'src', 'pages', 'Dashboard.jsx'), 'utf8');
  assert.doesNotMatch(dashboard, /'AI Post & Page Designer'/);
  const workspace = await readFile(path.join(ROOT, 'src', 'components', 'my-site', 'MySiteWorkspace.jsx'), 'utf8');
  assert.doesNotMatch(workspace, /DesignerStudio/);
  assert.doesNotMatch(workspace, /AI Post & Page Designer/);
  // The full Designer experience is mounted inside the No-Code Website
  // Builder Admin Panel's new-post / edit-post editor instead.
  const admin = await readFile(path.join(ROOT, 'src', 'mysite', 'components', 'AdminPanel.tsx'), 'utf8');
  assert.match(admin, /AI Design Command Bar/);
  assert.match(admin, /handleDesignerGenerate/);
  assert.match(admin, /designerRedAlert/);
  assert.match(admin, /import MediaHelper from '\.\/MediaHelper'/);
  assert.match(admin, /<MediaHelper/);
  const mediaHelper = await readFile(path.join(ROOT, 'src', 'mysite', 'components', 'MediaHelper.tsx'), 'utf8');
  assert.match(mediaHelper, /ShapeShifterUploader/);
  assert.match(admin, /\/api\/site\/write\/designer/);
});

test('Admin Panel Designer UI mirrors the server safety rules (social allowlist, code validator, no window.alert)', async () => {
  const studio = await readFile(path.join(ROOT, 'src', 'mysite', 'components', 'AdminPanel.tsx'), 'utf8');
  assert.doesNotMatch(studio, /window\.alert\s*\(/);
  assert.doesNotMatch(studio, /window\.confirm\s*\(/);
  assert.match(studio, /non_social_link/);
  assert.match(studio, /forbidden_tag/);
  assert.match(studio, /unscoped_global_css/);
  assert.match(studio, /Publish/);
  assert.match(studio, /Rollback/);
  // Code-mode preview is sandboxed without scripts.
  assert.match(studio, /sandbox=""/);

  const shaper = await readFile(path.join(ROOT, 'src', 'components', 'my-site', 'ShapeShifterUploader.jsx'), 'utf8');
  assert.doesNotMatch(shaper, /window\.alert\s*\(/);
  assert.match(shaper, /Round Corners/);
  assert.match(shaper, /Circle Crop/);
  assert.match(shaper, /uploadEditorImage/);
});

test('no Neon/Hyperdrive/pg/new-KV and no removed legacy surfaces in Designer code', async () => {
  const files = [
    'worker/shared/designerCore.js',
    'worker/shared/sectionDesigner.js',
    'worker/ai-worker/src/designer-workflow.js',
    'worker/ai-worker/src/designer-workflow-core.js',
    'src/mysite/components/AdminPanel.tsx',
    'src/components/my-site/ShapeShifterUploader.jsx',
  ];
  for (const file of files) {
    const source = await readFile(path.join(ROOT, file), 'utf8');
    assert.doesNotMatch(source, /from\s+['"](?:pg|postgres|@neondatabase[^'"]*)['"]|require\(['"]pg['"]\)|binding\s*=\s*['"][^'"]*hyperdrive|neon\s*\(|neondb_owner|postgresql:\/\//i, `${file} must not use Neon/Hyperdrive/pg`);
    assert.doesNotMatch(source, /waba_id|phone_number_id|whatsapp_business_account/i, `${file} must not re-add WhatsApp Cloud API`);
  }
});
