import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import middleWorker, {
  handleCreateSite,
  handleAdminListCourses,
  handleAdminSaveCourse,
  handleAdminCreatePost,
  handleAdminUpdatePost,
  handleAdminListPosts,
  handleWorkerGetPost,
} from '../middle-worker/src/index.js';
import siteReadWorker from '../site-read-worker/src/index.js';
import siteWriteWorker from '../site-write-worker/src/index.js';
import { normalizePostRow } from '../shared/sectionStore.js';

const ACCOUNT_1 = 'fb351b8bac2c238f7705938e9ca75f71';
const ZONE_1 = '11111111111111111111111111111111';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const TOKEN = 'test-api-token-with-more-than-20-chars';
const OWNER = 'owner@example.com';
const CLIENT_ID = 'client-edtech-1';
const BRAND = '12-000777';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function ownerJwt(extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({
    sub: OWNER,
    email: OWNER,
    client_id: CLIENT_ID,
    iss: 'social-agent',
    iat: now,
    exp: now + 3600,
    jti: 'jti-course-link-1',
    ...extra,
  });
}

function makeKv() {
  const store = new Map();
  return {
    store,
    get: async (key) => (store.has(key) ? store.get(key) : null),
    put: async (key, value) => { store.set(key, value); },
    delete: async (key) => { store.delete(key); },
    list: async ({ prefix = '' } = {}) => ({
      keys: [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name })),
      list_complete: true,
    }),
  };
}

function makeEnv() {
  const brandKv = makeKv();
  const serviceKv = makeKv();
  const poolKv = makeKv();
  const middleEnv = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    JWT_Secret: JWT_SECRET,
    ACCOUNT_WORKER_LIMIT: '500',
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CF_WORKERS_DEV_SUBDOMAIN: 'socialagent-pool',
  };
  const sectionEnv = {
    BRAND_KV: brandKv,
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: serviceKv,
    JWT_Secret: JWT_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site,https://www.socialagent.site',
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    NC_MIDDLE_WORKER: {
      fetch: (req) => middleWorker.fetch(req, middleEnv),
    },
  };
  return { middleEnv, sectionEnv };
}

function installFetchStub() {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ success: true, result: { id: 'route-1' } }),
  });
  return () => { globalThis.fetch = original; };
}

