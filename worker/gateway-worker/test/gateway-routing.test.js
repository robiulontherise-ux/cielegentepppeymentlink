import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyHost, handleRequest, isNoStorePath, motherHosts, pagesOriginFor } from '../src/index.js';
import { diagnoseServiceHost, pickOriginUrl, readServiceHost, resetHostCache } from '../src/registry.js';
import { buildTrackerTag, TRACKER_PATH, TRACKER_SCRIPT_PATH } from '../src/tracker.js';
import { escapeHtml, escapeJsonForScript } from '../../shared/html.js';
import { isBotUserAgent } from '../src/bot.js';

const MOTHER = 'socialagent.site';
const WWW = `www.${MOTHER}`;
const CUSTOM_HOST = 'shop.example.com';
const ORIGIN = 'https://origin.example.net';
const PAGES = 'https://mainbdsed.pages.dev';
const GOOGLEBOT_UA = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

function makeKv(records = {}) {
  const store = new Map(
    Object.entries(records).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
  );
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()].filter((key) => key.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true, cursor: '' };
    },
  };
}

const CAPI_CONFIG = {
  meta: { pixel_id: '1234567890', access_token: 'meta-token' },
  ga4: { measurement_id: 'G-TEST123', api_secret: 'ga-secret' },
  tiktok: { pixel_code: 'TT123', access_token: 'tiktok-token' },
  x: { pixel_id: 'X123', access_token: 'x-token' },
  linkedin: { conversion_id: 'LC123', access_token: 'linkedin-token' },
  pinterest: { ad_account_id: 'PA123', access_token: 'pinterest-token' },
};

function makeEnv({ capi = null, kvRecords = null } = {}) {
  const calls = { auth: [], seo: [] };
  const records = kvRecords || {
    [CUSTOM_HOST]: {
      hostname: CUSTOM_HOST,
      brand_unique_code: '12-000012',
      status: 'on',
      origin_url: ORIGIN,
      ...(capi ? { capi } : {}),
    },
    'off.example.com': {
      hostname: 'off.example.com',
      brand_unique_code: '12-000013',
      status: 'off',
      origin_url: ORIGIN,
    },
  };

  const env = {
    MOTHER_HOST: MOTHER,
    MOTHER_WWW_HOST: WWW,
    MOTHER_SITE_ORIGIN: PAGES,
    GATEWAY_HTML_CACHE_TTL: '30',
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: makeKv(records),
    AUTH_WORKER: {
      fetch: async (request) => {
        calls.auth.push(request.url);
        return new Response('auth-worker', { status: 200, headers: { 'content-type': 'text/plain' } });
      },
    },
    SEO_WORKER: {
      fetch: async (request) => {
        calls.seo.push(request.url);
        return new Response('<html><head><title>seo</title></head><body>seo</body></html>', {
          headers: { 'content-type': 'text/html' },
        });
      },
    },
  };
  return { env, calls };
}

function stubFetch(handler) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    calls.push(request);
    return handler(request, calls.length);
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function stubHtmlRewriter() {
  const original = globalThis.HTMLRewriter;
  const state = { selectors: [], transforms: 0 };
  globalThis.HTMLRewriter = class FakeHtmlRewriter {
    on(selector) {
      state.selectors.push(selector);
      return this;
    }

    transform(response) {
      state.transforms += 1;
      return response;
    }
  };
  return {
    state,
    restore() {
      if (original === undefined) delete globalThis.HTMLRewriter;
      else globalThis.HTMLRewriter = original;
    },
  };
}

function makeCtx() {
  const pending = [];
  return {
    pending,
    waitUntil(promise) {
      pending.push(promise);
    },
    passThroughOnException() {},
  };
}

test('classifyHost keeps the mother site and treats everything else as custom', () => {
  const { env } = makeEnv();
  assert.equal(classifyHost(MOTHER, env), 'mother');
  assert.equal(classifyHost(WWW, env), 'mother');
  assert.equal(classifyHost('socialagent.site.', env), 'mother');
  assert.equal(classifyHost(CUSTOM_HOST, env), 'custom');
  assert.equal(classifyHost('cname.socialagent.site', env), 'custom');
  assert.deepEqual([...motherHosts(env)].sort(), [MOTHER, WWW].sort());
  assert.equal(pagesOriginFor(env), PAGES);
});

