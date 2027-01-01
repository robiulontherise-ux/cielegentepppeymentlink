import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  buildClientWorkerSource,
  sanitizeDesign,
  DEFAULT_DESIGN,
} from '../middle-worker/src/clientTemplate.js';
import {
  filterPublicPosts,
  handleGetReviews,
  handleSubmitReview,
  handleAdminListReviews,
  handleAdminModerateReview,
  handleAdminDeleteReview,
} from '../middle-worker/src/index.js';
import { PLATFORM_SERVICES } from '../../src/lib/pricingCatalog.js';
import { SERVICE_KV_TARGETS, UNIFIED_PLATFORM_SERVICES } from '../billing-worker/src/pricing-core.js';
import { SERVICE_IDS, DEFAULT_SERVICES } from '../accessmaintainworker/src/pricing.js';

const BRAND = '12-000012';
const OTHER_BRAND = '99-999999';
const JWT_SECRET = 'phase-c-test-jwt-secret-with-plenty-of-length-123456';
const WORKER_API_KEY = 'phase-c-worker-api-key-with-plenty-of-length-123456';

function createMockKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const val = store.has(key) ? store.get(key) : null;
      if (val === null) return null;
      if (type === 'json') return JSON.parse(val);
      return val;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [];
      for (const name of store.keys()) {
        if (name.startsWith(prefix)) keys.push({ name });
      }
      return { keys, list_complete: true };
    },
  };
}

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function signTestJwt(payload) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: 'social-agent',
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...payload,
  }));
  const sig = crypto
    .createHmac('sha256', JWT_SECRET)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${header}.${body}.${sig}`;
}

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function setupReviewEnv({ designConfig = {}, postOverrides = {}, courseOverrides = {} } = {}) {
  const poolKv = createMockKv();
  const brandKv = createMockKv();
  const site = {
    brand_unique_code: BRAND,
    owner_email: 'owner@example.com',
    site_type: 'ecommerce',
    subdomain: 'shop.example',
    design_config: { ...DEFAULT_DESIGN, ...designConfig },
    status: 'active',
  };
  poolKv.store.set(`nc:pool:site:${BRAND}`, JSON.stringify(site));

  const post = {
    slug: 'smart-watch',
    title: 'Smart Watch Pro',
    body: 'A crisp AMOLED smartwatch with 7-day battery life and full warranty.',
    category: 'gadgets',
    price: 1990,
    thumb_url: 'https://cdn.example/watch.jpg',
    product_type: 'physical',
    status: 'published',
    reviews_enabled: true,
    ...postOverrides,
  };
  brandKv.store.set(`posts_cats:${BRAND}`, JSON.stringify(['gadgets']));
  brandKv.store.set(`posts_index:${BRAND}:gadgets`, JSON.stringify([post]));
  brandKv.store.set(`post:${BRAND}:gadgets:smart-watch`, JSON.stringify(post));

  const course = {
    course_id: 'hsc-physics-1',
    title: 'HSC Physics Masterclass',
    description: 'Complete physics prep with live classes and exams.',
    thumb_url: 'https://cdn.example/physics.jpg',
    reviews_enabled: true,
    ...courseOverrides,
  };
  brandKv.store.set(`courses_index:${BRAND}`, JSON.stringify(['hsc-physics-1']));
  brandKv.store.set(`course:${BRAND}:hsc-physics-1`, JSON.stringify(course));

  const env = {
    NC_POOL_STATE_KV: poolKv,
    BRAND_KV: brandKv,
    JWT_Secret: JWT_SECRET,
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    WORKER_API_KEY,
  };
  return { env, poolKv, brandKv, site, post, course };
}

function makeClientWorkerEnv() {
  return {
    BRAND_UNIQUE_CODE: BRAND,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    WORKER_API_KEY,
  };
}

function parseJsonLdBlocks(html) {
  const re = /<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi;
  const blocks = [];
  let m;
  while ((m = re.exec(html)) !== null) {
    blocks.push(JSON.parse(m[1]));
  }
  return blocks;
}

async function fetchClientRoute(pathname, { design, posts = [], postDetail = null, courseDetail = null, cookie = '' } = {}) {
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
    if (href.includes('/api/nc/v1/sitemap')) {
      return jsonRes({
        ok: true,
        categories: ['gadgets'],
        posts: filterPublicPosts(posts),
      });
    }
    if (href.includes('/api/nc/v1/admin/session')) {
      return jsonRes({ ok: true, owner: true });
    }
    if (href.includes('/api/nc/v1/account/overview')) {
      return jsonRes({ ok: true, user: { email: 'buyer@example.com' }, orders: [], courses: [] });
    }
    if (href.includes('/api/nc/v1/posts/')) {
      return postDetail
        ? jsonRes({ ok: true, post: postDetail })
        : jsonRes({ ok: false, message: 'Not found' }, 404);
    }
    if (href.includes('/api/nc/v1/posts')) {
      return jsonRes({ ok: true, posts });
    }
    if (href.includes('/api/nc/v1/courses/')) {
      return courseDetail
        ? jsonRes({ ok: true, course: courseDetail })
        : jsonRes({ ok: false, message: 'Not found' }, 404);
    }
    if (href.includes('/api/nc/v1/reviews')) {
      return jsonRes({ ok: true, reviews_enabled: true, average_rating: 0, review_count: 0, reviews: [] });
    }
    if (href.includes('/api/nc/v1/brand')) {
      return jsonRes({ ok: true, brand: { brand_unique_code: BRAND } });
    }
    return jsonRes({ ok: true });
  };
  try {
    const source = buildClientWorkerSource({ design: sanitizeDesign(design || DEFAULT_DESIGN) });
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
    const mod = await import(moduleUrl);
    const headers = cookie ? { cookie } : {};
    const res = await mod.default.fetch(
      new Request(`https://shop.example${pathname}`, { headers }),
      makeClientWorkerEnv(),
      { waitUntil() {} },
    );
    return { res, html: await res.text() };
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