async function provisionEdtechSite(middleEnv, { brand = BRAND, subdomain = 'edtech-link-test', ownerEmail = OWNER } = {}) {
  const res = await handleCreateSite(new Request('https://nc-middle.socialagent.site/api/nc/sites/create', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${ownerJwt({ sub: ownerEmail, email: ownerEmail })}`,
    },
    body: JSON.stringify({
      brand_unique_code: brand,
      subdomain,
      site_type: 'edtech',
      siteName: 'EdTech Link Test',
    }),
  }), middleEnv);
  const body = await res.json();
  assert.equal(res.status, 201, `expected site creation 201, got ${res.status}: ${JSON.stringify(body)}`);
  const site = JSON.parse(await middleEnv.NC_POOL_STATE_KV.get(`nc:pool:site:${brand}`));
  const workerKey = site.worker_key || body.site?.worker_key || '';
  return { site, body, workerKey };
}

test('missing auth returns 401 for course create/list (direct and same-origin proxy)', async () => {
  const restore = installFetchStub();
  try {
    const { middleEnv, sectionEnv } = makeEnv();
    await provisionEdtechSite(middleEnv);

    const directPost = await handleAdminSaveCourse(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/courses', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brand-code': BRAND },
      body: JSON.stringify({ title: 'No Auth Course' }),
    }), middleEnv);
    assert.equal(directPost.status, 401);

    const directGet = await handleAdminListCourses(new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/courses', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND },
    }), middleEnv);
    assert.equal(directGet.status, 401);

    const proxyGet = await siteReadWorker.fetch(new Request('https://socialagent.site/api/site/read/nc-admin/courses', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND },
    }), sectionEnv);
    assert.equal(proxyGet.status, 401);

    const proxyPost = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/courses', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
      },
      body: JSON.stringify({ title: 'No Auth Course' }),
    }), sectionEnv);
    assert.equal(proxyPost.status, 401);
  } finally {
    restore();
  }
});

test('create minimal course (Title only) -> list courses -> link published & draft posts -> preserve course title/thumb -> clear course_id', async () => {
  const restore = installFetchStub();
  try {
    const { middleEnv, sectionEnv } = makeEnv();
    // Test case-insensitive owner_email matching as well.
    await provisionEdtechSite(middleEnv, { ownerEmail: 'Owner@Example.com' });
    await middleEnv.BRAND_KV.put(`brand:${BRAND}`, JSON.stringify({
      brand_unique_code: BRAND,
      client_id: CLIENT_ID,
      owner_email: OWNER,
    }));

    // Seed a known worker key hash so we can call handleWorkerGetPost like a live storefront.
    const rawWorkerKey = 'test-worker-key-with-at-least-24-chars-long';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(rawWorkerKey));
    const workerKeyHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    const poolSite = JSON.parse(await middleEnv.NC_POOL_STATE_KV.get(`nc:pool:site:${BRAND}`));
    poolSite.worker_key_hash = workerKeyHash;
    poolSite.owner_email = 'Owner@Example.com';
    await middleEnv.NC_POOL_STATE_KV.put(`nc:pool:site:${BRAND}`, JSON.stringify(poolSite));

    // Authenticate ONLY with HttpOnly session cookie (no Authorization header) — exact live browser behavior!
    const cookie = `session=${ownerJwt()}`;

    // 1. Create minimal course with Title only via same-origin site-write-worker proxy.
    const createRes = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/courses', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: JSON.stringify({ title: 'HSC Physics Batch 2026' }),
    }), sectionEnv);
    const createBody = await createRes.json();
    assert.equal(createRes.status, 200, JSON.stringify(createBody));
    assert.equal(createBody.ok, true);
    assert.equal(createBody.course_id, 'hsc-physics-batch-2026');
    assert.equal(createBody.id, 'hsc-physics-batch-2026');
    assert.equal(createBody.course.course_id, 'hsc-physics-batch-2026');
    assert.equal(createBody.course.title, 'HSC Physics Batch 2026');

    // Add a custom thumbnail to the course so we can verify linking a post does NOT clobber it.
    const thumbRes = await siteWriteWorker.fetch(new Request(`https://socialagent.site/api/site/write/nc-admin/courses/${createBody.course_id}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: JSON.stringify({
        title: 'HSC Physics Batch 2026',
        thumb_url: 'https://cdn.example.com/physics-course-cover.png',
      }),
    }), sectionEnv);
    assert.equal(thumbRes.status, 200);

    // 2. List courses via same-origin site-read-worker proxy.
    const listRes = await siteReadWorker.fetch(new Request('https://socialagent.site/api/site/read/nc-admin/courses', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND, cookie },
    }), sectionEnv);
    const listBody = await listRes.json();
    assert.equal(listRes.status, 200, JSON.stringify(listBody));
    assert.equal(listBody.courses.length, 1);
    assert.equal(listBody.courses[0].course_id, 'hsc-physics-batch-2026');
    assert.equal(listBody.courses[0].title, 'HSC Physics Batch 2026');

    // 3. Save a published post linked to the course via same-origin proxy.
    const postRes = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/posts', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: JSON.stringify({
        slug: 'physics-sales-page',
        category: 'courses',
        title: 'Enroll in Physics 2026 Now',
        body: 'Full syllabus + live classes',
        thumb_url: 'https://cdn.example.com/post-promo-banner.png',
        price: 1500,
        product_type: 'digital',
        course_id: 'hsc-physics-batch-2026',
      }),
    }), sectionEnv);
    const postBody = await postRes.json();
    assert.equal(postRes.status, 201, JSON.stringify(postBody));
    assert.equal(postBody.post.course_id, 'hsc-physics-batch-2026');

    // 4. Verify the linked course's own title & thumbnail were NOT overwritten by the post!
    const listAfterRes = await siteReadWorker.fetch(new Request('https://socialagent.site/api/site/read/nc-admin/courses', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND, cookie },
    }), sectionEnv);
    const listAfterBody = await listAfterRes.json();
    assert.equal(listAfterBody.courses[0].title, 'HSC Physics Batch 2026');
    assert.equal(listAfterBody.courses[0].thumb_url, 'https://cdn.example.com/physics-course-cover.png');

    // 5. Save a DRAFT post linked to the same course via same-origin proxy.
    const draftRes = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/posts', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: JSON.stringify({
        slug: 'physics-draft-landing',
        category: 'courses',
        title: 'Physics Draft',
        body: 'Coming soon',
        status: 'draft',
        isHidden: true,
        course_id: 'hsc-physics-batch-2026',
      }),
    }), sectionEnv);
    assert.equal(draftRes.status, 201);

    // 6. Read posts back from admin list -> confirm course_id persisted on both published & draft.
    const adminPostsRes = await siteReadWorker.fetch(new Request('https://socialagent.site/api/site/read/nc-admin/posts', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND, cookie },
    }), sectionEnv);
    const adminPostsBody = await adminPostsRes.json();
    assert.equal(adminPostsRes.status, 200);
    const savedPub = adminPostsBody.posts.find((p) => p.slug === 'physics-sales-page');
    const savedDraft = adminPostsBody.posts.find((p) => p.slug === 'physics-draft-landing');
    assert.equal(savedPub?.course_id, 'hsc-physics-batch-2026');
    assert.equal(savedDraft?.course_id, 'hsc-physics-batch-2026');

    // 7. Read published post back from storefront public endpoint -> confirms course_id is returned.
    const publicRes = await handleWorkerGetPost(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/posts/courses/physics-sales-page', {
        method: 'GET',
        headers: { 'x-brand-code': BRAND, 'x-worker-key': rawWorkerKey },
      }),
      middleEnv,
      'physics-sales-page',
      'courses',
    );
    const publicBody = await publicRes.json();
    assert.equal(publicRes.status, 200);
    assert.equal(publicBody.post.course_id, 'hsc-physics-batch-2026');

    // 8. Explicitly clear course_id via PUT update -> confirms it clears cleanly.
    const clearRes = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/posts/courses/physics-sales-page', {
      method: 'PUT',
      headers: {
        'content-type': 'application/json',
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: JSON.stringify({ course_id: '' }),
    }), sectionEnv);
    const clearBody = await clearRes.json();
    assert.equal(clearRes.status, 200, JSON.stringify(clearBody));
    assert.equal(clearBody.post.course_id, '');

    // 9. Verify cross-tenant brand ownership is rejected with 403.
    const otherToken = ownerJwt({ sub: 'other@example.com', email: 'other@example.com', client_id: 'other-client' });
    const deniedRes = await siteReadWorker.fetch(new Request('https://socialagent.site/api/site/read/nc-admin/courses', {
      method: 'GET',
      headers: { 'x-brand-code': BRAND, cookie: `session=${otherToken}` },
    }), sectionEnv);
    assert.equal(deniedRes.status, 403);

    // 10. Verify sectionStore normalizePostRow preserves course_id (fallback path).
    const normalized = normalizePostRow({
      id: 'post_1',
      title: 'Fallback Post',
      slug: 'fallback-post',
      course_id: 'HSC-Physics-Batch-2026',
    });
    assert.equal(normalized.course_id, 'hsc-physics-batch-2026');

    // 11. Verify rawBody multipart upload route does not fail JSON parsing.
    const form = new FormData();
    form.append('file', new File(['hello'], 'thumb.png', { type: 'image/png' }));
    const uploadRes = await siteWriteWorker.fetch(new Request('https://socialagent.site/api/site/write/nc-admin/upload', {
      method: 'POST',
      headers: {
        origin: 'https://socialagent.site',
        'x-requested-with': 'sa-section',
        'x-brand-code': BRAND,
        cookie,
      },
      body: form,
    }), sectionEnv);
    assert.notEqual(uploadRes.status, 400); // Not rejected with invalid_json
  } finally {
    restore();
  }
});
