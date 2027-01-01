import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  handleCreateSite,
  handleAdminCreatePost,
  handleAdminReorderPosts,
  handleWorkerGetPosts,
  handleWorkerGetSitemap,
  handleAccountCourse,
  handleAdminGrantAccess,
  normalizeSiteType,
  accountMenuFor,
  normalizeCategorySlug,
  normalizeSerial,
  nextSerial,
  postSummary,
  filterPublicPosts,
  normalizeCourseRecord,
  normalizeCourseId,
  publicSiteView,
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
  return signJwt({ sub: OWNER, email: OWNER, iss: 'social-agent', iat: now, exp: now + 3600, jti: 'jti-1', ...extra });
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
  return {
    NC_POOL_STATE_KV: makeKv(),
    BRAND_KV: makeKv(),
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(),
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

function createSiteRequest(body) {
  return new Request('https://nc-middle.example/api/nc/sites/create', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${authJwt()}` },
    body: JSON.stringify(body),
  });
}

async function createSite(env, brand, subdomain, extra = {}) {
  const response = await handleCreateSite(createSiteRequest({
    brand_unique_code: brand,
    subdomain,
    siteName: `Site ${brand}`,
    ...extra,
  }), env);
  return { response, body: await response.json() };
}

function adminRequest(path, body, brand, method = 'POST') {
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

function workerRequest(path, brand, workerKey, extraHeaders = {}) {
  return new Request(`https://nc-middle.example${path}`, {
    headers: {
      'x-brand-code': brand,
      'x-worker-key': workerKey,
      ...extraHeaders,
    },
  });
}

async function siteRecord(env, brand) {
  return JSON.parse(env.NC_POOL_STATE_KV.store.get(`nc:pool:site:${brand}`));
}

async function deployBindings(calls) {
  const deploy = calls.find((call) => call.url.includes('/workers/scripts/'));
  assert.ok(deploy, 'a Client Worker deploy call was made');
  const metadataBlob = deploy.init.body.get('metadata');
  const metadata = JSON.parse(await metadataBlob.text());
  return metadata.bindings;
}

// ---------- site_type + account menu ----------

test('site_type validation only accepts ecommerce or edtech', () => {
  assert.equal(normalizeSiteType('edtech'), 'edtech');
  assert.equal(normalizeSiteType(' ECOMMERCE '), 'ecommerce');
  assert.equal(normalizeSiteType('blog'), '');
  assert.equal(normalizeSiteType(null), '');

  assert.deepEqual(accountMenuFor('ecommerce').map((item) => item.label), ['Orders', 'Access']);
  assert.deepEqual(
    accountMenuFor('edtech').map((item) => item.label),
    ['Orders', 'Access', 'Classes', 'Live Class', 'Exams', 'Results'],
  );
  assert.deepEqual(accountMenuFor('unknown').map((item) => item.label), ['Orders', 'Access']);
});

test('publicSiteView exposes site_type + the fixed account menu', () => {
  const view = publicSiteView({ brand_unique_code: '12-000012', site_type: 'edtech', serial: 51 });
  assert.equal(view.site_type, 'edtech');
  assert.equal(view.account_menu.length, 6);
  assert.equal(publicSiteView({ brand_unique_code: '12-000013' }).site_type, 'ecommerce');
});

test('creating an edtech site stores site_type and deploys SITE_TYPE=edtech', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const created = await createSite(env, '12-000100', 'edu-shop', { site_type: 'edtech' });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.site.site_type, 'edtech');

    const saved = await siteRecord(env, '12-000100');
    assert.equal(saved.site_type, 'edtech');

    const bindings = await deployBindings(stub.calls);
    const siteTypeBinding = bindings.find((binding) => binding.name === 'SITE_TYPE');
    assert.ok(siteTypeBinding, 'SITE_TYPE binding is deployed');
    assert.equal(siteTypeBinding.text, 'edtech');
    assert.deepEqual(env.BRAND_KV.store.get('posts_cats:12-000100'), '[]');
    assert.deepEqual(env.BRAND_KV.store.get('courses_index:12-000100'), '[]');
  } finally {
    stub.restore();
  }
});

test('creating a site with an unknown site_type is rejected before deploy', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const created = await createSite(env, '12-000101', 'blog-shop', { site_type: 'blog' });
    assert.equal(created.response.status, 400);
    assert.deepEqual(created.body.allowed, ['ecommerce', 'edtech']);
    assert.equal(stub.calls.length, 0, 'no Cloudflare API call for an invalid site_type');
  } finally {
    stub.restore();
  }
});

