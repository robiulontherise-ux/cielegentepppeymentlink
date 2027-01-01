import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_DESIGN,
  buildClientWorkerSource,
} from '../middle-worker/src/clientTemplate.js';
import {
  filterPublicPosts,
  handleAdminSession,
} from '../middle-worker/src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../..');
const BRAND = '12-000042';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeJwt(payload) {
  const encode = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.sig`;
}

async function loadWorker(design = DEFAULT_DESIGN) {
  const source = buildClientWorkerSource({ design });
  const encoded = Buffer.from(source, 'utf8').toString('base64');
  const mod = await import(`data:text/javascript;base64,${encoded}#acct-reg-${Math.random().toString(36).slice(2)}`);
  return mod.default;
}

function makeEnv(overrides = {}) {
  return {
    BRAND_UNIQUE_CODE: BRAND,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    AUTH_EXCHANGE_URL: 'https://socialagent.site/api/auth/nc/exchange',
    WORKER_API_KEY: 'worker-api-key-with-enough-length',
    SITE_TYPE: 'edtech',
    ...overrides,
  };
}

function extractInlineScripts(html) {
  const scripts = [];
  const re = /<script>([\s\S]*?)<\/script>/g;
  let match;
  while ((match = re.exec(html)) !== null) scripts.push(match[1]);
  return scripts;
}