test('isBotUserAgent matches crawlers and ignores browsers', () => {
  assert.equal(isBotUserAgent(GOOGLEBOT_UA), true);
  assert.equal(isBotUserAgent('facebookexternalhit/1.1'), true);
  assert.equal(isBotUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36'), false);
  assert.equal(isBotUserAgent(''), false);
});

test('mother /api/auth and /api/auth/* go to AUTH_WORKER only', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response('pages', { status: 200 }));
  try {
    const login = await handleRequest(
      new Request(`https://${MOTHER}/api/auth/login`, { method: 'POST', body: '{}' }),
      env,
      makeCtx(),
    );
    assert.equal(await login.text(), 'auth-worker');
    assert.equal(calls.auth.length, 1);
    assert.equal(calls.seo.length, 0);
    assert.equal(fetcher.calls.length, 0);

    const me = await handleRequest(new Request(`https://${WWW}/api/auth/me`), env, makeCtx());
    assert.equal(await me.text(), 'auth-worker');
    assert.equal(calls.auth.length, 2);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('mother: /api/authzzz is NOT an auth path', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response('<html><body>pages</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    await handleRequest(new Request(`https://${MOTHER}/api/authzzz`), env, makeCtx());
    assert.equal(calls.auth.length, 0);
    assert.equal(fetcher.calls.length, 1);
  } finally {
    fetcher.restore();
  }
});

test('mother bot goes to SEO_WORKER only', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response('pages', { status: 200 }));
  try {
    const response = await handleRequest(
      new Request(`https://${MOTHER}/pricing`, { headers: { 'user-agent': GOOGLEBOT_UA } }),
      env,
      makeCtx(),
    );
    assert.match(await response.text(), /seo/);
    assert.equal(calls.seo.length, 1);
    assert.equal(calls.auth.length, 0);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('mother guest (logged in or not) is served from mainbdsed.pages.dev', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response(
    '<html><head><meta name="robots" content="noindex"></head><body>main site</body></html>',
    { headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex, nofollow' } },
  ));
  try {
    const response = await handleRequest(
      new Request(`https://${WWW}/dashboard?tab=billing`, { headers: { cookie: 'session=abc' } }),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), null);
    assert.equal(fetcher.calls.length, 1);
    const upstream = new URL(fetcher.calls[0].url);
    assert.equal(upstream.origin, PAGES);
    assert.equal(upstream.pathname, '/dashboard');
    assert.equal(upstream.search, '?tab=billing');
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.seo.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('mother without the SEO_WORKER binding falls back to the Pages site', async () => {
  const { env } = makeEnv();
  delete env.SEO_WORKER;
  const fetcher = stubFetch(async () => new Response('<html><body>pages</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(
      new Request(`https://${MOTHER}/`, { headers: { 'user-agent': GOOGLEBOT_UA } }),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(fetcher.calls.length, 1);
  } finally {
    fetcher.restore();
  }
});

test('custom /api/auth/* goes to the origin server, never to AUTH_WORKER', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response('<html><body>origin</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(
      new Request(`https://${CUSTOM_HOST}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{"email":"a@b.co"}',
      }),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.seo.length, 0);
    assert.equal(fetcher.calls.length, 1);
    const upstream = new URL(fetcher.calls[0].url);
    assert.equal(upstream.origin, ORIGIN);
    assert.equal(upstream.pathname, '/api/auth/login');
  } finally {
    fetcher.restore();
  }
});

test('custom bot gets the raw origin response (never SEO_WORKER, no injection)', async () => {
  const { env, calls } = makeEnv();
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('<html><body><h1>origin</h1></body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(
      new Request(`https://${CUSTOM_HOST}/product/1`, { headers: { 'user-agent': GOOGLEBOT_UA } }),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(calls.seo.length, 0);
    assert.equal(calls.auth.length, 0);
    assert.equal(rewriter.state.transforms, 0);
    assert.equal(rewriter.state.selectors.length, 0);
    assert.equal(fetcher.calls.length, 1);
    assert.equal(new URL(fetcher.calls[0].url).origin, ORIGIN);
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('custom bot also skips AUTH_WORKER for /api/auth/*', async () => {
  const { env, calls } = makeEnv();
  const fetcher = stubFetch(async () => new Response('origin', { status: 200 }));
  try {
    await handleRequest(
      new Request(`https://${CUSTOM_HOST}/api/auth/me`, { headers: { 'user-agent': GOOGLEBOT_UA } }),
      env,
      makeCtx(),
    );
    assert.equal(calls.auth.length, 0);
    assert.equal(fetcher.calls.length, 1);
  } finally {
    fetcher.restore();
  }
});

test('custom host with status "off" answers 403 Service Suspended', async () => {
  const { env } = makeEnv();
  const fetcher = stubFetch(async () => new Response('should not be fetched', { status: 200 }));
  try {
    const response = await handleRequest(new Request('https://off.example.com/'), env, makeCtx());
    assert.equal(response.status, 403);
    assert.match(await response.text(), /Service Suspended/);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('unregistered custom host answers 503 Service Suspended', async () => {
  const { env } = makeEnv();
  const fetcher = stubFetch(async () => new Response('should not be fetched', { status: 200 }));
  try {
    const response = await handleRequest(new Request('https://unknown.example.com/'), env, makeCtx());
    assert.equal(response.status, 503);
    assert.match(await response.text(), /Service Suspended/);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('custom host without origin_url answers 502 instead of proxying to itself', async () => {
  const { env } = makeEnv({
    kvRecords: {
      'no-origin.example.com': {
        hostname: 'no-origin.example.com',
        brand_unique_code: '12-000099',
        status: 'on',
        site_url: 'https://no-origin.example.com',
      },
    },
  });
  const fetcher = stubFetch(async () => new Response('should not be fetched', { status: 200 }));
  try {
    const response = await handleRequest(new Request('https://no-origin.example.com/'), env, makeCtx());
    assert.equal(response.status, 502);
    assert.match(await response.text(), /Origin Not Configured/);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('custom visitor gets the reverse proxy, cache header and TimeTrackerInjector', async () => {
  const { env } = makeEnv();
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('<html><body><h1>shop</h1></body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(
      new Request(`https://${CUSTOM_HOST}/product/1?utm_source=fb`),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-gateway-cache'), 'MISS');
    assert.ok(rewriter.state.selectors.includes('body'));
    assert.equal(rewriter.state.transforms, 1);
    const upstream = new URL(fetcher.calls[0].url);
    assert.equal(upstream.origin, ORIGIN);
    assert.equal(upstream.pathname, '/product/1');
    assert.equal(upstream.search, '?utm_source=fb');
    assert.equal(fetcher.calls[0].headers.get('x-forwarded-host'), CUSTOM_HOST);
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('custom visitor cache: MISS stores the page, HIT short-circuits the origin', async () => {
  const originalCaches = globalThis.caches;
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(key) {
        const cached = store.get(key.url);
        return cached ? cached.clone() : null;
      },
      async put(key, response) {
        store.set(key.url, response.clone());
      },
    },
  };
  const { env } = makeEnv();
  const fetcher = stubFetch(async () => new Response('<html><body>shop</body></html>', {
    headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' },
  }));
  try {
    const context = makeCtx();
    const first = await handleRequest(new Request(`https://${CUSTOM_HOST}/cached-page`), env, context);
    assert.equal(first.headers.get('x-gateway-cache'), 'MISS');
    await Promise.all(context.pending);
    assert.equal(store.size, 1);
    assert.match(await first.text(), /shop/);

    const second = await handleRequest(new Request(`https://${CUSTOM_HOST}/cached-page`), env, makeCtx());
    assert.equal(second.headers.get('x-gateway-cache'), 'HIT');
    assert.equal(fetcher.calls.length, 1);
    assert.match(await second.text(), /shop/);
  } finally {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
    fetcher.restore();
  }
});

test('tracker tag escapes the hostname attribute', () => {
  const tag = buildTrackerTag('x"><script>alert(1)</script>');
  assert.ok(tag.startsWith(`<script src="${TRACKER_SCRIPT_PATH}"`));
  assert.ok(tag.includes('data-sa-tracker="1"'));
  assert.ok(!tag.includes('<script>alert'));
  assert.ok(tag.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
});

test('escapeHtml / escapeJsonForScript neutralise XSS payloads', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')">`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt;');
  const escaped = escapeJsonForScript(JSON.stringify({ title: '</script><script>alert(1)</script>' }));
  assert.ok(!escaped.includes('</script>'));
  assert.ok(escaped.includes('\\u003c/script\\u003e'));
});

test('custom /api/capi/ping rejects a foreign Origin', async () => {
  const { env } = makeEnv({ capi: CAPI_CONFIG });
  const response = await handleRequest(
    new Request(`https://${CUSTOM_HOST}${TRACKER_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: '{"event_name":"PageView"}',
    }),
    env,
    makeCtx(),
  );
  assert.equal(response.status, 403);
});

test('custom /api/capi/ping answers 204 and fans out to all six CAPI channels', async () => {
  const { env } = makeEnv({ capi: CAPI_CONFIG });
  const fetcher = stubFetch(async () => new Response('{}', { status: 200 }));
  const context = makeCtx();
  const body = JSON.stringify({
    event_name: 'Purchase',
    event_id: 'evt-1',
    url: `https://${CUSTOM_HOST}/checkout`,
    referrer: 'https://facebook.com/',
    value: 1200,
    currency: 'bdt',
    fbclid: 'fb-click',
    ttclid: 'tt-click',
    twclid: 'tw-click',
    li_fat_id: 'li-click',
    epik: 'pi-click',
  });
  try {
    const response = await handleRequest(
      new Request(`https://${CUSTOM_HOST}${TRACKER_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: `https://${CUSTOM_HOST}` },
        body,
      }),
      env,
      context,
    );
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('x-gateway-capi'), '6');
    assert.equal(context.pending.length, 1);

    const results = await context.pending[0];
    assert.deepEqual(results.map((item) => item.channel).sort(), ['ga4', 'linkedin', 'meta', 'pinterest', 'tiktok', 'x']);
    assert.equal(fetcher.calls.length, 6);

    const hosts = fetcher.calls.map((request) => new URL(request.url).hostname).sort();
    assert.deepEqual(hosts, [
      'ads-api.x.com',
      'api.linkedin.com',
      'api.pinterest.com',
      'business-api.tiktok.com',
      'graph.facebook.com',
      'www.google-analytics.com',
    ]);
    // Secrets never come back in the response payload.
    assert.ok(!JSON.stringify(results).includes('meta-token'));
    assert.ok(!JSON.stringify(results).includes('ga-secret'));
  } finally {
    fetcher.restore();
  }
});

test('custom /api/capi/ping requires JSON', async () => {
  const { env } = makeEnv({ capi: CAPI_CONFIG });
  const response = await handleRequest(
    new Request(`https://${CUSTOM_HOST}${TRACKER_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain', origin: `https://${CUSTOM_HOST}` },
      body: 'event=PageView',
    }),
    env,
    makeCtx(),
  );
  assert.equal(response.status, 415);
});

test('mode "nocode" forwards to the client No-Code Worker (no SEO/auth, no injection)', async () => {
  const { env, calls } = makeEnv({
    kvRecords: {
      'nocode.example.com': {
        hostname: 'nocode.example.com',
        brand_unique_code: '12-000012',
        status: 'on',
        mode: 'nocode',
        client_worker_url: 'https://nc-12-000012.socialagent.site',
      },
    },
  });
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('<html><body>nocode store</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(
      new Request('https://nocode.example.com/product/9?utm_source=fb', { headers: { cookie: 'nc_session=abc' } }),
      env,
      makeCtx(),
    );
    assert.equal(response.status, 200);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.seo.length, 0);
    assert.equal(rewriter.state.transforms, 0);
    assert.equal(fetcher.calls.length, 1);
    const upstream = new URL(fetcher.calls[0].url);
    assert.equal(upstream.origin, 'https://nc-12-000012.socialagent.site');
    assert.equal(upstream.pathname, '/product/9');
    assert.equal(upstream.search, '?utm_source=fb');
    assert.equal(fetcher.calls[0].headers.get('x-brand-code'), '12-000012');
    assert.equal(fetcher.calls[0].headers.get('x-forwarded-host'), 'nocode.example.com');
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('mode "nocode" without a client worker URL answers 502', async () => {
  const { env } = makeEnv({
    kvRecords: {
      'nocode-missing.example.com': {
        hostname: 'nocode-missing.example.com',
        brand_unique_code: '12-000012',
        status: 'on',
        mode: 'nocode',
      },
    },
  });
  const fetcher = stubFetch(async () => new Response('should not be fetched', { status: 200 }));
  try {
    const response = await handleRequest(new Request('https://nocode-missing.example.com/'), env, makeCtx());
    assert.equal(response.status, 502);
    assert.match(await response.text(), /No-Code Site Not Configured/);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('mode "external_site" keeps the Edge Cache + CAPI reverse proxy', async () => {
  const { env } = makeEnv({
    kvRecords: {
      'wp.example.com': {
        hostname: 'wp.example.com',
        brand_unique_code: '12-000012',
        status: 'on',
        mode: 'external_site',
        origin_url: ORIGIN,
      },
    },
  });
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('<html><body>wordpress</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(new Request('https://wp.example.com/'), env, makeCtx());
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-gateway-cache'), 'MISS');
    assert.equal(rewriter.state.transforms, 1);
    assert.equal(new URL(fetcher.calls[0].url).origin, ORIGIN);
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('custom /api/capi/tracker.js serves the external tracker script', async () => {
  const { env } = makeEnv();
  const response = await handleRequest(new Request(`https://${CUSTOM_HOST}${TRACKER_SCRIPT_PATH}`), env, makeCtx());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /javascript/);
  assert.match(await response.text(), /api\/capi\/ping/);
});

test('Host rsgedu.online and www.rsgedu.online resolve cleanly to No-Code site without duplicate KV keys', async () => {
  resetHostCache();
  const { env } = makeEnv({
    kvRecords: {
      'rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        subdomain: 'neon.socialagent.site',
        client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
      },
    },
  });
  const fetcher = stubFetch(async () => new Response('<html><body>RSG Edu</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const apexRes = await handleRequest(new Request('https://rsgedu.online/courses'), env, makeCtx());
    assert.equal(apexRes.status, 200);
    assert.match(await apexRes.text(), /RSG Edu/);

    const wwwRes = await handleRequest(new Request('https://www.rsgedu.online/courses'), env, makeCtx());
    assert.equal(wwwRes.status, 200);
    assert.match(await wwwRes.text(), /RSG Edu/);
    assert.equal(fetcher.calls.length, 2);
    assert.equal(new URL(fetcher.calls[0].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev');
    assert.equal(new URL(fetcher.calls[1].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev');
  } finally {
    fetcher.restore();
  }
});

test('external origin timeout, 500, and 522 return clean white-labeled HTML with no vendor strings or 522', async () => {
  const { env } = makeEnv({
    kvRecords: {
      'ext.rsgedu.online': {
        hostname: 'ext.rsgedu.online',
        brand_unique_code: '2-000003',
        status: 'on',
        mode: 'external_site',
        origin_url: 'https://wp-origin.example.org',
      },
    },
  });
  for (const scenario of ['522', '500', 'throw']) {
    resetHostCache();
    const fetcher = stubFetch(async () => {
      if (scenario === 'throw') throw new Error('network timeout');
      return new Response('<html>Error 522 Cloudflare</html>', { status: Number(scenario), headers: { 'content-type': 'text/html' } });
    });
    try {
      const res = await handleRequest(new Request('https://ext.rsgedu.online/'), env, makeCtx());
      assert.equal(res.status, 502);
      const body = await res.text();
      assert.match(body, /Website Temporarily Unavailable/);
      assert.doesNotMatch(body, /cloudflare|workers\.dev|client_worker_url|CF_WORKERS_DEV_SUBDOMAIN|522/i);
    } finally {
      fetcher.restore();
    }
  }
});

test('SSRF guard blocks localhost, private IPs, credentials, and self/www origin loops', () => {
  assert.equal(pickOriginUrl({ originUrl: 'https://origin.example.org' }, 'rsgedu.online'), 'https://origin.example.org');
  assert.equal(pickOriginUrl({ originUrl: 'http://127.0.0.1:8080' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://10.0.0.5' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://169.254.169.254' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://192.168.1.1' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://localhost' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://user:pass@origin.example.org' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://rsgedu.online' }, 'rsgedu.online'), '');
  assert.equal(pickOriginUrl({ originUrl: 'https://www.rsgedu.online' }, 'rsgedu.online'), '');
});

test('per-isolate TTL cache minimizes KV reads and resetHostCache clears it', async () => {
  resetHostCache();
  let getCount = 0;
  const kv = {
    async get(key) {
      getCount += 1;
      if (key === 'ttl.example.com') {
        return JSON.stringify({
          hostname: 'ttl.example.com',
          brand_unique_code: '12-000077',
          status: 'on',
          mode: 'external_site',
          origin_url: ORIGIN,
        });
      }
      return null;
    },
  };
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };
  const first = await readServiceHost(env, 'ttl.example.com');
  const second = await readServiceHost(env, 'ttl.example.com');
  const third = await readServiceHost(env, 'ttl.example.com');
  assert.equal(first.brandUniqueCode, '12-000077');
  assert.equal(second.brandUniqueCode, '12-000077');
  assert.equal(third.brandUniqueCode, '12-000077');
  assert.equal(getCount, 1);

  resetHostCache();
  await readServiceHost(env, 'ttl.example.com');
  assert.equal(getCount, 2);
});

test('auth, checkout, cart, account, nc-admin, live classroom, and webhook paths force no-store and bypass edge cache', async () => {
  const originalCaches = globalThis.caches;
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(key) { return store.get(key.url) || null; },
      async put(key, response) { store.set(key.url, response.clone()); },
    },
  };
  const { env } = makeEnv();
  const fetcher = stubFetch(async () => new Response('<html>private</html>', {
    headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=300' },
  }));
  const paths = [
    '/api/auth/session',
    '/login',
    '/checkout',
    '/cart',
    '/account/courses',
    '/nc-admin/dashboard',
    '/live/room-1',
    '/api/nc/v1/live/state',
    '/api/webhook/payments',
  ];
  try {
    for (const path of paths) {
      assert.equal(isNoStorePath(path), true, `Expected no-store path: ${path}`);
      const ctx = makeCtx();
      const res = await handleRequest(new Request(`https://${CUSTOM_HOST}${path}`), env, ctx);
      await Promise.all(ctx.pending);
      assert.equal(res.headers.get('cache-control'), 'no-store', `Expected no-store header for ${path}`);
      assert.equal(res.headers.get('x-gateway-cache'), 'BYPASS');
    }
    assert.equal(store.size, 0);
  } finally {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
    fetcher.restore();
  }
});

test('bumping cache_version invalidates cached external origin responses', async () => {
  resetHostCache();
  const originalCaches = globalThis.caches;
  const store = new Map();
  globalThis.caches = {
    default: {
      async match(key) {
        const cached = store.get(key.url);
        return cached ? cached.clone() : null;
      },
      async put(key, response) {
        store.set(key.url, response.clone());
      },
    },
  };
  const { env } = makeEnv({
    kvRecords: {
      'ver.example.com': {
        hostname: 'ver.example.com',
        brand_unique_code: '12-000088',
        status: 'on',
        mode: 'external_site',
        origin_url: ORIGIN,
        cache_version: 1,
      },
    },
  });
  let renderNum = 0;
  const fetcher = stubFetch(async () => {
    renderNum += 1;
    return new Response(`<html><body>v${renderNum}</body></html>`, {
      headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' },
    });
  });
  try {
    const ctx1 = makeCtx();
    const r1 = await handleRequest(new Request('https://ver.example.com/home'), env, ctx1);
    await Promise.all(ctx1.pending);
    assert.equal(r1.headers.get('x-gateway-cache'), 'MISS');
    assert.match(await r1.text(), /v1/);

    const r2 = await handleRequest(new Request('https://ver.example.com/home'), env, makeCtx());
    assert.equal(r2.headers.get('x-gateway-cache'), 'HIT');
    assert.match(await r2.text(), /v1/);
    assert.equal(fetcher.calls.length, 1);

    // Bump cache_version -> MISS & fresh v2
    const current = JSON.parse(await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.get('ver.example.com'));
    await env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.put('ver.example.com', JSON.stringify({ ...current, cache_version: 2 }));
    resetHostCache();

    const ctx3 = makeCtx();
    const r3 = await handleRequest(new Request('https://ver.example.com/home'), env, ctx3);
    await Promise.all(ctx3.pending);
    assert.equal(r3.headers.get('x-gateway-cache'), 'MISS');
    assert.match(await r3.text(), /v2/);
    assert.equal(fetcher.calls.length, 2);
  } finally {
    if (originalCaches === undefined) delete globalThis.caches;
    else globalThis.caches = originalCaches;
    fetcher.restore();
  }
});

test('Host rsgedu.online missing client_worker_url and subdomain falls back to brand/pool/subdomain records', async () => {
  const scenarios = [
    {
      name: 'NC_POOL_STATE_KV nc:pool:site:<code>',
      extraEnv: {
        NC_POOL_STATE_KV: makeKv({
          'nc:pool:site:2-000002': {
            brand_unique_code: '2-000002',
            subdomain: 'rsg.socialagent.site',
            client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
          },
        }),
      },
      extraServiceRecords: {},
    },
    {
      name: 'SOCIAL_AGENT_WEBSITE_SERVICE_KV section:site:brand:<code> -> subdomain lookup',
      extraEnv: {},
      extraServiceRecords: {
        'section:site:brand:2-000002': {
          brand_unique_code: '2-000002',
          subdomain: 'rsg.socialagent.site',
        },
        'rsg.socialagent.site': {
          hostname: 'rsg.socialagent.site',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
          client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
        },
      },
    },
    {
      name: 'BRAND_KV brand:<code> -> subdomain lookup',
      extraEnv: {
        BRAND_KV: makeKv({
          'brand:2-000002': {
            brand_unique_code: '2-000002',
            subdomain: 'rsg.socialagent.site',
          },
        }),
      },
      extraServiceRecords: {
        'host:rsg.socialagent.site': {
          hostname: 'rsg.socialagent.site',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
          client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
        },
      },
    },
  ];

  for (const scenario of scenarios) {
    resetHostCache();
    const { env } = makeEnv({
      kvRecords: {
        'host:rsgedu.online': {
          hostname: 'rsgedu.online',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
        },
        ...scenario.extraServiceRecords,
      },
    });
    Object.assign(env, scenario.extraEnv);
    const fetcher = stubFetch(async () => new Response('<html><body>RSG Live</body></html>', {
      headers: { 'content-type': 'text/html' },
    }));
    try {
      const res = await handleRequest(new Request('https://rsgedu.online/'), env, makeCtx());
      assert.equal(res.status, 200, scenario.name);
      assert.match(await res.text(), /RSG Live/, scenario.name);
      assert.equal(fetcher.calls.length, 1, scenario.name);
      assert.equal(new URL(fetcher.calls[0].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev', scenario.name);
    } finally {
      fetcher.restore();
    }
  }
});

test('unconfigured custom domain No-Code HTML is white-labeled with zero internal env/field names', async () => {
  resetHostCache();
  const { env } = makeEnv({
    kvRecords: {
      'host:rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000999',
        status: 'on',
        mode: 'nocode',
      },
    },
  });
  const fetcher = stubFetch(async () => new Response('unexpected', { status: 200 }));
  try {
    const res = await handleRequest(new Request('https://rsgedu.online/'), env, makeCtx());
    assert.equal(res.status, 502);
    const body = await res.text();
    assert.match(body, /No-Code Site Not Configured/);
    assert.doesNotMatch(body, /CF_WORKERS_DEV_SUBDOMAIN|client_worker_url|workers\.dev|522/i);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('wrangler.toml persistently declares */* custom-hostname route to prevent 522 after deploy', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const tomlPath = path.resolve(import.meta.dirname, '../wrangler.toml');
  const content = fs.readFileSync(tomlPath, 'utf8');
  assert.match(content, /pattern\s*=\s*"\*\/\*",\s*zone_name\s*=\s*"socialagent\.site"/);
});

test('reserved platform subdomains pass through cleanly instead of returning 503 Service Suspended', async () => {
  resetHostCache();
  const { env } = makeEnv();
  const reservedHosts = [
    'api.socialagent.site',
    'checkout.socialagent.site',
    'billing.socialagent.site',
    'nc-middle.socialagent.site',
    'brand-assets.socialagent.site',
    'site-assets.socialagent.site',
  ];
  const fetcher = stubFetch(async (req) => new Response(`ok:${new URL(req.url).hostname}`, {
    status: 200,
    headers: { 'content-type': 'text/plain' },
  }));
  try {
    for (const host of reservedHosts) {
      const res = await handleRequest(new Request(`https://${host}/health`), env, makeCtx());
      assert.equal(res.status, 200, host);
      assert.equal(await res.text(), `ok:${host}`, host);
    }
    // Loop guard prevents infinite passthrough recursion
    const loopedRes = await handleRequest(new Request('https://api.socialagent.site/health', {
      headers: { 'x-social-agent-gw-passthrough': '1' },
    }), env, makeCtx());
    assert.equal(loopedRes.status, 502);
  } finally {
    fetcher.restore();
  }
});

test('gateway prevents self-looping onto cname.socialagent.site and forwards x-forwarded-proto for No-Code sites', async () => {
  resetHostCache();
  const { env } = makeEnv({
    kvRecords: {
      'host:loop.example.com': {
        hostname: 'loop.example.com',
        brand_unique_code: '2-000111',
        status: 'on',
        mode: 'nocode',
        client_worker_url: 'https://cname.socialagent.site',
      },
      'host:good.example.com': {
        hostname: 'good.example.com',
        brand_unique_code: '2-000222',
        status: 'on',
        mode: 'nocode',
        client_worker_url: 'https://nc-2-000222.socialagent-pool.workers.dev',
      },
    },
  });
  const fetcher = stubFetch(async () => new Response('<html>ok</html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const loopRes = await handleRequest(new Request('https://loop.example.com/'), env, makeCtx());
    assert.equal(loopRes.status, 502);
    assert.equal(fetcher.calls.length, 0);

    const goodRes = await handleRequest(new Request('https://good.example.com/'), env, makeCtx());
    assert.equal(goodRes.status, 200);
    assert.equal(fetcher.calls.length, 1);
    const reqSent = fetcher.calls[0];
    assert.equal(reqSent.headers.get('x-forwarded-host'), 'good.example.com');
    assert.equal(reqSent.headers.get('x-forwarded-proto'), 'https');
    assert.equal(reqSent.headers.get('x-social-agent-gateway'), '1');
  } finally {
    fetcher.restore();
  }
});

test('rsgedu.online missing client_worker_url resolves via subdomain key (full or short label) without NC_POOL_STATE_KV and forwards rsgedu.online headers', async () => {
  const cases = [
    { name: 'full subdomain label', subField: 'rsg.socialagent.site' },
    { name: 'short subdomain label', subField: 'rsg' },
  ];
  for (const tc of cases) {
    resetHostCache();
    const { env } = makeEnv({
      kvRecords: {
        'rsg.socialagent.site': {
          hostname: 'rsg.socialagent.site',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
          client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
          secret_token: 'never-leak-this',
        },
        'rsgedu.online': {
          hostname: 'rsgedu.online',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
          subdomain: tc.subField,
        },
        'host:rsgedu.online': {
          hostname: 'rsgedu.online',
          brand_unique_code: '2-000002',
          status: 'on',
          mode: 'nocode',
          subdomain: tc.subField,
        },
      },
    });
    // Explicitly match production gatewayworker: NC_POOL_STATE_KV is NOT bound.
    delete env.NC_POOL_STATE_KV;

    const fetcher = stubFetch(async () => new Response('<html><title>RSG SHOP</title><body>RSG SHOP</body></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }));
    try {
      const res = await handleRequest(new Request('https://rsgedu.online/courses'), env, makeCtx());
      assert.equal(res.status, 200, tc.name);
      assert.match(await res.text(), /RSG SHOP/, tc.name);
      assert.equal(fetcher.calls.length, 1, tc.name);
      const sent = fetcher.calls[0];
      assert.equal(new URL(sent.url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev', tc.name);
      assert.equal(new URL(sent.url).pathname, '/courses', tc.name);
      assert.equal(sent.headers.get('x-forwarded-host'), 'rsgedu.online', tc.name);
      assert.equal(sent.headers.get('x-forwarded-proto'), 'https', tc.name);
      assert.equal(sent.headers.get('x-social-agent-gateway'), '1', tc.name);
      assert.equal(sent.headers.get('x-brand-code'), '2-000002', tc.name);
    } finally {
      fetcher.restore();
    }

    const diag = await diagnoseServiceHost(env, 'rsgedu.online');
    assert.equal(diag.hostname, 'rsgedu.online', tc.name);
    assert.equal(diag.has_client_worker_url, true, tc.name);
    assert.equal(diag.matched_brand_code, '2-000002', tc.name);
    assert.equal(diag.resolved_via, 'subdomain:rsg.socialagent.site', tc.name);
    assert.equal(diag.client_worker_url_host, 'nc-2-000002.socialagent-pool.workers.dev', tc.name);
    assert.ok(diag.found_keys.includes('SERVICE_KV:rsgedu.online'), tc.name);
    assert.ok(diag.found_keys.includes('SERVICE_KV:host:rsgedu.online'), tc.name);
    assert.ok(diag.found_keys.includes('SERVICE_KV:rsg.socialagent.site'), tc.name);
    assert.equal(diag.has_pool_kv_binding, false, tc.name);
    assert.doesNotMatch(JSON.stringify(diag), /never-leak-this|secret_token/);
  }
});

test('stale custom-domain record with empty client_worker_url still falls back to discovered subdomain and diagnoseServiceHost exposes safe field contract', async () => {
  resetHostCache();
  const { env } = makeEnv({
    kvRecords: {
      'rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        client_worker_url: '',
      },
      'host:rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        subdomain: 'rsg',
        client_worker_url: '',
        internal_note: 'should-never-appear',
      },
      'rsg.socialagent.site': {
        hostname: 'rsg.socialagent.site',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
      },
    },
  });
  delete env.NC_POOL_STATE_KV;

  const fetcher = stubFetch(async () => new Response('<html><body>RSG SHOP OK</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const res = await handleRequest(new Request('https://rsgedu.online/'), env, makeCtx());
    assert.equal(res.status, 200);
    assert.match(await res.text(), /RSG SHOP OK/);
    assert.equal(fetcher.calls.length, 1);
    assert.equal(new URL(fetcher.calls[0].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev');
    assert.equal(fetcher.calls[0].headers.get('x-forwarded-host'), 'rsgedu.online');
  } finally {
    fetcher.restore();
  }

  const diag = await diagnoseServiceHost(env, 'rsgedu.online');
  assert.equal(diag.host, 'rsgedu.online');
  assert.equal(diag.matched_brand_code, '2-000002');
  assert.equal(diag.matched_subdomain, 'rsg.socialagent.site');
  assert.equal(diag.has_client_worker_url, true);
  assert.equal(diag.resolved_via, 'subdomain:rsg.socialagent.site');
  assert.ok(Array.isArray(diag.found_keys) && diag.found_keys.includes('SERVICE_KV:rsg.socialagent.site'));
  assert.ok(Array.isArray(diag.record_field_names) && diag.record_field_names.includes('worker_url'));
  assert.doesNotMatch(JSON.stringify(diag), /should-never-appear/);
});

test('rsgedu.online exact live 10-key state (no client_worker_url) serves RSG SHOP via POOL_KV or subdomain fallback with zero loops', async () => {
  const baseServiceRecords = {
    'rsgedu.online': { hostname: 'rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'www.rsgedu.online': { hostname: 'www.rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'host:rsgedu.online': { hostname: 'rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'host:www.rsgedu.online': { hostname: 'www.rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'section:site:hostname:rsgedu.online': { hostname: 'rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'section:site:hostname:www.rsgedu.online': { hostname: 'www.rsgedu.online', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
    'rsg.socialagent.site': { hostname: 'rsg.socialagent.site', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site' },
    'section:site:subdomain:rsg.socialagent.site': { hostname: 'rsg.socialagent.site', brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site' },
    'section:site:brand:2-000002': { brand_unique_code: '2-000002', status: 'on', mode: 'nocode', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
  };
  const baseBrandRecords = {
    'brand:2-000002': { brand_unique_code: '2-000002', site_name: 'RSG SHOP', subdomain: 'rsg.socialagent.site', custom_domain: 'rsgedu.online' },
  };

  // Sub-case A: NC_POOL_STATE_KV bound and carries client_worker_url.
  resetHostCache();
  const poolEnv = makeEnv({ kvRecords: baseServiceRecords }).env;
  poolEnv.BRAND_KV = makeKv(baseBrandRecords);
  poolEnv.NC_POOL_STATE_KV = makeKv({
    'nc:pool:site:2-000002': {
      brand_unique_code: '2-000002',
      subdomain: 'rsg.socialagent.site',
      worker_name: 'nc-2-000002',
      client_worker_url: 'https://nc-2-000002.socialagent-pool.workers.dev',
      custom_domains: ['rsgedu.online'],
      status: 'on',
    },
  });
  let fetcher = stubFetch(async () => new Response('<html><body>RSG SHOP POOL</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const res = await handleRequest(new Request('https://rsgedu.online/'), poolEnv, makeCtx());
    assert.equal(res.status, 200);
    assert.match(await res.text(), /RSG SHOP POOL/);
    assert.equal(new URL(fetcher.calls[0].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev');
    assert.equal(fetcher.calls[0].headers.get('x-forwarded-host'), 'rsgedu.online');
  } finally {
    fetcher.restore();
  }
  const poolDiag = await diagnoseServiceHost(poolEnv, 'rsgedu.online');
  assert.equal(poolDiag.has_pool_kv_binding, true);
  assert.equal(poolDiag.has_client_worker_url, true);
  assert.equal(poolDiag.target_ready, true);
  assert.equal(poolDiag.resolved_via, 'brand:POOL_KV:nc:pool:site:2-000002');
  assert.ok(poolDiag.found_keys.includes('POOL_KV:nc:pool:site:2-000002'));
  assert.ok(poolDiag.record_field_names.includes('client_worker_url'));
  assert.ok(poolDiag.record_field_names.includes('brand_unique_code'));

  // Sub-case B: NO client_worker_url in ANY KV store (exact live screenshot state).
  resetHostCache();
  const emptyUrlEnv = makeEnv({ kvRecords: baseServiceRecords }).env;
  emptyUrlEnv.BRAND_KV = makeKv(baseBrandRecords);
  emptyUrlEnv.NC_POOL_STATE_KV = makeKv({
    'nc:pool:site:2-000002': {
      brand_unique_code: '2-000002',
      subdomain: 'rsg.socialagent.site',
      worker_name: 'nc-2-000002',
      status: 'on',
    },
  });
  fetcher = stubFetch(async () => new Response('<html><body>RSG SHOP SUBDOMAIN</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const res = await handleRequest(new Request('https://rsgedu.online/courses?ref=1'), emptyUrlEnv, makeCtx());
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.match(body, /RSG SHOP SUBDOMAIN/);
    assert.doesNotMatch(body, /No-Code Site Not Configured/);
    assert.equal(fetcher.calls.length, 1);
    const sent = fetcher.calls[0];
    assert.equal(new URL(sent.url).origin, 'https://rsg.socialagent.site');
    assert.equal(new URL(sent.url).pathname, '/courses');
    assert.equal(new URL(sent.url).search, '?ref=1');
    assert.equal(sent.headers.get('x-forwarded-host'), 'rsgedu.online');
    assert.equal(sent.headers.get('x-social-agent-gateway'), '1');
    assert.equal(sent.headers.get('x-sa-gw-hop'), '1');
    assert.equal(sent.headers.get('x-brand-code'), '2-000002');

    // Sub-case C: Loop guard immediately blocks recursive hop back into gatewayworker.
    const looped = await handleRequest(new Request('https://rsg.socialagent.site/courses', {
      headers: { 'x-sa-gw-hop': '1' },
    }), emptyUrlEnv, makeCtx());
    assert.equal(looped.status, 502);
    assert.equal(fetcher.calls.length, 1);
  } finally {
    fetcher.restore();
  }
  const fallbackDiag = await diagnoseServiceHost(emptyUrlEnv, 'rsgedu.online');
  assert.equal(fallbackDiag.has_client_worker_url, false);
  assert.equal(fallbackDiag.has_fallback_subdomain, true);
  assert.equal(fallbackDiag.target_ready, true);
  assert.equal(fallbackDiag.resolved_via, 'subdomain_route_fallback:rsg.socialagent.site');
  assert.equal(fallbackDiag.has_pool_kv_binding, true);
  assert.ok(fallbackDiag.found_keys.includes('BRAND_KV:brand:2-000002'));
  assert.ok(fallbackDiag.found_keys.includes('POOL_KV:nc:pool:site:2-000002'));
  assert.ok(fallbackDiag.record_field_names.includes('subdomain'));
  assert.ok(fallbackDiag.record_field_names.includes('worker_name'));

  // Ensure both gatewayworker and accessmaintainworker bind the existing NC_POOL_STATE_KV ID.
  const gwToml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const accessToml = readFileSync(new URL('../../accessmaintainworker/wrangler.toml', import.meta.url), 'utf8');
  const middleToml = readFileSync(new URL('../../middle-worker/wrangler.toml', import.meta.url), 'utf8');
  const poolIdMatch = middleToml.match(/binding\s*=\s*"NC_POOL_STATE_KV"[\s\S]*?id\s*=\s*"([^"]+)"/);
  assert.ok(poolIdMatch && poolIdMatch[1]);
  assert.match(gwToml, new RegExp(`binding\\s*=\\s*"NC_POOL_STATE_KV"[\\s\\S]*?id\\s*=\\s*"${poolIdMatch[1]}"`));
  assert.match(accessToml, new RegExp(`binding\\s*=\\s*"NC_POOL_STATE_KV"[\\s\\S]*?id\\s*=\\s*"${poolIdMatch[1]}"`));
});

test('diagnoseServiceHost reports client_worker_url_skip_reason, derives *.workers.dev when configured, and supports safe probe=1', async () => {
  // Case 1: client_worker_url points to the same subdomain -> reported as same_as_subdomain,
  // and CF_WORKERS_DEV_SUBDOMAIN derives the real *.workers.dev URL to avoid same-zone 1042 fetch.
  resetHostCache();
  const { env } = makeEnv({
    kvRecords: {
      'rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        subdomain: 'rsg.socialagent.site',
        worker_name: 'nc-2-000002',
        client_worker_url: 'https://rsg.socialagent.site',
      },
    },
  });
  env.CF_WORKERS_DEV_SUBDOMAIN = 'socialagent-pool';
  let fetcher = stubFetch(async () => new Response('<html><body>RSG SHOP DERIVED</body></html>', {
    status: 200,
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const res = await handleRequest(new Request('https://rsgedu.online/'), env, makeCtx());
    assert.equal(res.status, 200);
    assert.equal(new URL(fetcher.calls[0].url).origin, 'https://nc-2-000002.socialagent-pool.workers.dev');

    const diag = await diagnoseServiceHost(env, 'rsgedu.online', { probe: true });
    assert.equal(diag.has_client_worker_url, true);
    assert.equal(diag.client_worker_url_skip_reason, 'same_as_subdomain');
    assert.equal(diag.resolved_via, 'workers_dev_derived:nc-2-000002');
    assert.equal(diag.client_worker_url_host, 'nc-2-000002.socialagent-pool.workers.dev');
    assert.equal(diag.upstream_target_kind, 'workers_dev_derived');
    assert.equal(diag.upstream_status, 200);
    assert.equal(diag.upstream_error_code, 'ok');
  } finally {
    fetcher.restore();
  }

  // Case 2: No CF_WORKERS_DEV_SUBDOMAIN and subdomain fallback hits loop guard 502 on probe.
  resetHostCache();
  const { env: env2 } = makeEnv({
    kvRecords: {
      'rsgedu.online': {
        hostname: 'rsgedu.online',
        brand_unique_code: '2-000002',
        status: 'on',
        mode: 'nocode',
        subdomain: 'rsg.socialagent.site',
        client_worker_url: 'https://rsgedu.online',
      },
    },
  });
  fetcher = stubFetch(async () => new Response('', { status: 502 }));
  try {
    const diag2 = await diagnoseServiceHost(env2, 'rsgedu.online', { probe: true });
    assert.equal(diag2.has_client_worker_url, false);
    assert.equal(diag2.client_worker_url_skip_reason, 'same_as_host');
    assert.equal(diag2.resolved_via, 'subdomain_route_fallback:rsg.socialagent.site');
    assert.equal(diag2.upstream_target_kind, 'subdomain_fallback');
    assert.equal(diag2.upstream_status, 502);
    assert.equal(diag2.upstream_error_code, 'loop_guard');
  } finally {
    fetcher.restore();
  }
});

