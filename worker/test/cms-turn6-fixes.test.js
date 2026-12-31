import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { handleAdminCreatePost } from '../middle-worker/src/index.js';

const readRepo = (relPath) => readFileSync(new URL(`../../${relPath}`, import.meta.url), 'utf8');
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const OWNER = 'owner@example.com';

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({
    sub: OWNER, email: OWNER, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-t6',
  })).toString('base64url');
  const sig = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key) => (store.has(key) ? store.get(key) : null),
    put: async (key, value) => { store.set(key, typeof value === 'string' ? value : JSON.stringify(value)); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

function makeEnv() {
  return {
    BRAND_KV: makeKv(),
    NC_POOL_STATE_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    JWT_Secret: JWT_SECRET,
    SITE_ROOT_DOMAIN: 'socialagent.site',
  };
}

async function seedBrand(env, brandCode, siteType = 'ecommerce') {
  const site = {
    brand_unique_code: brandCode,
    brandCode,
    hostname: `${brandCode}.example.test`,
    site_type: siteType,
    owner: OWNER,
    owner_user_id: OWNER,
    owner_email: OWNER,
    worker_api_key: `wk_${brandCode}`,
  };
  await env.NC_POOL_STATE_KV.put(`nc:pool:site:${brandCode}`, JSON.stringify(site));
}

function adminPostReq(body, brandCode) {
  return new Request('https://nc-middle.example/api/nc/v1/admin/posts', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': brandCode,
    },
    body: JSON.stringify(body),
  });
}

test('EdTechCoursesPanel is white-labeled with zero internal infra/secret names', () => {
  const src = readRepo('src/mysite/components/EdTechCoursesPanel.tsx');
  const forbidden = [
    'Workers cannot buffer',
    'R2_ACCOUNT_ID',
    'R2_ACCESS_KEY_ID',
    'R2_SECRET_ACCESS_KEY',
    'R2_BUCKET_NAME',
    'Honest limit',
    'Browser-to-Cloudflare',
    'proxy max 100 MB',
  ];
  for (const term of forbidden) {
    assert.equal(src.includes(term), false, `Found forbidden internal string in EdTechCoursesPanel.tsx: ${term}`);
  }
  assert.match(src, /Standard upload supports up to 100 MB per video\. For larger HD or multi-GB course videos, choose/);
  assert.match(src, /Start \/ Join Live Class/);
  assert.match(src, /Start Private Live Class/);
});

test('MediaHelper shows site-specific promo video recommendations', () => {
  const src = readRepo('src/mysite/components/MediaHelper.tsx');
  assert.match(src, /Recommended: up to 1 min product demo \(max 25 MB\)\./);
  assert.match(src, /Recommended: 2–3 min intro \/ how-to-enroll video\. Upload full private classes in/);
});

test('sectionSite registers /nc-admin/live/room and clientTemplate forwards 302 live-join redirects', () => {
  const sectionSite = readRepo('worker/shared/sectionSite.js');
  assert.match(sectionSite, /path:\s*'\/nc-admin\/live\/room'/);
  assert.match(sectionSite, /proxyNcAdminToMiddleWorker\(ctx,\s*'\/api\/nc\/v1\/admin\/live\/room'\)/);

  const clientTemplate = readRepo('worker/middle-worker/src/clientTemplate.js');
  assert.match(clientTemplate, /redirect:\s*'manual'/);
  assert.doesNotMatch(clientTemplate, /confirm\("Join the live class now\?"\)/);
});

