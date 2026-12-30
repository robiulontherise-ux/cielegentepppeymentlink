import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleCreateSite,
  handleAdminCreatePost,
  handleAdminUpdatePost,
  handleAdminListPosts,
  handleWorkerGetPosts,
  handleWorkerGetPost,
  handleWorkerGetSitemap,
  handleAdminSaveCourse,
  handleAdminListCourses,
  handleAdminEdtechMediaUpload,
  handleAdminImportCourseContent,
  handleAdminGrantAccess,
  handleAccountCourseMedia,
  filterPublicPosts,
} from '../middle-worker/src/index.js';
import { buildClientWorkerSource, DEFAULT_DESIGN } from '../middle-worker/src/clientTemplate.js';

const ACCOUNT_1 = 'fb351b8bac2c238f7705938e9ca75f71';
const ZONE_1 = '11111111111111111111111111111111';
const JWT_SECRET = 'unit-test-jwt-secret-with-at-least-32-chars';
const TOKEN = 'test-api-token-with-more-than-20-chars';
const OWNER = 'owner@example.com';

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', JWT_SECRET).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${signature}`;
}

function authJwt(extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  return signJwt({ sub: OWNER, email: OWNER, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-p2', ...extra });
}

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, String(value)); },
    async delete(key) { store.delete(key); },
    async list({ prefix = '' } = {}) {
      return {
        keys: [...store.keys()].filter((key) => key.startsWith(prefix)).sort().map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}

function makeR2() {
  const objects = new Map();
  return {
    objects,
    async put(key, value, options = {}) {
      const buf = value instanceof ArrayBuffer
        ? new Uint8Array(value)
        : (typeof value === 'string' ? new TextEncoder().encode(value) : new Uint8Array(value));
      objects.set(key, {
        body: buf,
        size: buf.byteLength,
        httpMetadata: options.httpMetadata || {},
        customMetadata: options.customMetadata || {},
      });
    },
    async get(key) {
      const obj = objects.get(key);
      if (!obj) return null;
      return {
        body: obj.body,
        size: obj.size,
        httpMetadata: obj.httpMetadata,
        customMetadata: obj.customMetadata,
        httpEtag: '"etag-1"',
      };
    },
    async delete(key) { objects.delete(key); },
  };
}

function makeEnv() {
  return {
    NC_POOL_STATE_KV: makeKv(),
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
    EDTECH_MEDIA: makeR2(),
    SITE_ASSETS: makeR2(),
    JWT_Secret: JWT_SECRET,
    ACCOUNT_WORKER_LIMIT: '500',
    SITE_ROOT_DOMAIN: 'socialagent.site',
    MAIN_DOMAIN: 'socialagent.site',
    MAIN_ZONE_ID: ZONE_1,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    CF_ACCOUNT_1_ID: ACCOUNT_1,
    CF_ACCOUNT_1_TOKEN: TOKEN,
    CF_WORKERS_DEV_SUBDOMAIN: 'socialagent-pool',
  };
}

function installFetchStub(handler = null) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (handler) {
      const handled = await handler(href, init, calls);
      if (handled) return handled;
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: { id: `route-${calls.length}` } }) };
  };
  return { calls, restore() { globalThis.fetch = original; } };
}