// ---------- KV post serial indexing ----------

test('category slugs / serial helpers normalise safely', () => {
  assert.equal(normalizeCategorySlug('Classes A!'), 'classesa');
  assert.equal(normalizeCategorySlug(''), 'general');
  assert.equal(normalizeSerial('7'), 7);
  assert.equal(normalizeSerial(0, 3), 3);
  assert.equal(nextSerial([{ serial: 2 }, { serial: 9 }]), 10);
  assert.deepEqual(
    postSummary({ slug: 'a', title: 'A', category: 'c', thumb_url: 'https://x/y.png', product_type: 'physical', price: 5, isHidden: true, course_id: 'k' }, 3),
    {
      slug: 'a', title: 'A', category: 'c', serial: 3, thumb_url: 'https://x/y.png', type: 'physical',
      product_category: 'ecommerce', price: 5, isHidden: true, status: 'published', show_on_home: true, show_views: true, course_id: 'k',
      // Inventory (3 ON/OFF controls) + gadget authenticity summary + Social Agent sync flag.
      stock: -1, out_of_stock: false, stock_blocked: false, low_stock: false,
      authenticity_type: '', authenticity_label: '',
      sync_to_social_agent: true,
      is_private: false,
      homepage_placement: 'below_grid',
      reviews_enabled: true,
    },
  );
  // A gadget summary always carries its authenticity label.
  assert.deepEqual(
    postSummary({ slug: 'g', title: 'Gadget', category: 'c', product_type: 'gadget', authenticity_type: 'master_copy', stock: 2, low_stock_threshold: 3 }, 1).authenticity_label,
    'Master Copy',
  );
  assert.deepEqual(filterPublicPosts([{ slug: 'a' }, { slug: 'b', isHidden: true }]).map((p) => p.slug), ['a']);
});


// ---------- posts_index:{brand}:{category} + post:{brand}:{category}:{slug} ----------

async function setupSite(env, brand, siteType = 'ecommerce', subdomain = `${brand.toLowerCase()}-shop`) {
  const created = await createSite(env, brand, subdomain, { site_type: siteType });
  assert.equal(created.response.status, 201, JSON.stringify(created.body));
  const saved = await siteRecord(env, brand);
  return saved.worker_key;
}

test('posts are stored per category with serial order, SEO fields and hidden flag', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const brand = '12-000200';
    await setupSite(env, brand, 'edtech');

    const first = await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'math-101',
      title: 'Math 101',
      body: 'Chapter 1',
      category: 'classes',
      price: 500,
      thumb_url: 'https://cdn.example/math.png',
      product_type: 'course',
      seoTitle: 'Math 101 Course',
      seoDescription: 'Complete math course',
      seoKeywords: 'math, admission, buet',
      og_image: 'https://cdn.example/og.png',
      isHidden: false,
      course_id: 'math-101',
    }, brand), env);
    assert.equal(first.status, 201);
    const firstBody = await first.json();
    assert.equal(firstBody.serial, 1);
    assert.equal(firstBody.category, 'classes');

    const second = await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'physics-101',
      title: 'Physics 101',
      category: 'classes',
      isHidden: true,
    }, brand), env);
    const secondBody = await second.json();
    assert.equal(secondBody.serial, 2, 'serial defaults to max+1');

    const explicit = await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'chemistry-101',
      title: 'Chemistry 101',
      category: 'classes',
      serial: 7,
    }, brand), env);
    assert.equal((await explicit.json()).serial, 7);

    // KV keys use brand_unique_code + category slug (never a hostname)
    const index = JSON.parse(env.BRAND_KV.store.get(`posts_index:${brand}:classes`));
    assert.deepEqual(index.map((item) => [item.slug, item.serial]), [
      ['math-101', 1],
      ['physics-101', 2],
      ['chemistry-101', 7],
    ]);
    assert.equal(index[0].thumb_url, 'https://cdn.example/math.png');
    assert.equal(index[0].type, 'course');
    assert.equal(index[1].isHidden, true);
    assert.deepEqual(JSON.parse(env.BRAND_KV.store.get(`posts_cats:${brand}`)), ['classes']);

    const post = JSON.parse(env.BRAND_KV.store.get(`post:${brand}:classes:math-101`));
    assert.equal(post.seoTitle, 'Math 101 Course');
    assert.equal(post.seoDescription, 'Complete math course');
    assert.deepEqual(post.seoKeywords, ['math', 'admission', 'buet']);
    assert.equal(post.og_image, 'https://cdn.example/og.png');
    assert.equal(post.course_id, 'math-101');
    assert.equal(post.isHidden, false);
    assert.equal(post.price, 500);
  } finally {
    stub.restore();
  }
});