test('all text & button animation keyframes match between tailwind.css and clientTemplate.js', () => {
  const tailwind = readRepo('src/tailwind.css');
  const template = readRepo('worker/middle-worker/src/clientTemplate.js');
  const requiredKeyframes = [
    'sa-fade-in',
    'sa-slide-up',
    'sa-slide-left',
    'sa-slide-right',
    'sa-soft-pulse',
    'sa-shimmer',
    'sa-text-glow-kf',
    'sa-btn-glow-kf',
    'sa-btn-bounce-kf',
  ];
  for (const kf of requiredKeyframes) {
    assert.match(tailwind, new RegExp(`@keyframes\\s+${kf}\\b`), `Missing @keyframes ${kf} in src/tailwind.css`);
    assert.match(template, new RegExp(`@keyframes\\s+${kf}\\b`), `Missing @keyframes ${kf} in clientTemplate.js`);
  }
  const requiredClasses = [
    '.sa-anim-fade',
    '.sa-anim-slide-up',
    '.sa-anim-slide-left',
    '.sa-anim-slide-right',
    '.sa-anim-pulse',
    '.sa-anim-shimmer',
    '.sa-anim-glow',
    '.sa-btn-pulse',
    '.sa-btn-glow',
    '.sa-btn-bounce',
    '.sa-btn-shimmer',
  ];
  for (const cls of requiredClasses) {
    assert.ok(tailwind.includes(cls), `Missing ${cls} in src/tailwind.css`);
    assert.ok(template.includes(cls), `Missing ${cls} in clientTemplate.js`);
  }
});

test('handleAdminCreatePost enforces per-brand slug uniqueness (409 duplicate_slug) while allowing cross-brand reuse', async () => {
  const env = makeEnv();
  await seedBrand(env, '12-001001', 'ecommerce');
  await seedBrand(env, '12-001002', 'ecommerce');

  const first = await handleAdminCreatePost(adminPostReq({
    slug: 'spring-offer',
    title: 'Spring Offer',
    body: '<p>Hello</p>',
    category: 'general',
    sync_to_social_agent: false,
  }, '12-001001'), env);
  assert.equal(first.status, 201);

  const dupSameBrand = await handleAdminCreatePost(adminPostReq({
    slug: 'spring-offer',
    title: 'Duplicate Offer',
    body: '<p>World</p>',
    category: 'general',
    sync_to_social_agent: false,
  }, '12-001001'), env);
  assert.equal(dupSameBrand.status, 409);
  const dupJson = await dupSameBrand.json();
  assert.equal(dupJson.error, 'duplicate_slug');

  const sameSlugOtherBrand = await handleAdminCreatePost(adminPostReq({
    slug: 'spring-offer',
    title: 'Other Brand Offer',
    body: '<p>Allowed</p>',
    category: 'general',
    sync_to_social_agent: false,
  }, '12-001002'), env);
  assert.equal(sameSlugOtherBrand.status, 201);
});

test('AdminPanel includes Mobile/Desktop preview, editor image hide/zoom, text controls, standalone Checkout Fields, and slug uniqueness note', () => {
  const src = readRepo('src/mysite/components/AdminPanel.tsx');
  assert.match(src, /Mobile \(390px\)/);
  assert.match(src, /Hide in Editor/);
  assert.match(src, /Show in Editor/);
  assert.match(src, /Zoom image out/);
  assert.match(src, /Zoom image in/);
  assert.match(src, /Text font size \(12px–64px\)/);
  assert.match(src, /Horizontal offset \(0%–60%\)/);
  assert.match(src, /Must be unique within this website\/brand\./);
  assert.match(src, /Buyers fill in these selected fields on the checkout page before paying; all values save onto the Invoice\./);
  assert.match(src, /Require Student Login before Checkout/);
  assert.match(src, /Direct Buy Now \(no extra form\)/);
  assert.match(src, /Ask Optional Info/);

  // Ensure Customer Order Fields block is rendered BEFORE the showVariantsPanel accordion.
  const fieldsPos = src.indexOf('Customer Order Fields (Checkout Form)');
  const accordionPos = src.indexOf('onClick={() => setShowVariantsPanel(!showVariantsPanel)}');
  assert.ok(fieldsPos > 0 && accordionPos > 0 && fieldsPos < accordionPos, 'Customer Order Fields must live outside and above showVariantsPanel accordion');
});