function adminReq(path, body, brand, method = 'POST') {
  return new Request(`https://nc-middle.example${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${authJwt()}`,
      'x-brand-code': brand,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function workerReq(path, brand, workerKey) {
  return new Request(`https://nc-middle.example${path}`, {
    method: 'GET',
    headers: { 'x-brand-code': brand, 'x-worker-key': workerKey },
  });
}

async function setupEdtechSite(env, brand = '12-000901') {
  const res = await handleCreateSite(new Request('https://nc-middle.example/api/nc/sites/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
    body: JSON.stringify({
      brand_unique_code: brand,
      subdomain: `p2-${brand.toLowerCase()}`,
      site_type: 'edtech',
      siteName: 'Phase 2 Academy',
    }),
  }), env);
  assert.equal(res.status, 201);
  const site = JSON.parse(await env.NC_POOL_STATE_KV.get(`nc:pool:site:${brand}`));
  return { brand, workerKey: site.worker_key };
}

async function loadClientWorker() {
  const source = buildClientWorkerSource({ design: DEFAULT_DESIGN });
  const encoded = Buffer.from(source, 'utf8').toString('base64');
  const mod = await import(`data:text/javascript;base64,${encoded}#p2-${Date.now()}-${Math.random()}`);
  return mod.default;
}

test('Phase 2 (a) & (b): unpublished draft hides everywhere (404 direct) while show_on_home=false hides from home/sitemap but renders 200 at direct URL', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const { brand, workerKey } = await setupEdtechSite(env, '12-000910');

    await handleAdminCreatePost(adminReq('/api/nc/v1/admin/posts', {
      slug: 'home-post',
      title: 'Home Post',
      body: 'Visible on home',
      category: 'general',
      price: 100,
      status: 'published',
      show_on_home: true,
    }, brand), env);

    await handleAdminCreatePost(adminReq('/api/nc/v1/admin/posts', {
      slug: 'landing-offer',
      title: 'Standalone Landing Offer',
      body: 'Special ad landing page',
      category: 'general',
      price: 250,
      status: 'published',
      show_on_home: false,
      course_id: 'offer-course',
    }, brand), env);

    await handleAdminCreatePost(adminReq('/api/nc/v1/admin/posts', {
      slug: 'draft-course',
      title: 'Draft Course Sales Post',
      body: 'Not ready yet',
      category: 'general',
      price: 500,
      status: 'draft',
      show_on_home: true,
      course_id: 'math-draft',
    }, brand), env);

    assert.deepEqual(
      filterPublicPosts([
        { slug: 'home-post', status: 'published', show_on_home: true },
        { slug: 'landing-offer', status: 'published', show_on_home: false },
        { slug: 'draft-course', status: 'draft', show_on_home: true },
      ]).map((p) => p.slug),
      ['home-post'],
    );

    const feedRes = await handleWorkerGetPosts(workerReq('/api/nc/v1/posts', brand, workerKey), env, new URL('https://nc-middle.example/api/nc/v1/posts'));
    const feedSlugs = (await feedRes.json()).posts.map((p) => p.slug);
    assert.deepEqual(feedSlugs, ['home-post']);

    const sitemapRes = await handleWorkerGetSitemap(workerReq('/api/nc/v1/sitemap', brand, workerKey), env);
    const sitemapSlugs = (await sitemapRes.json()).posts.map((p) => p.slug);
    assert.deepEqual(sitemapSlugs, ['home-post']);

    // Draft post returns 404 on direct visitor lookup.
    const draftDirect = await handleWorkerGetPost(workerReq('/api/nc/v1/posts/general/draft-course', brand, workerKey), env, 'draft-course', 'general');
    assert.equal(draftDirect.status, 404);

    // Standalone landing page (show_on_home=false, published) returns 200 on direct visitor lookup.
    const landingDirect = await handleWorkerGetPost(workerReq('/api/nc/v1/posts/general/landing-offer', brand, workerKey), env, 'landing-offer', 'general');
    assert.equal(landingDirect.status, 200);
    const landingBody = await landingDirect.json();
    assert.equal(landingBody.post.show_on_home, false);
    assert.equal(landingBody.post.course_id, 'offer-course');

    // Admin list still contains all three posts with settings intact.
    const adminList = await handleAdminListPosts(adminReq('/api/nc/v1/admin/posts', undefined, brand, 'GET'), env, new URL('https://nc-middle.example/api/nc/v1/admin/posts'));
    const adminPosts = (await adminList.json()).posts;
    assert.equal(adminPosts.length, 3);
    const draftAdmin = adminPosts.find((p) => p.slug === 'draft-course');
    assert.equal(draftAdmin.status, 'draft');
    assert.equal(draftAdmin.course_id, 'math-draft');

    // Unpublish home-post and verify it returns 404 while staying editable.
    const unpub = await handleAdminUpdatePost(adminReq('/api/nc/v1/admin/posts/general/home-post', { status: 'draft' }, brand, 'PUT'), env, 'home-post', 'general');
    assert.equal(unpub.status, 200);
    const homeAfterUnpub = await handleWorkerGetPost(workerReq('/api/nc/v1/posts/general/home-post', brand, workerKey), env, 'home-post', 'general');
    assert.equal(homeAfterUnpub.status, 404);

    // Re-publish home-post -> returns 200 again.
    const repub = await handleAdminUpdatePost(adminReq('/api/nc/v1/admin/posts/general/home-post', { status: 'published' }, brand, 'PUT'), env, 'home-post', 'general');
    assert.equal(repub.status, 200);
    const homeAfterRepub = await handleWorkerGetPost(workerReq('/api/nc/v1/posts/general/home-post', brand, workerKey), env, 'home-post', 'general');
    assert.equal(homeAfterRepub.status, 200);
  } finally {
    stub.restore();
  }
});