test('hidden posts are excluded from the public feed and sitemap.xml source', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const brand = '12-000201';
    const workerKey = await setupSite(env, brand, 'edtech');
    await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'public-post', title: 'Public', category: 'general',
    }, brand), env);
    await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'secret-post', title: 'Secret', category: 'general', isHidden: true,
    }, brand), env);

    const publicList = await handleWorkerGetPosts(
      workerRequest('/api/nc/v1/posts', brand, workerKey),
      env,
      new URL('https://nc-middle.example/api/nc/v1/posts'),
    );
    const publicBody = await publicList.json();
    assert.deepEqual(publicBody.posts.map((post) => post.slug), ['public-post']);

    const withHidden = await handleWorkerGetPosts(
      workerRequest('/api/nc/v1/posts?include_hidden=1', brand, workerKey),
      env,
      new URL('https://nc-middle.example/api/nc/v1/posts?include_hidden=1'),
    );
    assert.deepEqual((await withHidden.json()).posts.map((post) => post.slug), ['public-post', 'secret-post']);

    const sitemap = await handleWorkerGetSitemap(workerRequest('/api/nc/v1/sitemap', brand, workerKey), env);
    const sitemapBody = await sitemap.json();
    assert.deepEqual(sitemapBody.posts.map((post) => post.slug), ['public-post']);
  } finally {
    stub.restore();
  }
});

test('reorder renumbers serials 1..n inside one category and syncs KV records', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const brand = '12-000202';
    await setupSite(env, brand);
    for (const slug of ['one', 'two', 'three']) {
      await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
        slug, title: slug.toUpperCase(), category: 'general',
      }, brand), env);
    }
    const response = await handleAdminReorderPosts(adminRequest(
      '/api/nc/v1/admin/posts/reorder',
      { category: 'general', slugs: ['three', 'one', 'two'] },
      brand,
      'PATCH',
    ), env);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual(body.posts.map((item) => [item.slug, item.serial]), [['three', 1], ['one', 2], ['two', 3]]);
    const record = JSON.parse(env.BRAND_KV.store.get(`post:${brand}:general:three`));
    assert.equal(record.serial, 1);
  } finally {
    stub.restore();
  }
});

test('an edtech course post auto-creates the hidden access page record', async () => {
  const env = makeEnv();
  const stub = installFetchStub();
  try {
    const brand = '12-000203';
    await setupSite(env, brand, 'edtech');
    await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'hsc-math',
      title: 'HSC Math',
      category: 'classes',
      product_type: 'course',
      course_id: 'hsc-math',
    }, brand), env);

    const course = JSON.parse(env.BRAND_KV.store.get(`course:${brand}:hsc-math`));
    assert.equal(course.course_id, 'hsc-math');
    assert.equal(course.title, 'HSC Math');
    assert.equal(course.telegram.member_limit, 1);
    assert.equal(course.telegram.tg_used, false);
    assert.equal(course.exam.mcq_enabled, false);
    assert.equal(course.exam.ai_check_queue, '');
    assert.equal(course.exam.available_window_hours, 24);
    assert.equal(course.exam.duration_mins, 60);
    assert.equal(course.exam.grace_mins, 5);
    assert.deepEqual(JSON.parse(env.BRAND_KV.store.get(`courses_index:${brand}`)), ['hsc-math']);
  } finally {
    stub.restore();
  }
});

test('course normalisation keeps teacher-set windows and one-time Telegram slot', () => {
  assert.equal(normalizeCourseId('Math 101 !!'), 'math-101');
  const course = normalizeCourseRecord({
    course_id: 'math-101',
    title: 'Math',
    video_uid: 'abc123',
    live_class: { title: 'Live 1', schedule_at: '2026-01-01 20:00', join_url: 'https://meet.example/x' },
    exam: { pdf_url: 'https://cdn.example/exam.pdf', available_window_hours: 48, duration_mins: 90, grace_mins: 10 },
    telegram: { invite_link: 'https://t.me/+abc', member_limit: 99, tg_used: true },
  });
  assert.equal(course.video_serial, 1);
  assert.equal(course.exam.available_window_hours, 48);
  assert.equal(course.exam.duration_mins, 90);
  assert.equal(course.exam.grace_mins, 10);
  assert.equal(course.telegram.member_limit, 1, 'member_limit is always 1');
  // tg_used can only be flipped by the one-time claim route, never by an admin payload.
  assert.equal(course.telegram.tg_used, false);
  assert.equal(course.live_class.join_url, 'https://meet.example/x');
});


