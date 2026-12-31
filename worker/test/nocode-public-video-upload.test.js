import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleAdminUpload,
  handleGetPublicMedia,
  isSafePublicMediaKey,
} from '../middle-worker/src/index.js';

const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const BRAND = '12-000900';
const OWNER_EMAIL = 'owner@example.com';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt() {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: OWNER_EMAIL,
    email: OWNER_EMAIL,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: 'jti-video-test',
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

function makeR2(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async put(key, body, options = {}) {
      const bytes = body instanceof ArrayBuffer ? Buffer.from(body) : Buffer.from(body);
      store.set(key, { bytes, httpMetadata: options.httpMetadata || {} });
    },
    async get(key, options = {}) {
      const item = store.get(key);
      if (!item) return null;
      let bytes = item.bytes;
      if (options && options.range && typeof options.range.offset === 'number') {
        const start = options.range.offset;
        const end = typeof options.range.length === 'number' ? start + options.range.length : bytes.length;
        bytes = bytes.subarray(start, end);
      }
      return {
        body: bytes,
        size: item.bytes.length,
        httpMetadata: item.httpMetadata || {},
        writeHttpMetadata(headers) {
          if (item.httpMetadata?.contentType) headers.set('content-type', item.httpMetadata.contentType);
          if (item.httpMetadata?.cacheControl) headers.set('cache-control', item.httpMetadata.cacheControl);
        },
      };
    },
  };
}

function makeEnv() {
  return {
    JWT_Secret: JWT_SECRET,
    SITE_ASSETS_PUBLIC_BASE_URL: 'https://site-assets.socialagent.site',
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    NC_POOL_STATE_KV: makeKv({
      [`nc:pool:site:${BRAND}`]: JSON.stringify({
        brand_unique_code: BRAND,
        owner_email: OWNER_EMAIL,
        site_type: 'ecommerce',
        subdomain: 'promo-shop.socialagent.site',
        status: 'on',
      }),
    }),
    SITE_ASSETS: makeR2(),
  };
}

function uploadRequest(formData) {
  return new Request('https://nc-middle.example/api/nc/v1/admin/upload', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': BRAND,
    },
    body: formData,
  });
}