test('Phase 2 (a) & (b): Client Worker SSR renders 404 for draft and 200 for show_on_home=false landing page', async () => {
  const posts = [
    { slug: 'home-item', category: 'general', title: 'Home Item', body: 'On home', status: 'published', show_on_home: true },
    { slug: 'ad-landing', category: 'general', title: 'Ad Landing', body: 'Standalone page', status: 'published', show_on_home: false },
    { slug: 'hidden-draft', category: 'general', title: 'Hidden Draft', body: 'Secret draft', status: 'draft', show_on_home: true },
  ];
  const prevCaches = globalThis.caches;
  globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
  const stub = installFetchStub(async (href) => {
    if (href.includes('/api/nc/v1/posts/general/')) {
      const slug = href.split('/api/nc/v1/posts/general/')[1];
      const found = posts.find((p) => p.slug === slug);
      if (!found || found.status === 'draft') {
        return new Response(JSON.stringify({ message: 'Not found' }), { status: 404, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ post: found }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (href.includes('/api/nc/v1/posts')) {
      return new Response(JSON.stringify({ posts }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  try {
    const worker = await loadClientWorker();
    const cEnv = { BRAND_UNIQUE_CODE: '12-000911', WORKER_API_KEY: 'wk', MIDDLE_WORKER_URL: 'https://nc-middle.example', SITE_TYPE: 'edtech' };

    const homeRes = await worker.fetch(new Request('https://shop.example/'), cEnv, { waitUntil() {} });
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /Home Item/);
    assert.doesNotMatch(homeHtml, /Ad Landing/);
    assert.doesNotMatch(homeHtml, /Hidden Draft/);

    const landingRes = await worker.fetch(new Request('https://shop.example/category/general/ad-landing'), cEnv, { waitUntil() {} });
    assert.equal(landingRes.status, 200);
    assert.match(await landingRes.text(), /Ad Landing/);

    const draftRes = await worker.fetch(new Request('https://shop.example/category/general/hidden-draft'), cEnv, { waitUntil() {} });
    assert.equal(draftRes.status, 404);
  } finally {
    stub.restore();
    globalThis.caches = prevCaches;
  }
});

test('Phase 2 (c), (d) & (e): independent course creation, private lesson PDF/notes upload & auth-gated download, archive & cross-course linking without duplicating R2 files', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const { brand } = await setupEdtechSite(env, '12-000920');

    // (c) Create course independently BEFORE any post exists (auto-generates course_id from title).
    const createCourseRes = await handleAdminSaveCourse(
      adminReq('/api/nc/v1/admin/courses', { title: 'HSC Physics Batch 2026', class_name: 'HSC' }, brand),
      env,
      '',
    );
    assert.equal(createCourseRes.status, 200);
    const createdCourse = (await createCourseRes.json()).course;
    assert.equal(createdCourse.course_id, 'hsc-physics-batch-2026');
    assert.equal(createdCourse.state, 'active');
    assert.equal(createdCourse.status, 'active');

    // Confirm listed for Posts dropdown.
    const listRes = await handleAdminListCourses(adminReq('/api/nc/v1/admin/courses', undefined, brand, 'GET'), env);
    assert.equal(listRes.status, 200);
    assert.ok((await listRes.json()).courses.some((c) => c.course_id === 'hsc-physics-batch-2026'));

    // (d) Upload private lesson PDF/notes into private EDTECH_MEDIA bucket (NOT public SITE_ASSETS).
    const pdfBytes = new TextEncoder().encode('%PDF-1.4 sample private physics notes');
    const form = new FormData();
    form.append('course_id', createdCourse.course_id);
    form.append('lesson_id', 'vec-01');
    form.append('notes', new File([pdfBytes], 'vectors-sheet.pdf', { type: 'application/pdf' }));
    const uploadRes = await handleAdminEdtechMediaUpload(
      new Request('https://nc-middle.example/api/nc/v1/admin/edtech/media-upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${authJwt()}`, 'x-brand-code': brand },
        body: form,
      }),
      env,
    );
    assert.equal(uploadRes.status, 201);
    const uploadBody = await uploadRes.json();
    assert.ok(uploadBody.notes_key.includes(`/${brand}/${createdCourse.course_id}/notes/vec-01/`));
    assert.ok(uploadBody.notes_key.endsWith('.pdf'));
    assert.equal(uploadBody.notes_name, 'vectors-sheet.pdf');
    assert.ok(env.EDTECH_MEDIA.objects.has(uploadBody.notes_key), 'must store in private EDTECH_MEDIA bucket');
    assert.equal(env.SITE_ASSETS.objects.size, 0, 'must NOT store private notes in public SITE_ASSETS bucket');

    // Also add an unreferenced secret PDF key to test cross-course denial.
    const secretForm = new FormData();
    secretForm.append('course_id', createdCourse.course_id);
    secretForm.append('lesson_id', 'secret-02');
    secretForm.append('notes', new File([pdfBytes], 'secret.pdf', { type: 'application/pdf' }));
    const secretUpload = await (await handleAdminEdtechMediaUpload(
      new Request('https://nc-middle.example/api/nc/v1/admin/edtech/media-upload', {
        method: 'POST',
        headers: { authorization: `Bearer ${authJwt()}`, 'x-brand-code': brand },
        body: secretForm,
      }),
      env,
    )).json();

    // Save lesson with notes_key into source course.
    const savedSource = await handleAdminSaveCourse(
      adminReq(`/api/nc/v1/admin/courses/${createdCourse.course_id}`, {
        title: 'HSC Physics Batch 2026',
        subjects: [
          {
            id: 'vectors',
            name: 'Vectors',
            serial: 1,
            lessons: [
              {
                id: 'vec-01',
                title: 'Lecture 1: Vectors Intro',
                serial: 1,
                type: 'video',
                notes_key: uploadBody.notes_key,
                notes_name: 'vectors-sheet.pdf',
              },
            ],
          },
        ],
      }, brand),
      env,
      createdCourse.course_id,
    );
    assert.equal(savedSource.status, 200);

    const r2CountBeforeImport = env.EDTECH_MEDIA.objects.size;

    // Auth-gated download rejects unauthenticated (401) and un-enrolled (403).
    const unauthReq = new Request(`https://nc-middle.example/api/nc/v1/account/course/${createdCourse.course_id}/media?key=${encodeURIComponent(uploadBody.notes_key)}`, {
      headers: { 'x-brand-code': brand },
    });
    const unauth = await handleAccountCourseMedia(unauthReq, env, createdCourse.course_id, new URL(unauthReq.url));
    assert.equal(unauth.status, 401);

    const outsiderJwt = authJwt({ sub: 'outsider@example.com', email: 'outsider@example.com' });
    const unenrolledReq = new Request(`https://nc-middle.example/api/nc/v1/account/course/${createdCourse.course_id}/media?key=${encodeURIComponent(uploadBody.notes_key)}`, {
      headers: { authorization: `Bearer ${outsiderJwt}`, 'x-brand-code': brand },
    });
    const unenrolled = await handleAccountCourseMedia(unenrolledReq, env, createdCourse.course_id, new URL(unenrolledReq.url));
    assert.equal(unenrolled.status, 403);

    // (e) Archive source course, create a target course, and link the module without duplicating R2 files.
    const archiveRes = await handleAdminSaveCourse(
      adminReq(`/api/nc/v1/admin/courses/${createdCourse.course_id}`, { status: 'archived' }, brand),
      env,
      createdCourse.course_id,
    );
    assert.equal(archiveRes.status, 200);
    const archivedCourse = (await archiveRes.json()).course;
    assert.equal(archivedCourse.state, 'archived');
    assert.equal(archivedCourse.status, 'archived');

    const targetRes = await handleAdminSaveCourse(
      adminReq('/api/nc/v1/admin/courses', { title: 'Physics Revision 2027' }, brand),
      env,
      '',
    );
    const targetCourse = (await targetRes.json()).course;

    const importRes = await handleAdminImportCourseContent(
      adminReq(`/api/nc/v1/admin/courses/${targetCourse.course_id}/import`, {
        mode: 'subject',
        source_course_id: createdCourse.course_id,
        source_subject_id: 'vectors',
      }, brand),
      env,
      targetCourse.course_id,
    );
    assert.equal(importRes.status, 200);
    const importedBody = await importRes.json();
    const linkedLesson = importedBody.course.subjects[0].lessons[0];
    assert.equal(linkedLesson.notes_key, uploadBody.notes_key);
    assert.equal(linkedLesson.source_course_id, createdCourse.course_id);
    assert.equal(env.EDTECH_MEDIA.objects.size, r2CountBeforeImport, 'linking must NOT duplicate R2 files');

    // Enroll student in the target course -> CAN download linked lesson PDF (inline or attachment).
    await handleAdminGrantAccess(adminReq('/api/nc/v1/admin/access', {
      email: 'student@example.com',
      course_id: targetCourse.course_id,
      status: 'active',
    }, brand), env);

    const studentJwt = authJwt({ sub: 'student@example.com', email: 'student@example.com' });
    const allowedReq = new Request(`https://nc-middle.example/api/nc/v1/account/course/${targetCourse.course_id}/media?key=${encodeURIComponent(uploadBody.notes_key)}&download=1`, {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    });
    const allowedPdf = await handleAccountCourseMedia(allowedReq, env, targetCourse.course_id, new URL(allowedReq.url));
    assert.equal(allowedPdf.status, 200);
    assert.equal(allowedPdf.headers.get('cache-control'), 'private, no-store');
    assert.match(allowedPdf.headers.get('content-disposition') || '', /attachment; filename="vectors-sheet\.pdf"/);

    // Same student CANNOT access an unreferenced key from the source course.
    const deniedReq = new Request(`https://nc-middle.example/api/nc/v1/account/course/${targetCourse.course_id}/media?key=${encodeURIComponent(secretUpload.notes_key)}`, {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    });
    const deniedCross = await handleAccountCourseMedia(deniedReq, env, targetCourse.course_id, new URL(deniedReq.url));
    assert.equal(deniedCross.status, 403);
    assert.equal((await deniedCross.json()).code, 'CROSS_SCOPE_DENIED');
  } finally {
    stub.restore();
  }
});

test('Phase 2 (d): Client Worker proxies /account/api/course/:id/media with private no-store and content-disposition headers', async () => {
  const stub = installFetchStub(async (href, init) => {
    if (href.includes('/api/nc/v1/account/course/physics-1/media')) {
      assert.match(init.headers.authorization, /^Bearer /);
      return new Response('pdf-bytes', {
        status: 200,
        headers: {
          'content-type': 'application/pdf',
          'content-disposition': 'attachment; filename="notes.pdf"',
          'x-content-type-options': 'nosniff',
        },
      });
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  });
  try {
    const worker = await loadClientWorker();
    const res = await worker.fetch(
      new Request('https://shop.example/account/api/course/physics-1/media?key=c%2Fb%2Fphysics-1%2Fnotes%2Fl1%2Fa.pdf&download=1', {
        headers: { cookie: 'nc_session=student-jwt' },
      }),
      { BRAND_UNIQUE_CODE: '12-000920', MIDDLE_WORKER_URL: 'https://nc-middle.example' },
      { waitUntil() {} },
    );
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    assert.equal(res.headers.get('content-disposition'), 'attachment; filename="notes.pdf"');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(await res.text(), 'pdf-bytes');
  } finally {
    stub.restore();
  }
});