// ---------- customer access gate (authworker DO access_list) ----------

test('course access page is gated by the authworker DO access_list (owner is admin)', async () => {
  const env = makeEnv();
  let accessMode = 'inactive';
  const stub = installFetchStub(async (href) => {
    if (href.includes('/api/auth/nc/access?')) {
      return {
        ok: accessMode === 'active',
        status: accessMode === 'active' ? 200 : 403,
        json: async () => (accessMode === 'active'
          ? { ok: true, access: { course_id: 'math-101', status: 'active', tg_used: false } }
          : { message: 'Locked' }),
      };
    }
    return null;
  });
  try {
    const brand = '12-000204';
    await setupSite(env, brand, 'edtech');
    await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'math-101', title: 'Math', category: 'classes', course_id: 'math-101',
    }, brand), env);

    const ownerRes = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/math-101', {
      headers: { authorization: `Bearer ${authJwt()}`, 'x-brand-code': brand },
    }), env, 'math-101');
    assert.equal(ownerRes.status, 200);
    assert.equal((await ownerRes.json()).admin, true);

    const studentJwt = authJwt({ sub: 'student@example.com', email: 'student@example.com' });
    const locked = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/math-101', {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    }), env, 'math-101');
    assert.equal(locked.status, 403);
    assert.equal((await locked.json()).code, 'LOCKED');

    accessMode = 'active';
    const allowed = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/math-101', {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    }), env, 'math-101');
    assert.equal(allowed.status, 200);
    const allowedBody = await allowed.json();
    assert.equal(allowedBody.admin, false);
    assert.equal(allowedBody.access.status, 'active');
  } finally {
    stub.restore();
  }
});

// ---------- Client Worker SSR: dashboard, sitemap, robots, hidden noindex ----------

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function loadClientWorker() {
  const source = buildClientWorkerSource({ design: DEFAULT_DESIGN });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const mod = await import(moduleUrl);
  return mod.default;
}

const CLIENT_POSTS = [
  { slug: 'public-post', title: 'Public Post', category: 'general', serial: 1, type: 'digital', price: 10 },
  { slug: 'secret-post', title: 'Secret Post', category: 'general', serial: 2, isHidden: true },
];

async function withClientRuntime(posts, fn) {
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = { default: { match: async () => null, put: async () => {}, delete: async () => {} } };
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/nc/v1/sitemap')) {
      return jsonResponse({ ok: true, categories: ['general'], posts: posts.filter((post) => post.isHidden !== true) });
    }
    if (href.includes('/api/nc/v1/account/course/')) {
      if (globalThis.__ncCourseAllowed) {
        return jsonResponse({
          ok: true,
          admin: false,
          course: {
            course_id: 'math-101',
            title: 'Math 101',
            video_uid: 'stream-uid',
            live_class: { schedule_at: '2026-01-01 20:00', join_url: 'https://meet.example/live' },
            exam: { pdf_url: 'https://cdn.example/exam.pdf', available_window_hours: 24, duration_mins: 60, grace_mins: 5 },
            telegram: { invite_link: 'https://t.me/+abc', member_limit: 1, tg_used: false },
          },
          access: { status: 'active' },
        });
      }
      return jsonResponse({ ok: false, message: 'Locked', code: 'LOCKED' }, 403);
    }
    if (href.includes('/api/nc/v1/posts/')) {
      const slug = decodeURIComponent(href.split('/api/nc/v1/posts/')[1].split('?')[0].split('/').pop());
      const post = posts.find((item) => item.slug === slug);
      return jsonResponse(post ? { ok: true, post } : { ok: false });
    }
    if (href.includes('/api/nc/v1/posts')) {
      const category = new URL(href).searchParams.get('category') || '';
      return jsonResponse({ ok: true, posts: category ? posts.filter((post) => post.category === category) : posts });
    }
    return jsonResponse({ ok: true });
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
    delete globalThis.__ncCourseAllowed;
  }
}