test('Verified Reviews: auth fail-closed, invoice verification, uniqueness 409, PII strip, XSS safety, and toggle enforcement', async () => {
  const { env, brandKv } = setupReviewEnv();
  const buyerToken = signTestJwt({ sub: 'buyer@example.com', brand_unique_code: BRAND });
  const otherBrandToken = signTestJwt({ sub: 'buyer@example.com', brand_unique_code: OTHER_BRAND });
  const ownerToken = signTestJwt({ sub: 'owner@example.com' });

  const originalFetch = globalThis.fetch;
  let mockOrders = [
    {
      invoice_id: 'INV-PAID-101',
      brand_unique_code: BRAND,
      status: 'paid',
      order_items: [{ product_slug: 'smart-watch' }],
    },
    {
      invoice_id: 'INV-UNPAID-102',
      brand_unique_code: BRAND,
      status: 'pending',
      order_items: [{ product_slug: 'smart-watch' }],
    },
    {
      invoice_id: 'INV-WRONG-BRAND-103',
      brand_unique_code: OTHER_BRAND,
      status: 'paid',
      order_items: [{ product_slug: 'smart-watch' }],
    },
    {
      invoice_id: 'INV-WRONG-ITEM-104',
      brand_unique_code: BRAND,
      status: 'paid',
      order_items: [{ product_slug: 'other-product' }],
    },
  ];
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/auth/nc/orders')) {
      return jsonRes({ ok: true, orders: mockOrders });
    }
    return jsonRes({ ok: true });
  };

  try {
    // 1. Unauthenticated write -> 401
    const r401 = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-brand-code': BRAND },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-PAID-101',
          rating: 5,
          comment: 'Great watch!',
        }),
      }),
      env,
    );
    assert.equal(r401.status, 401);

    // 2. Cross-brand JWT -> 403
    const rCross = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${otherBrandToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-PAID-101',
          rating: 5,
          comment: 'Cross brand test',
        }),
      }),
      env,
    );
    assert.equal(rCross.status, 403);

    // 3. Fake invoice -> 403
    const rFake = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-DOES-NOT-EXIST',
          rating: 5,
          comment: 'Fake invoice attempt',
        }),
      }),
      env,
    );
    assert.equal(rFake.status, 403);

    // 4. Unpaid invoice -> 400
    const rUnpaid = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-UNPAID-102',
          rating: 5,
          comment: 'Not paid yet',
        }),
      }),
      env,
    );
    assert.equal(rUnpaid.status, 400);

    // 5. Wrong-brand invoice -> 403
    const rWrongBrand = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-WRONG-BRAND-103',
          rating: 5,
          comment: 'Bought on another shop',
        }),
      }),
      env,
    );
    assert.equal(rWrongBrand.status, 403);

    // 6. Wrong-item invoice -> 403
    const rWrongItem = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-WRONG-ITEM-104',
          rating: 5,
          comment: 'Bought a different item',
        }),
      }),
      env,
    );
    assert.equal(rWrongItem.status, 403);

    // 7. Valid paid invoice succeeds (201), strips email/phone from reviewer_name, accepts XSS string safely for escaping on render
    const xssPayload = 'Loved it <script>alert(1)</script> <img src=x onerror=alert(2)>';
    const rOk = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-PAID-101',
          reviewer_name: 'Karim buyer@example.com 01712345678',
          rating: 5,
          comment: xssPayload,
        }),
      }),
      env,
    );
    assert.equal(rOk.status, 201);
    const okData = await rOk.json();
    assert.equal(okData.ok, true);
    assert.equal(okData.verified_purchase, true);
    assert.equal(okData.average_rating, 5);
    assert.equal(okData.review_count, 1);
    assert.equal(okData.review.user_id, undefined, 'user_id must not leak');
    assert.equal(okData.review.invoice_id, undefined, 'invoice_id must not leak publicly');
    assert.doesNotMatch(okData.review.reviewer_name, /@|01712345678/, 'email and phone must be stripped from public reviewer_name');

    // Clear rate-limit bucket so duplicate check tests 409 rather than 429
    for (const k of [...brandKv.store.keys()]) {
      if (k.startsWith('review_rl:')) brandKv.store.delete(k);
    }

    // 8. Duplicate (brand_code, target_type, target_id, invoice_id) -> 409
    const rDup = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-PAID-101',
          rating: 4,
          comment: 'Duplicate attempt',
        }),
      }),
      env,
    );
    assert.equal(rDup.status, 409);

    // 9. Public read returns approved review with zero PII
    const pubUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/reviews?target_type=post&target_id=smart-watch&brand=${BRAND}`);
    const rPub = await handleGetReviews(new Request(pubUrl.toString()), env, pubUrl);
    assert.equal(rPub.status, 200);
    const pubData = await rPub.json();
    assert.equal(pubData.review_count, 1);
    assert.equal(pubData.average_rating, 5);
    assert.equal(pubData.reviews[0].verified_purchase, true);
    assert.equal(pubData.reviews[0].user_id, undefined);
    assert.equal(pubData.reviews[0].invoice_id, undefined);
    assert.doesNotMatch(JSON.stringify(pubData), /buyer@example\.com|01712345678/);

    // 10. Admin list / hide / approve / delete work cleanly
    const adminListUrl = new URL('https://nc-middle.socialagent.site/api/nc/v1/admin/reviews');
    const rList = await handleAdminListReviews(
      new Request(adminListUrl.toString(), {
        headers: { authorization: `Bearer ${ownerToken}`, 'x-brand-code': BRAND },
      }),
      env,
      adminListUrl,
    );
    assert.equal(rList.status, 200);
    const listData = await rList.json();
    assert.equal(listData.reviews.length, 1);
    const reviewId = listData.reviews[0].id;

    const rHide = await handleAdminModerateReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/reviews/moderate', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${ownerToken}`, 'x-brand-code': BRAND },
        body: JSON.stringify({ id: reviewId, action: 'hide' }),
      }),
      env,
    );
    assert.equal(rHide.status, 200);
    const rPubAfterHide = await handleGetReviews(new Request(pubUrl.toString()), env, pubUrl);
    assert.equal((await rPubAfterHide.json()).review_count, 0);

    const rDel = await handleAdminDeleteReview(
      new Request(`https://nc-middle.socialagent.site/api/nc/v1/admin/reviews/${reviewId}`, {
        method: 'DELETE',
        headers: { authorization: `Bearer ${ownerToken}`, 'x-brand-code': BRAND },
      }),
      env,
      reviewId,
    );
    assert.equal(rDel.status, 200);

    // 11. Course grant with matching invoice_id succeeds for target_type: 'course'
    brandKv.store.set(
      `access:${BRAND}:buyer@example.com:hsc-physics-1`,
      JSON.stringify({ status: 'active', invoice_id: 'INV-COURSE-201' }),
    );
    const rCourse = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'course',
          target_id: 'hsc-physics-1',
          invoice_id: 'INV-COURSE-201',
          reviewer_name: 'Student Rafi',
          rating: 5,
          comment: 'Clear explanations and great practice exams.',
        }),
      }),
      env,
    );
    assert.equal(rCourse.status, 201);

    // 12. reviews_enabled: false blocks writes (403)
    const disabledPost = JSON.parse(brandKv.store.get(`post:${BRAND}:gadgets:smart-watch`));
    disabledPost.reviews_enabled = false;
    brandKv.store.set(`post:${BRAND}:gadgets:smart-watch`, JSON.stringify(disabledPost));
    const rDisabled = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-PAID-101',
          rating: 5,
          comment: 'Should be blocked when OFF',
        }),
      }),
      env,
    );
    assert.equal(rDisabled.status, 403);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Verified Reviews approve_first moderation queues reviews as pending', async () => {
  const { env } = setupReviewEnv({ designConfig: { reviewsModeration: 'approve_first' } });
  const buyerToken = signTestJwt({ sub: 'buyer2@example.com', brand_unique_code: BRAND });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    if (String(input).includes('/api/auth/nc/orders')) {
      return jsonRes({
        ok: true,
        orders: [{ invoice_id: 'INV-MOD-1', brand_unique_code: BRAND, status: 'completed', order_items: [{ product_slug: 'smart-watch' }] }],
      });
    }
    return jsonRes({ ok: true });
  };
  try {
    const r = await handleSubmitReview(
      new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-brand-code': BRAND,
          authorization: `Bearer ${buyerToken}`,
        },
        body: JSON.stringify({
          target_type: 'post',
          target_id: 'smart-watch',
          invoice_id: 'INV-MOD-1',
          reviewer_name: 'Nusrat',
          rating: 4,
          comment: 'Waiting for moderation approval.',
        }),
      }),
      env,
    );
    assert.equal(r.status, 201);
    const data = await r.json();
    assert.equal(data.status, 'pending');
    assert.equal(data.review_count, 0, 'pending review must not appear in public count yet');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('SEO audit & SSR Verified Reviews: Product/Course/Article/BreadcrumbList JSON-LD, OG/Twitter, XSS escape, 160-char category meta, private noindex', async () => {
  const longCatDesc = 'Premium curated gadgets and accessories delivered fast across Bangladesh. '.repeat(7).slice(0, 500);
  const design = {
    ...DEFAULT_DESIGN,
    siteName: 'Test Shop',
    tagline: 'Trusted Store',
    categories: [
      { id: 'gadgets', name: 'Gadgets', slug: 'gadgets', order_index: 1, description: longCatDesc },
    ],
  };

  // 1. Product post with verified review (XSS escaped) + JSON-LD Product + aggregateRating + BreadcrumbList
  const productPost = {
    slug: 'smart-watch',
    title: 'Smart Watch Pro',
    body: 'Full body description about Smart Watch Pro with AMOLED display.',
    category: 'gadgets',
    price: 1990,
    thumb_url: 'https://cdn.example/watch.jpg',
    product_type: 'physical',
    status: 'published',
    reviews_enabled: true,
    seoTitle: 'Smart Watch Pro BD | Best Price',
    seoDescription: 'Buy Smart Watch Pro with 7-day battery life and fast delivery.',
    rating: 4.8,
    rating_count: 1,
    reviews: [
      {
        id: 'rev_1',
        reviewer_name: 'Karim',
        rating: 5,
        comment: 'Nice! <script>alert("xss")</script>',
        verified_purchase: true,
        created_at: '2027-01-01T00:00:00.000Z',
      },
    ],
  };
  const { res: prodRes, html: prodHtml } = await fetchClientRoute('/category/gadgets/smart-watch', {
    design,
    posts: [productPost],
    postDetail: productPost,
  });
  assert.equal(prodRes.status, 200);
  assert.match(prodHtml, /<title>Smart Watch Pro BD \| Best Price(?:\s*[|—-]\s*Test Shop)?<\/title>/);
  assert.match(prodHtml, /<meta name="description" content="Buy Smart Watch Pro with 7-day battery life and fast delivery\." \/>/);
  assert.match(prodHtml, /<link rel="canonical" href="https:\/\/shop\.example\/category\/gadgets\/smart-watch" \/>/);
  assert.match(prodHtml, /<meta property="og:type" content="product" \/>/);
  assert.match(prodHtml, /<meta property="og:url" content="https:\/\/shop\.example\/category\/gadgets\/smart-watch" \/>/);
  assert.match(prodHtml, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(prodHtml, /Verified Purchase/);
  assert.doesNotMatch(prodHtml, /<script>alert\("xss"\)<\/script>/, 'review XSS payload must be escaped in HTML');
  assert.match(prodHtml, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);

  const prodLd = parseJsonLdBlocks(prodHtml);
  assert.equal(prodLd.length, 1);
  const graph = prodLd[0]['@graph'] || [];
  assert.ok(graph.some((n) => n['@type'] === 'Product' && n.aggregateRating?.ratingValue === 4.8));
  assert.ok(graph.some((n) => n['@type'] === 'BreadcrumbList'));

  // 2. reviews_enabled: false hides reviews section in SSR HTML
  const noRevPost = { ...productPost, slug: 'no-rev-watch', reviews_enabled: false };
  const { html: noRevHtml } = await fetchClientRoute('/category/gadgets/no-rev-watch', {
    design,
    posts: [noRevPost],
    postDetail: noRevPost,
  });
  assert.doesNotMatch(noRevHtml, /id="sa-reviews"/);

  // 3. EdTech Course post emits Course JSON-LD
  const coursePost = {
    slug: 'hsc-physics',
    title: 'HSC Physics Masterclass',
    body: 'Complete HSC Physics preparation.',
    category: 'gadgets',
    course_id: 'hsc-physics-1',
    price: 1500,
    thumb_url: 'https://cdn.example/physics.jpg',
    status: 'published',
  };
  const { html: courseHtml } = await fetchClientRoute('/category/gadgets/hsc-physics', {
    design,
    posts: [coursePost],
    postDetail: coursePost,
  });
  const courseLd = parseJsonLdBlocks(courseHtml)[0]['@graph'] || [];
  assert.ok(courseLd.some((n) => n['@type'] === 'Course'));

  // 4. Public custom page emits Article JSON-LD and og:type="article"
  const articlePage = {
    slug: 'buying-guide',
    title: 'Smartwatch Buying Guide',
    body: 'How to pick the right smartwatch for daily use.',
    category: 'gadgets',
    is_custom_page: true,
    is_private: false,
    isHidden: false,
    status: 'published',
  };
  const { html: artHtml } = await fetchClientRoute('/category/gadgets/buying-guide', {
    design,
    posts: [articlePage],
    postDetail: articlePage,
  });
  assert.match(artHtml, /<meta property="og:type" content="article" \/>/);
  assert.ok((parseJsonLdBlocks(artHtml)[0]['@graph'] || []).some((n) => n['@type'] === 'Article'));

  // 5. Category page reuses 500-char Category Description trimmed to <=160 chars + BreadcrumbList JSON-LD
  const { html: catHtml } = await fetchClientRoute('/category/gadgets', {
    design,
    posts: [productPost],
  });
  const metaDescMatch = catHtml.match(/<meta name="description" content="([^"]*)" \/>/);
  assert.ok(metaDescMatch, 'category page must emit meta description');
  assert.ok(metaDescMatch[1].length > 50 && metaDescMatch[1].length <= 160, `category meta description length must be <= 160 (got ${metaDescMatch[1].length})`);
  const catLd = parseJsonLdBlocks(catHtml);
  assert.ok(catLd.some((b) => b['@type'] === 'BreadcrumbList'));

  // 6. Private page emits noindex, nofollow, no-store, and is excluded from filterPublicPosts and /sitemap.xml
  const privatePage = {
    slug: 'secret-vip-offer',
    title: 'VIP Secret Offer',
    body: 'Private link only.',
    category: 'gadgets',
    is_custom_page: true,
    is_private: true,
    isHidden: false,
    status: 'published',
  };
  assert.equal(filterPublicPosts([productPost, privatePage]).length, 1);
  const { res: privRes, html: privHtml } = await fetchClientRoute('/category/gadgets/secret-vip-offer', {
    design,
    posts: [productPost, privatePage],
    postDetail: privatePage,
  });
  assert.equal(privRes.status, 200);
  assert.match(privHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
  assert.match(String(privRes.headers.get('cache-control') || ''), /no-store/);

  const { html: sitemapXml } = await fetchClientRoute('/sitemap.xml', {
    design,
    posts: [productPost, privatePage],
  });
  assert.match(sitemapXml, /smart-watch/);
  assert.doesNotMatch(sitemapXml, /secret-vip-offer/, 'private page must be excluded from sitemap.xml');

  // 7. /account and /admin emit noindex, nofollow
  const ownerJwt = signTestJwt({ sub: 'owner@example.com' });
  const { res: acctRes, html: acctHtml } = await fetchClientRoute('/account', { design, cookie: `nc_session=${ownerJwt}` });
  assert.equal(acctRes.status, 200);
  assert.match(acctHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
  const { res: adminRes, html: adminHtml } = await fetchClientRoute('/admin', { design, cookie: `nc_session=${ownerJwt}` });
  assert.equal(adminRes.status, 200);
  assert.match(adminHtml, /<meta name="robots" content="noindex, nofollow" \/>/);
});

test('Generated client worker and dashboard proxy allowlist are synced for Phase C', async () => {
  const clientSrc = await readFile(new URL('../nocode-client-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(clientSrc, /\/__sa_reviews/);
  assert.match(clientSrc, /application\/ld\+json/);
  assert.match(clientSrc, /serializeJsonLdSafe/);

  const sectionSiteSrc = await readFile(new URL('../shared/sectionSite.js', import.meta.url), 'utf8');
  assert.match(sectionSiteSrc, /\/nc-admin\/reviews/);
  assert.match(sectionSiteSrc, /\/nc-admin\/reviews\/moderate/);
});

test('verified_reviews pricing parity across all 4 catalogs (BDT 250 / USD 2 / 30 days)', async () => {
  const seed = JSON.parse(await readFile(new URL('../docs/platform-pricing.seed.json', import.meta.url), 'utf8'));
  const cat = PLATFORM_SERVICES.find((s) => s.id === 'verified_reviews');
  const billing = UNIFIED_PLATFORM_SERVICES.find((s) => s.id === 'verified_reviews');
  const access = DEFAULT_SERVICES.find((s) => s.id === 'verified_reviews');
  const seeded = seed.services.find((s) => s.id === 'verified_reviews');

  assert.ok(cat && billing && access && seeded, 'verified_reviews must exist in all 4 pricing sources');
  assert.equal(cat.price, 250);
  assert.equal(cat.priceUsd, 2);
  assert.equal(cat.days, 30);
  assert.equal(billing.price, 250);
  assert.equal(billing.price_usd, 2);
  assert.equal(billing.price_bdt, 250);
  assert.equal(SERVICE_KV_TARGETS.verified_reviews, 'service');
  assert.equal(access.price, 250);
  assert.equal(access.days, 30);
  assert.ok(SERVICE_IDS.includes('verified_reviews'));
  assert.equal(seeded.price, 250);
});

test('verified_reviews subscription gating preserves stored data in Admin and enriches target metadata for filtering', async () => {
  const { env, poolKv, brandKv } = setupReviewEnv();
  const serviceKv = createMockKv();
  env.SOCIAL_AGENT_WEBSITE_SERVICE_KV = serviceKv;
  const site = JSON.parse(poolKv.store.get(`nc:pool:site:${BRAND}`));
  site.client_id = 'client-rev-1';
  poolKv.store.set(`nc:pool:site:${BRAND}`, JSON.stringify(site));

  // Seed one stored approved review on smart-watch
  brandKv.store.set(`reviews:${BRAND}`, JSON.stringify([
    {
      id: 'rev_seed_1',
      brand_code: BRAND,
      target_type: 'post',
      target_id: 'smart-watch',
      user_id: 'buyer@example.com',
      reviewer_name: 'Rafi',
      invoice_id: 'INV-SEED-1',
      rating: 5,
      comment: 'Solid build quality!',
      status: 'approved',
      verified_purchase: true,
      created_at: '2027-01-01T00:00:00.000Z',
    },
  ]));

  // Mark client subscription expired
  await serviceKv.put('client:client-rev-1:services', {
    services: {
      verified_reviews: { status: 'off', expires_at: '2020-01-01T00:00:00.000Z' },
    },
  });

  // Public GET stays non-crashing and hides reviews while inactive
  const pubUrl = new URL(`https://nc-middle.socialagent.site/api/nc/v1/reviews?target_type=post&target_id=smart-watch&brand=${BRAND}`);
  const pubRes = await handleGetReviews(new Request(pubUrl.toString()), env, pubUrl);
  assert.equal(pubRes.status, 200);
  const pubData = await pubRes.json();
  assert.equal(pubData.subscription_active, false);
  assert.equal(pubData.reviews_enabled, false);
  assert.equal(pubData.review_count, 0);
  assert.deepEqual(pubData.reviews, []);

  // Submit review blocked while inactive (402)
  const buyerToken = signTestJwt({ sub: 'buyer@example.com', brand_unique_code: BRAND });
  const submitRes = await handleSubmitReview(
    new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brand-code': BRAND, authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ target_type: 'post', target_id: 'smart-watch', invoice_id: 'INV-1234', rating: 5, comment: 'Trying while expired' }),
    }),
    env,
  );
  assert.equal(submitRes.status, 402);

  // Admin list still preserves stored data (read-only) with target_title, target_reviews_enabled, targets[], and subscription.active=false
  const ownerToken = signTestJwt({ sub: 'owner@example.com' });
  const adminUrl = new URL('https://nc-middle.socialagent.site/api/nc/v1/admin/reviews');
  const adminRes = await handleAdminListReviews(
    new Request(adminUrl.toString(), { headers: { authorization: `Bearer ${ownerToken}`, 'x-brand-code': BRAND } }),
    env,
    adminUrl,
  );
  assert.equal(adminRes.status, 200);
  const adminData = await adminRes.json();
  assert.equal(adminData.subscription.active, false);
  assert.equal(adminData.subscription.price_bdt, 250);
  assert.equal(adminData.reviews.length, 1);
  assert.equal(adminData.reviews[0].target_title, 'Smart Watch Pro');
  assert.equal(adminData.reviews[0].target_reviews_enabled, true);
  assert.equal(adminData.targets.length, 1);
  assert.equal(adminData.targets[0].title, 'Smart Watch Pro');
  assert.doesNotMatch(JSON.stringify(adminData), /buyer@example\.com/);

  // Global OFF returns 403 on submit
  await serviceKv.put('platform:pricing', {
    services: [{ id: 'verified_reviews', price: 250, available: true, visible: true, global_enabled: false }],
  });
  const globalOffRes = await handleSubmitReview(
    new Request('https://nc-middle.socialagent.site/api/nc/v1/reviews', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-brand-code': BRAND, authorization: `Bearer ${buyerToken}` },
      body: JSON.stringify({ target_type: 'post', target_id: 'smart-watch', invoice_id: 'INV-1234', rating: 5, comment: 'Global off' }),
    }),
    env,
  );
  assert.equal(globalOffRes.status, 403);
});