test('non-owner login lands on /account, hides Open Admin Panel, and /admin redirects non-owners cleanly', async () => {
  const originalFetch = globalThis.fetch;
  const studentJwt = makeJwt({
    sub: 'student@example.com',
    email: 'student@example.com',
    role: 'student',
  });
  globalThis.fetch = async (input, init = {}) => {
    const href = String(input);
    if (href.includes('/api/auth/nc/exchange')) {
      return jsonResponse({ ok: true, token: studentJwt });
    }
    if (href.includes('/api/nc/v1/admin/session')) {
      return jsonResponse({ message: 'Forbidden.' }, 403);
    }
    return jsonResponse({ ok: true, posts: [] });
  };
  try {
    const worker = await loadWorker();

    // Login callback (Email or Telegram) with no ?next= redirects to /account, NOT /admin.
    const cbRes = await worker.fetch(
      new Request('https://rsgedu.online/auth/callback?code=student-code'),
      makeEnv(),
      { waitUntil() {} },
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/account');

    // Non-owner visiting /account sees buyer/student dashboard WITHOUT Open Admin Panel.
    const acctRes = await worker.fetch(
      new Request('https://rsgedu.online/account', {
        headers: { cookie: `nc_session=${studentJwt}` },
      }),
      makeEnv(),
      { waitUntil() {} },
    );
    assert.equal(acctRes.status, 200);
    const acctHtml = await acctRes.text();
    assert.match(acctHtml, /My Account/);
    assert.doesNotMatch(acctHtml, /Open Admin Panel/);
    assert.doesNotMatch(acctHtml, /href="\/admin">Admin Panel</);

    // Non-owner visiting /admin or /admin/settings is redirected to /account and NEVER sees Site Settings.
    for (const adminPath of ['/admin', '/admin/', '/admin/settings']) {
      const adminRes = await worker.fetch(
        new Request(`https://rsgedu.online${adminPath}`, {
          headers: { cookie: `nc_session=${studentJwt}` },
        }),
        makeEnv(),
        { waitUntil() {} },
      );
      assert.equal(adminRes.status, 302, `${adminPath} must deny non-owner`);
      assert.equal(adminRes.headers.get('location'), '/account');
      const body = await adminRes.text();
      assert.doesNotMatch(body, /Site Settings|Branding &amp; Theme|data-pick=/);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('owner login lands on /account with Open Admin Panel link, and verified owner can open /admin', async () => {
  const originalFetch = globalThis.fetch;
  const ownerJwt = makeJwt({
    sub: 'Owner@Example.com',
    email: 'Owner@Example.com',
  });
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/auth/nc/exchange')) {
      return jsonResponse({ ok: true, token: ownerJwt });
    }
    if (href.includes('/api/nc/v1/admin/session')) {
      return jsonResponse({ ok: true, owner: true });
    }
    if (href.includes('/api/nc/v1/posts')) {
      return jsonResponse({ ok: true, posts: [] });
    }
    return jsonResponse({ ok: true });
  };
  try {
    const worker = await loadWorker();

    // Even the owner lands on /account after normal storefront login (no forced /admin redirect).
    const cbRes = await worker.fetch(
      new Request('https://rsgedu.online/auth/callback?code=owner-code'),
      makeEnv(),
      { waitUntil() {} },
    );
    assert.equal(cbRes.status, 302);
    assert.equal(cbRes.headers.get('location'), '/account');

    // Owner dashboard shows subtle Open Admin Panel link.
    const acctRes = await worker.fetch(
      new Request('https://rsgedu.online/account', {
        headers: { cookie: `nc_session=${ownerJwt}` },
      }),
      makeEnv(),
      { waitUntil() {} },
    );
    assert.equal(acctRes.status, 200);
    const acctHtml = await acctRes.text();
    assert.match(acctHtml, /href="\/admin">Open Admin Panel</);

    // Verified owner can still open /admin directly.
    const adminRes = await worker.fetch(
      new Request('https://rsgedu.online/admin', {
        headers: { cookie: `nc_session=${ownerJwt}` },
      }),
      makeEnv(),
      { waitUntil() {} },
    );
    assert.equal(adminRes.status, 200);
    const adminHtml = await adminRes.text();
    assert.match(adminHtml, /data-pick="primaryColor"/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('all /account tabs return HTTP 200 with friendly empty states and valid JS when KV/upstream is empty', async () => {
  const originalFetch = globalThis.fetch;
  const studentJwt = makeJwt({
    sub: 'student@example.com',
    email: 'student@example.com',
    role: 'student',
  });
  // Simulate missing/empty/404 upstream data to ensure zero 1101 crashes.
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/nc/v1/admin/session')) {
      return jsonResponse({ message: 'Forbidden.' }, 403);
    }
    return jsonResponse({ ok: false, message: 'Not found' }, 404);
  };
  try {
    const worker = await loadWorker();
    const cases = [
      {
        path: '/account/courses',
        siteType: 'edtech',
        emptyText: /No courses yet\. Purchased courses will appear here\./,
      },
      {
        path: '/account/exams',
        siteType: 'edtech',
        emptyText: /No exams yet\. Available course exams will appear here\./,
        activeTabCheck: /var activeTab="exams";/,
      },
      {
        path: '/account/orders',
        siteType: 'edtech',
        emptyText: /No orders yet\./,
      },
      {
        path: '/account/access',
        siteType: 'edtech',
        emptyText: /No access yet\. Active course or product access will appear here\./,
      },
      {
        path: '/account/results',
        siteType: 'edtech',
        emptyText: /No exam results yet\. Completed exams will appear here\./,
      },
      {
        path: '/account/wishlist',
        siteType: 'ecommerce',
        emptyText: /No saved items yet\./,
      },
    ];

    for (const tc of cases) {
      const res = await worker.fetch(
        new Request(`https://rsgedu.online${tc.path}`, {
          headers: { cookie: `nc_session=${studentJwt}` },
        }),
        makeEnv({ SITE_TYPE: tc.siteType }),
        { waitUntil() {} },
      );
      assert.equal(res.status, 200, `${tc.path} must return 200 without 1101 crash`);
      const html = await res.text();
      assert.match(html, tc.emptyText, `${tc.path} must render friendly empty state`);
      if (tc.activeTabCheck) assert.match(html, tc.activeTabCheck, `${tc.path} must activate matching tab`);
      for (const script of extractInlineScripts(html)) {
        assert.doesNotThrow(() => new Function(script), `${tc.path} inline script must parse cleanly`);
      }
      // Verify nav is not rendered twice on /account/courses or /account/exams.
      const navMatches = html.match(/class="acct-nav"/g) || [];
      assert.equal(navMatches.length, 1, `${tc.path} must render account nav exactly once`);
    }

    // /account/api/courses, /account/api/orders, /account/api/results return 200 empty arrays on missing/404 upstream.
    for (const [apiPath, key] of [
      ['/account/api/courses', 'courses'],
      ['/account/api/orders', 'orders'],
      ['/account/api/results', 'results'],
    ]) {
      const apiRes = await worker.fetch(
        new Request(`https://rsgedu.online${apiPath}`, {
          headers: {
            cookie: `nc_session=${studentJwt}`,
            'x-requested-with': 'nc-test',
          },
        }),
        makeEnv({ MIDDLE_WORKER_URL: '' }),
        { waitUntil() {} },
      );
      assert.equal(apiRes.status, 200, `${apiPath} must return 200 even when MIDDLE_WORKER_URL is unset`);
      const data = await apiRes.json();
      assert.equal(data.ok, true);
      assert.deepEqual(data[key], []);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Make this a Custom Hidden Page is removed from Posts and private toggle is scoped to Pages only', async () => {
  const adminPanelSrc = await readFile(path.join(repoRoot, 'src/mysite/components/AdminPanel.tsx'), 'utf8');
  assert.doesNotMatch(adminPanelSrc, /Make this a Custom Hidden Page/);
  assert.match(adminPanelSrc, /\{isEditingPage && \(\s*<label[\s\S]*?Hidden \/ Link-Only Page \(Private\)/);
  assert.match(adminPanelSrc, /is_hidden:\s*isEditingPage \? isCustomPage : false/);
  assert.match(adminPanelSrc, /isHidden:\s*isEditingPage \? isCustomPage : false/);

  // Explicit Posts (is_custom_page: false) are never silently hidden even if legacy isHidden was true;
  // Pages (is_custom_page: true) and legacy untyped hidden items stay hidden.
  const filtered = filterPublicPosts([
    { slug: 'visible-post', is_custom_page: false, isHidden: true },
    { slug: 'hidden-page', is_custom_page: true, isHidden: true },
    { slug: 'legacy-hidden', isHidden: true },
    { slug: 'normal-post', is_custom_page: false, isHidden: false },
  ]).map((p) => p.slug);
  assert.deepEqual(filtered, ['visible-post', 'normal-post']);
});

test('handleAdminSession rejects non-owners with 403 and accepts owner case-insensitively', async () => {
  const siteRecord = {
    brand_unique_code: BRAND,
    owner_email: 'Owner@RSGEdu.Online',
  };
  const makeKv = (map) => ({
    async get(key, type) {
      const val = map[key];
      if (val === undefined) return null;
      return type === 'json' ? val : JSON.stringify(val);
    },
  });
  const env = {
    NC_POOL_STATE_KV: makeKv({ [`nc:pool:site:${BRAND}`]: siteRecord }),
    BRAND_KV: makeKv({}),
    JWT_Secret: 'super-secret-signing-key-for-tests-1234',
  };

  // Sign minimal HS256 JWTs for owner (different case) and customer.
  const sign = async (payload) => {
    const enc = new TextEncoder();
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const key = await crypto.subtle.importKey('raw', enc.encode(env.JWT_Secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${body}`));
    return `${header}.${body}.${Buffer.from(sig).toString('base64url')}`;
  };

  const nowSec = Math.floor(Date.now() / 1000);
  const ownerTok = await sign({ iss: 'social-agent', sub: 'owner@rsgedu.online', email: 'owner@rsgedu.online', brand_unique_code: BRAND, exp: nowSec + 3600 });
  const buyerTok = await sign({ iss: 'social-agent', sub: 'buyer@rsgedu.online', email: 'buyer@rsgedu.online', brand_unique_code: BRAND, exp: nowSec + 3600 });

  const deniedRes = await handleAdminSession(new Request('https://nc-middle.example/api/nc/v1/admin/session', {
    headers: { authorization: `Bearer ${buyerTok}`, 'x-brand-code': BRAND },
  }), env);
  assert.equal(deniedRes.status, 403);

  const okRes = await handleAdminSession(new Request('https://nc-middle.example/api/nc/v1/admin/session', {
    headers: { authorization: `Bearer ${ownerTok}`, 'x-brand-code': BRAND },
  }), env);
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true, owner: true });
});