test('handleAdminUpload accepts video/mp4 with paired thumbnail file under nc-sites/{brand}/videos/', async () => {
  const env = makeEnv();
  const form = new FormData();
  form.append('file', new File([new Uint8Array([0, 1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  form.append('thumbnail', new File([new Uint8Array([137, 80, 78, 71])], 'thumb.png', { type: 'image/png' }));
  // Even if course_id is provided, public post promo videos stay under nc-sites/{brand}/videos/.
  form.append('course_id', 'math-101');

  const res = await handleAdminUpload(uploadRequest(form), env);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.kind, 'video');
  assert.match(body.key, new RegExp(`^nc-sites/${BRAND}/videos/[0-9a-f-]+\\.mp4$`));
  assert.match(body.thumbnail_key, new RegExp(`^nc-sites/${BRAND}/media/[0-9a-f-]+\\.png$`));
  assert.equal(body.url, `https://site-assets.socialagent.site/${body.key}`);
  assert.equal(body.thumbnail_url, `https://site-assets.socialagent.site/${body.thumbnail_key}`);
  assert.equal(env.SITE_ASSETS.store.has(body.key), true);
  assert.equal(env.SITE_ASSETS.store.has(body.thumbnail_key), true);

  const served = await handleGetPublicMedia(env, body.key);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('accept-ranges'), 'bytes');
  assert.equal(served.headers.get('access-control-allow-origin'), '*');

  const partial = await handleGetPublicMedia(
    env,
    body.key,
    new Request(`https://nc-middle.example/api/nc/v1/media/${body.key}`, { headers: { range: 'bytes=0-1' } }),
  );
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 0-1/4');
  assert.equal((await partial.arrayBuffer()).byteLength, 2);
});

test('handleAdminUpload accepts video/webm with valid https thumbnail_url', async () => {
  const env = makeEnv();
  const thumbUrl = 'https://cdn.socialagent.site/assets/poster.webp';
  const form = new FormData();
  form.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.webm', { type: 'video/webm' }));
  form.append('thumbnail_url', thumbUrl);

  const res = await handleAdminUpload(uploadRequest(form), env);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.kind, 'video');
  assert.match(body.key, new RegExp(`^nc-sites/${BRAND}/videos/[0-9a-f-]+\\.webm$`));
  assert.equal(body.thumbnail_key, '');
  assert.equal(body.thumbnail_url, thumbUrl);
});

test('handleAdminUpload allows optional thumbnail (201) and still rejects unsafe thumbnail_url (400)', async () => {
  const env = makeEnv();

  const noThumb = new FormData();
  noThumb.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  const resNoThumb = await handleAdminUpload(uploadRequest(noThumb), env);
  assert.equal(resNoThumb.status, 201);
  const bodyNoThumb = await resNoThumb.json();
  assert.equal(bodyNoThumb.ok, true);
  assert.equal(bodyNoThumb.thumbnail_url, '');
  assert.equal(bodyNoThumb.thumbnail_key, '');
  assert.equal(env.SITE_ASSETS.store.size, 1);

  const badEnv = makeEnv();
  const badUrl = new FormData();
  badUrl.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  badUrl.append('thumbnail_url', 'javascript:alert(1)');
  const resBadUrl = await handleAdminUpload(uploadRequest(badUrl), badEnv);
  assert.equal(resBadUrl.status, 400);
  assert.equal(badEnv.SITE_ASSETS.store.size, 0);

  const dataUrl = new FormData();
  dataUrl.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  dataUrl.append('thumbnail_url', 'data:image/png;base64,iVBORw0KGgo=');
  const resDataUrl = await handleAdminUpload(uploadRequest(dataUrl), badEnv);
  assert.equal(resDataUrl.status, 400);
  assert.equal(badEnv.SITE_ASSETS.store.size, 0);
});

test('handleAdminUpload rejects oversized promo video (>25 MB) with 413 and bad thumbnail type with 415', async () => {
  const env = makeEnv();

  const oversized = new Uint8Array(25 * 1024 * 1024 + 1);
  const bigForm = new FormData();
  bigForm.append('file', new File([oversized], 'huge.mp4', { type: 'video/mp4' }));
  bigForm.append('thumbnail_url', 'https://cdn.socialagent.site/poster.jpg');
  const resBig = await handleAdminUpload(uploadRequest(bigForm), env);
  assert.equal(resBig.status, 413);
  const bodyBig = await resBig.json();
  assert.match(bodyBig.message, /25 MB/i);
  assert.equal(env.SITE_ASSETS.store.size, 0);

  const badThumbForm = new FormData();
  badThumbForm.append('file', new File([new Uint8Array([1, 2, 3])], 'promo.mp4', { type: 'video/mp4' }));
  badThumbForm.append('thumbnail', new File([Buffer.from('<script>')], 'bad.html', { type: 'text/html' }));
  const resBadThumb = await handleAdminUpload(uploadRequest(badThumbForm), env);
  assert.equal(resBadThumb.status, 415);
  assert.equal(env.SITE_ASSETS.store.size, 0);
});

test('handleAdminUpload still supports standard image uploads unchanged', async () => {
  const env = makeEnv();
  const form = new FormData();
  form.append('file', new File([new Uint8Array([1, 2, 3])], 'banner.webp', { type: 'image/webp' }));
  const res = await handleAdminUpload(uploadRequest(form), env);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.kind, 'image');
  assert.match(body.key, new RegExp(`^nc-sites/${BRAND}/media/[0-9a-f-]+\\.webp$`));
});

test('isSafePublicMediaKey allows nc-sites/{brand}/videos/{uuid}.{mp4|webm} and blocks private/traversal paths', () => {
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/550e8400-e29b-41d4-a716-446655440000.mp4`), true);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/promo_1.webm`), true);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/nested/promo.mp4`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/evil.html`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/x/videos/promo.mp4`), false);
  assert.equal(isSafePublicMediaKey(`${BRAND}/math-101/videos/secret-1.mp4`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/../secret.mp4`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/videos/a%2e%2e.mp4`), false);
  assert.equal(isSafePublicMediaKey(`nc-sites/${BRAND}/media/logo.png`), true);
  assert.equal(isSafePublicMediaKey(`${BRAND}/math-101/thumbnails/abc-123.webp`), true);
});