function clientEnv(siteType, overrides = {}) {
  return {
    BRAND_UNIQUE_CODE: '12-000300',
    SITE_TYPE: siteType,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    WORKER_API_KEY: 'worker-api-key-with-enough-length',
    ...overrides,
  };
}


test('/account dashboard shows the fixed buttons for each site_type', async () => {
  await withClientRuntime(CLIENT_POSTS, async () => {
    const worker = await loadClientWorker();
    const cookie = { cookie: 'nc_session=fake-session-token' };

    const edtech = await worker.fetch(new Request('https://shop.example/account', { headers: cookie }), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(edtech.status, 200);
    const edtechHtml = await edtech.text();
    for (const label of ['My Courses', 'Orders', 'Access', 'Exams', 'Results']) {
      assert.match(edtechHtml, new RegExp(`>${label}<`), `${label} button is present for edtech`);
    }

    const ecommerce = await worker.fetch(new Request('https://shop.example/account', { headers: cookie }), clientEnv('ecommerce'), { waitUntil() {} });
    const ecommerceHtml = await ecommerce.text();
    assert.match(ecommerceHtml, />Orders</);
    assert.match(ecommerceHtml, />Access</);
    assert.doesNotMatch(ecommerceHtml, />Classes</);
    assert.doesNotMatch(ecommerceHtml, />Results</);

    const anonymous = await worker.fetch(new Request('https://shop.example/account'), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(anonymous.status, 302);
  });
});

test('neither edtech nor ecommerce headers force a hardcoded Products/Shop button', async () => {
  await withClientRuntime(CLIENT_POSTS, async () => {
    const worker = await loadClientWorker();
    const edtech = await worker.fetch(new Request('https://shop.example/'), clientEnv('edtech'), { waitUntil() {} });
    assert.doesNotMatch(await edtech.text(), /href="\/shop">Products</);

    const ecommerce = await worker.fetch(new Request('https://shop.example/'), clientEnv('ecommerce'), { waitUntil() {} });
    assert.doesNotMatch(await ecommerce.text(), /href="\/shop">Products</);
  });
});

test('sitemap.xml / robots.txt exclude hidden posts and keep /account private', async () => {
  await withClientRuntime(CLIENT_POSTS, async () => {
    const worker = await loadClientWorker();
    const sitemap = await worker.fetch(new Request('https://shop.example/sitemap.xml'), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(sitemap.status, 200);
    const xml = await sitemap.text();
    assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.match(xml, /https:\/\/shop\.example\/category\/general\/public-post/);
    assert.doesNotMatch(xml, /secret-post/, 'hidden posts never appear in sitemap.xml');

    const robots = await worker.fetch(new Request('https://shop.example/robots.txt'), clientEnv('edtech'), { waitUntil() {} });
    const robotsText = await robots.text();
    assert.match(robotsText, /Disallow: \/account/);
    assert.match(robotsText, /Sitemap: https:\/\/shop\.example\/sitemap\.xml/);
  });
});

test('hidden post pages render SSR SEO meta with noindex,nofollow', async () => {
  await withClientRuntime(CLIENT_POSTS, async () => {
    const worker = await loadClientWorker();

    const hidden = await worker.fetch(new Request('https://shop.example/category/general/secret-post'), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(hidden.status, 200);
    const hiddenHtml = await hidden.text();
    assert.match(hiddenHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
    assert.match(hiddenHtml, /<meta property="og:title" content="Secret Post" \/>/);

    const publicPost = await worker.fetch(new Request('https://shop.example/category/general/public-post'), clientEnv('edtech'), { waitUntil() {} });
    const publicHtml = await publicPost.text();
    assert.match(publicHtml, /<meta name="robots" content="index, follow" \/>/);
    assert.match(publicHtml, /<meta property="og:description"/);
    assert.match(publicHtml, /aspect-ratio:16\/10/);
  });
});

test('/account/course/:id is Locked (403) without an active access entry and opens when active', async () => {
  await withClientRuntime(CLIENT_POSTS, async () => {
    const worker = await loadClientWorker();
    const cookie = { cookie: 'nc_session=fake-session-token' };

    const locked = await worker.fetch(new Request('https://shop.example/account/course/math-101', { headers: cookie }), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(locked.status, 403);
    assert.match(await locked.text(), /Locked/);

    globalThis.__ncCourseAllowed = true;
    const allowed = await worker.fetch(new Request('https://shop.example/account/course/math-101', { headers: cookie }), clientEnv('edtech'), { waitUntil() {} });
    assert.equal(allowed.status, 200);
    const html = await allowed.text();
    assert.match(html, /Join Live Class/);
    assert.match(html, /View Exam PDF/);
    assert.doesNotMatch(html, /Open Exam PDF/);
    assert.match(html, /iframe\.videodelivery\.net\/stream-uid/);
    assert.match(html, /Get My One-Time Invite Link/);
    assert.match(html, /Single-use personal link/);
    assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/);
  });
});

test('course posts link customers to the gated /account/course/:id page', async () => {
  await withClientRuntime([
    { slug: 'math-101', title: 'Math 101', category: 'classes', serial: 1, course_id: 'math-101', price: 500 },
  ], async () => {
    const worker = await loadClientWorker();
    const anonResponse = await worker.fetch(new Request('https://shop.example/category/classes/math-101'), clientEnv('edtech'), { waitUntil() {} });
    const anonHtml = await anonResponse.text();
    assert.match(anonHtml, /return_to=https%3A%2F%2Fshop\.example%2Faccount%2Fcourse%2Fmath-101/);
    assert.match(anonHtml, />Sign In to Buy \/ Access Course</);

    const authResponse = await worker.fetch(new Request('https://shop.example/category/classes/math-101', {
      headers: { cookie: 'nc_session=fake-session-token' },
    }), clientEnv('edtech'), { waitUntil() {} });
    const authHtml = await authResponse.text();
    assert.match(authHtml, /href="\/account\/course\/math-101">Buy \/ Access Course</);
  });
});

test('owner-granted KV access opens the course page without a DO entry (revoke closes it)', async () => {
  const env = makeEnv();
  const stub = installFetchStub(async (href) => {
    if (href.includes('/api/auth/nc/access?')) {
      return { ok: false, status: 403, json: async () => ({ message: 'no DO entry' }) };
    }
    return null;
  });
  try {
    const brand = '12-000205';
    await setupSite(env, brand, 'edtech');
    await handleAdminCreatePost(adminRequest('/api/nc/v1/admin/posts', {
      slug: 'math-205', title: 'Math 205', category: 'classes', course_id: 'math-205',
    }, brand), env);

    const grant = await handleAdminGrantAccess(adminRequest('/api/nc/v1/admin/access', {
      email: 'student@example.com', course_id: 'math-205', invoice_id: 'INV-1',
    }, brand), env);
    assert.equal(grant.status, 200);
    assert.equal((await grant.json()).access.status, 'active');

    const studentJwt = authJwt({ sub: 'student@example.com', email: 'student@example.com' });
    const allowed = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/math-205', {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    }), env, 'math-205');
    assert.equal(allowed.status, 200);
    assert.equal((await allowed.json()).source, 'kv_grant');

    await handleAdminGrantAccess(adminRequest('/api/nc/v1/admin/access', {
      email: 'student@example.com', course_id: 'math-205', status: 'revoked',
    }, brand), env);
    const locked = await handleAccountCourse(new Request('https://nc-middle.example/api/nc/v1/account/course/math-205', {
      headers: { authorization: `Bearer ${studentJwt}`, 'x-brand-code': brand },
    }), env, 'math-205');
    assert.equal(locked.status, 403);
    assert.equal((await locked.json()).code, 'LOCKED');
  } finally {
    stub.restore();
  }

// ---------- course state (active / hidden + revoke_access / archived) ----------

test('a course is never deleted: state + per-student revoke_access are stored on the record', () => {
  const hidden = normalizeCourseRecord({
    course_id: 'math-101',
    title: 'Math 101',
    state: 'hidden',
    revoke_access: ['Student@Example.com', 'not-an-email'],
  });
  assert.equal(hidden.state, 'hidden');
  assert.deepEqual(hidden.revoked_access, ['student@example.com']);

  const archived = normalizeCourseRecord({ course_id: 'math-101', state: 'archived' });
  assert.equal(archived.state, 'archived');

  // An unknown state falls back to `active`; an existing state survives a partial patch.
  assert.equal(normalizeCourseRecord({ course_id: 'math-101', state: 'deleted' }).state, 'active');
  const patched = normalizeCourseRecord({ title: 'Renamed' }, { course_id: 'math-101', state: 'archived', revoked_access: ['a@b.com'] });
  assert.equal(patched.state, 'archived');
  assert.deepEqual(patched.revoked_access, ['a@b.com']);
  assert.equal(patched.title, 'Renamed');
});

});
