import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyHost, handleRequest, motherHosts, pagesOriginFor } from '../src/index.js';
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
