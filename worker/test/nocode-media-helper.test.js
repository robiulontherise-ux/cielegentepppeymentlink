import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';
import { normalizePostRow } from '../shared/sectionStore.js';
import { handleAdminCreatePost, handleAdminUpload } from '../middle-worker/src/index.js';
import { clampVideoRadius, isDirectVideoUrl, resolveSiteKind, safeHttpsUrl } from '../../src/mysite/lib/mediaUtils.ts';

const JWT_SECRET = 'media-helper-test-jwt-secret-with-32-chars';
const BRAND = '12-000777';
const OWNER_EMAIL = 'teacher@example.com';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: 'jti-media-helper',
  });
}

function makeKv(records = {}) {
  const store = new Map(Object.entries(records));
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function makeR2() {
  const store = new Map();
  return {
    store,
    async put(key, body, options = {}) {
      store.set(key, { bytes: Buffer.from(body), httpMetadata: options.httpMetadata || {} });
    },
    async get(key) {
      const item = store.get(key);
      if (!item) return null;
      return {
        body: item.bytes,
        size: item.bytes.length,
        httpMetadata: item.httpMetadata,
        writeHttpMetadata(headers) {
          if (item.httpMetadata?.contentType) headers.set('content-type', item.httpMetadata.contentType);
        },
      };
    },
  };
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

async function fetchPostPageHtml(post) {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = {
    default: {
      match: async () => null,
      put: async () => {},
      delete: async () => {},
    },
  };
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/nc/v1/posts/')) {
      return jsonResponse({ ok: true, post });
    }
    if (href.includes('/api/nc/v1/posts')) {
      return jsonResponse({ ok: true, posts: [post] });
    }
    if (href.includes('/api/nc/v1/brand')) {
      return jsonResponse({ ok: true, brand: { brand_unique_code: BRAND } });
    }
    return jsonResponse({ ok: true });
  };
  try {
    const source = buildClientWorkerSource({ design: { ...DEFAULT_DESIGN, siteName: 'Demo Academy' } });
    const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const res = await mod.default.fetch(
      new Request(`https://demo.socialagent.site/category/${post.category || 'general'}/${post.slug}`),
      {
        BRAND_UNIQUE_CODE: BRAND,
        MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
        AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
        WORKER_API_KEY: 'worker-api-key-with-enough-length',
      },
      { waitUntil() {} },
    );
    assert.equal(res.status, 200);
    return await res.text();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

test('resolveSiteKind recognizes edtech, legacy digital, and provisioned edtech fallback while hiding on ecommerce', () => {
  assert.equal(resolveSiteKind('edtech', ''), 'edtech');
  assert.equal(resolveSiteKind('digital', ''), 'edtech');
  assert.equal(resolveSiteKind('course', ''), 'edtech');
  assert.equal(resolveSiteKind('', 'edtech'), 'edtech');
  assert.equal(resolveSiteKind(null, 'edtech'), 'edtech');
  assert.equal(resolveSiteKind('ecommerce', 'edtech'), 'edtech');
  assert.equal(resolveSiteKind('ecommerce', ''), 'ecommerce');
  assert.equal(resolveSiteKind('ecommerce', 'ecommerce'), 'ecommerce');
  assert.equal(resolveSiteKind('', 'ecommerce'), 'ecommerce');
  assert.equal(resolveSiteKind(undefined, undefined), 'ecommerce');
});

test('clampVideoRadius and safeHttpsUrl clamp 0..40 and block unsafe URLs / CSS injection', () => {
  assert.equal(clampVideoRadius(-15), 0);
  assert.equal(clampVideoRadius(0), 0);
  assert.equal(clampVideoRadius(18.6), 19);
  assert.equal(clampVideoRadius(40), 40);
  assert.equal(clampVideoRadius(999), 40);
  assert.equal(clampVideoRadius('12px;background:url(evil)'), 0);
  assert.equal(clampVideoRadius('not-a-number'), 0);

  assert.equal(safeHttpsUrl('https://brand-assets.socialagent.site/12-000777/videos/a.mp4'), 'https://brand-assets.socialagent.site/12-000777/videos/a.mp4');
  assert.equal(safeHttpsUrl('http://insecure.example/a.mp4'), '');
  assert.equal(safeHttpsUrl('javascript:alert(1)'), '');
  assert.equal(safeHttpsUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(isDirectVideoUrl('https://brand-assets.socialagent.site/nc-sites/12-000777/videos/abc.mp4'), true);
  assert.equal(isDirectVideoUrl('https://youtu.be/dQw4w9WgXcQ'), false);
});

test('promo video upload allows optional thumbnail and normalizes post video metadata', async () => {
  const kv = makeKv({
    [`nc:pool:site:${BRAND}`]: JSON.stringify({
      brand_unique_code: BRAND,
      owner_email: OWNER_EMAIL,
      site_type: 'edtech',
      subdomain: 'demo.socialagent.site',
      status: 'on',
    }),
  });
  const env = {
    JWT_Secret: JWT_SECRET,
    SITE_ASSETS_PUBLIC_BASE_URL: 'https://brand-assets.socialagent.site',
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    NC_POOL_STATE_KV: kv,
    BRAND_KV: kv,
    SITE_ASSETS: makeR2(),
  };

  // Allow promo video upload without paired thumbnail (thumbnail is optional)
  const noThumbForm = new FormData();
  noThumbForm.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  const noThumbRes = await handleAdminUpload(new Request('https://nc-middle.example/api/nc/v1/admin/upload', {
    method: 'POST',
    headers: { authorization: `Bearer ${authJwt()}`, 'x-brand-code': BRAND },
    body: noThumbForm,
  }), env);
  assert.equal(noThumbRes.status, 201);
  const noThumbBody = await noThumbRes.json();
  assert.equal(noThumbBody.thumbnail_url, '');

  // Post save preserves video_url, video_thumbnail, and clamps video_radius to 0..40
  const postRes = await handleAdminCreatePost(new Request('https://nc-middle.example/api/nc/v1/admin/posts', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': BRAND,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      slug: 'math-promo',
      category: 'courses',
      title: 'Math Promo',
      body: 'Course intro',
      thumb_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
      video_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/intro.mp4',
      video_thumbnail: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
      video_radius: 75,
    }),
  }), env);
  assert.equal(postRes.status, 201);
  const created = await postRes.json();
  assert.equal(created.post.video_url, 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/intro.mp4');
  assert.equal(created.post.video_thumbnail, 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png');
  assert.equal(created.post.video_radius, 40);

  // Shared sectionStore normalizer preserves and clamps too
  const normalized = normalizePostRow({
    slug: 'math-promo',
    title: 'Math Promo',
    video_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/intro.mp4',
    video_thumbnail: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
    video_radius: -10,
  });
  assert.equal(normalized.video_radius, 0);
  assert.equal(normalized.video_url, 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/intro.mp4');
  assert.equal(normalized.video_thumbnail, 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png');
});

test('clientTemplate renders <video controls poster> with clamped border-radius and leaves external URLs untouched', async () => {
  const directHtml = await fetchPostPageHtml({
    slug: 'direct-video',
    category: 'general',
    title: 'Direct Promo',
    body: 'Watch intro',
    thumb_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
    video_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/promo.mp4',
    video_thumbnail: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
    video_radius: 99,
  });
  assert.match(directHtml, /<video class="post-video" controls preload="metadata" poster="https:\/\/brand-assets\.socialagent\.site\/nc-sites\/12-000777\/media\/poster\.png" style="border-radius:40px" src="https:\/\/brand-assets\.socialagent\.site\/nc-sites\/12-000777\/videos\/promo\.mp4"><\/video>/);
  assert.doesNotMatch(directHtml, /<img class="post-cover"/);

  const injectionHtml = await fetchPostPageHtml({
    slug: 'bad-radius',
    category: 'general',
    title: 'Injection Test',
    body: 'Safe',
    video_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/videos/promo.mp4',
    video_thumbnail: 'javascript:alert(1)',
    video_radius: '20px;background:red',
  });
  assert.match(injectionHtml, /style="border-radius:0px"/);
  assert.doesNotMatch(injectionHtml, /javascript:alert/);
  assert.doesNotMatch(injectionHtml, /background:red/);

  const extHtml = await fetchPostPageHtml({
    slug: 'youtube-video',
    category: 'general',
    title: 'External Link',
    body: 'YouTube demo',
    thumb_url: 'https://brand-assets.socialagent.site/nc-sites/12-000777/media/poster.png',
    video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    video_radius: 30,
  });
  assert.doesNotMatch(extHtml, /<video class="post-video"/);
  assert.match(extHtml, /<div class="post-ext-video"><a href="https:\/\/www\.youtube\.com\/watch\?v=dQw4w9WgXcQ"/);
  assert.match(extHtml, /<img class="post-cover"/);

  const unsafeVideoHtml = await fetchPostPageHtml({
    slug: 'unsafe-video',
    category: 'general',
    title: 'Unsafe URL',
    body: 'Blocked',
    video_url: 'http://insecure.example/promo.mp4',
  });
  assert.doesNotMatch(unsafeVideoHtml, /<video/);
  assert.doesNotMatch(unsafeVideoHtml, /insecure\.example/);
});
