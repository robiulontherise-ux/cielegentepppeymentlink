import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHeadMarkup, buildJsonLd, humanizePath, isPreviewHost, planSeo } from '../src/seo.js';
import { escapeHtml, escapeJsonForScript, normalizeUrl } from '../src/html.js';
import { handleRequest, isAllowedHost, pagesOriginFor, robotsResponse } from '../src/index.js';

const ENV = {
  MOTHER_HOST: 'socialagent.site',
  MOTHER_WWW_HOST: 'www.socialagent.site',
  MOTHER_SITE_ORIGIN: 'https://mainbdsed.pages.dev',
  SITE_NAME: 'Social Agent',
  SEO_OG_IMAGE: 'https://socialagent.site/og-image.png',
};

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
  const state = { selectors: [], transforms: 0, markup: [] };
  globalThis.HTMLRewriter = class FakeHtmlRewriter {
    on(selector, handler) {
      state.selectors.push(selector);
      if (selector === 'head' && handler && typeof handler === 'object') {
        handler.element({ onEndTag: (callback) => callback({ before: (markup) => state.markup.push(markup) }) });
      }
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

test('mother home page gets indexable Social Agent metadata', () => {
  const plan = planSeo({ url: new URL('https://socialagent.site/'), env: ENV });
  assert.equal(plan.preview, false);
  assert.equal(plan.canonicalUrl, 'https://socialagent.site/');
  assert.match(plan.robots, /^index, follow/);
  assert.match(plan.title, /Social Agent/);
  assert.equal(plan.ogImage, 'https://socialagent.site/og-image.png');

  const markup = buildHeadMarkup(plan);
  assert.ok(markup.includes('<title>Social Agent — E-Commerce &amp; Digital Business Growth Platform</title>'));
  assert.ok(markup.includes('<link rel="canonical" href="https://socialagent.site/">'));
  assert.ok(markup.includes('property="og:title"'));
  assert.ok(markup.includes('property="og:url" content="https://socialagent.site/"'));
  assert.ok(markup.includes('name="twitter:card" content="summary_large_image"'));
  assert.ok(markup.includes('type="application/ld+json"'));
});

test('www host still canonicalises to the apex domain', () => {
  const plan = planSeo({ url: new URL('https://www.socialagent.site/pricing'), env: ENV });
  assert.equal(plan.canonicalUrl, 'https://socialagent.site/pricing');
  assert.match(plan.title, /Pricing/);
});

test('.pages.dev previews are noindex, nofollow with no canonical', () => {
  assert.equal(isPreviewHost('mainbdsed.pages.dev'), true);
  const plan = planSeo({ url: new URL('https://mainbdsed.pages.dev/'), env: ENV });
  assert.equal(plan.preview, true);
  assert.equal(plan.robots, 'noindex, nofollow, noarchive, nosnippet');
  assert.equal(plan.canonicalUrl, '');
  const markup = buildHeadMarkup(plan);
  assert.ok(markup.includes('name="robots" content="noindex, nofollow, noarchive, nosnippet"'));
  assert.ok(!markup.includes('rel="canonical"'));
});

test('login / dashboard pages are noindex but still describe themselves', () => {
  const plan = planSeo({ url: new URL('https://socialagent.site/login'), env: ENV });
  assert.equal(plan.robots, 'noindex, follow');
  assert.equal(plan.canonicalUrl, 'https://socialagent.site/login');
});

test('error responses are noindex with no canonical', () => {
  const plan = planSeo({ url: new URL('https://socialagent.site/missing'), env: ENV, status: 404 });
  assert.equal(plan.robots, 'noindex, follow');
  assert.equal(plan.canonicalUrl, '');
});

test('unknown paths get a humanised title', () => {
  assert.equal(humanizePath('/my-cool_page.html'), 'My Cool Page');
  const plan = planSeo({ url: new URL('https://socialagent.site/my-cool-page'), env: ENV });
  assert.equal(plan.title, 'My Cool Page — Social Agent');
  assert.equal(plan.canonicalUrl, 'https://socialagent.site/my-cool-page');
});

test('javascript: og:image is rejected and falls back to the site default', () => {
  assert.equal(normalizeUrl('javascript:alert(1)'), '');
  const plan = planSeo({ url: new URL('https://socialagent.site/'), env: { ...ENV, SEO_OG_IMAGE: 'javascript:alert(1)' } });
  assert.equal(plan.ogImage, 'https://socialagent.site/og-image.png');
});

test('XSS in the request path never reaches markup unescaped', () => {
  const hostile = new URL('https://socialagent.site/"><script>alert(1)</script>');
  const plan = planSeo({ url: hostile, env: ENV });
  const markup = buildHeadMarkup(plan);
  assert.ok(!markup.includes('<script>alert(1)'));
  assert.ok(/&lt;script&gt;/i.test(markup));
  assert.ok(!markup.includes('<script>'));
});

test('JSON-LD never contains a raw "<" (script breakout safe)', () => {
  const plan = planSeo({
    url: new URL('https://socialagent.site/'),
    env: { ...ENV, SITE_NAME: '</script><script>alert(1)</script>' },
  });
  const jsonLd = JSON.stringify(buildJsonLd(plan));
  assert.ok(jsonLd.includes('</script>'));
  const escaped = escapeJsonForScript(jsonLd);
  assert.ok(!escaped.includes('<'));
  const markup = buildHeadMarkup(plan);
  assert.ok(!markup.includes('</script><script>alert(1)'));
  assert.ok(markup.includes('\\u003c/script\\u003e'));
});

test('escapeHtml covers every dangerous character', () => {
  assert.equal(escapeHtml(`&<>"'`), '&amp;&lt;&gt;&quot;&#39;');
  assert.equal(escapeHtml(undefined), '');
});

test('isAllowedHost only accepts the mother site and pages.dev previews', () => {
  assert.equal(isAllowedHost('socialagent.site', ENV), true);
  assert.equal(isAllowedHost('www.socialagent.site', ENV), true);
  assert.equal(isAllowedHost('mainbdsed.pages.dev', ENV), true);
  assert.equal(isAllowedHost('shop.example.com', ENV), false);
  assert.equal(isAllowedHost('cname.socialagent.site', ENV), false);
  assert.equal(pagesOriginFor(ENV), 'https://mainbdsed.pages.dev');
});

test('robots.txt allows the mother site and blocks previews', async () => {
  const mother = await robotsResponse('socialagent.site', ENV).text();
  assert.match(mother, /User-agent: \*/);
  assert.match(mother, /Allow: \//);
  assert.doesNotMatch(mother, /Sitemap:/);

  const withSitemap = await robotsResponse('socialagent.site', {
    ...ENV,
    SEO_SITEMAP_URL: 'https://socialagent.site/sitemap.xml',
  }).text();
  assert.match(withSitemap, /Sitemap: https:\/\/socialagent\.site\/sitemap\.xml/);

  const preview = await robotsResponse('mainbdsed.pages.dev', ENV).text();
  assert.match(preview, /Disallow: \//);
});

test('custom website hosts are refused with 404 and never fetched', async () => {
  const fetcher = stubFetch(async () => new Response('should not be fetched', { status: 200 }));
  try {
    const response = await handleRequest(new Request('https://shop.example.com/'), ENV);
    assert.equal(response.status, 404);
    assert.equal(fetcher.calls.length, 0);
  } finally {
    fetcher.restore();
  }
});

test('POST is rejected with 405', async () => {
  const response = await handleRequest(new Request('https://socialagent.site/', { method: 'POST', body: '{}' }), ENV);
  assert.equal(response.status, 405);
});

test('mother bot response is fetched from Pages and rewritten with the SEO head', async () => {
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response(
    '<html><head><title>Social Agent</title><meta name="robots" content="noindex"><meta property="og:title" content="old"></head><body>app</body></html>',
    { headers: { 'content-type': 'text/html', 'x-robots-tag': 'noindex, nofollow, noarchive, nosnippet' } },
  ));
  try {
    const response = await handleRequest(
      new Request('https://socialagent.site/pricing', { headers: { 'user-agent': 'Googlebot/2.1' } }),
      ENV,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'index, follow');
    assert.equal(response.headers.get('x-seo-worker'), '1');
    assert.equal(fetcher.calls.length, 1);
    const upstream = new URL(fetcher.calls[0].url);
    assert.equal(upstream.origin, 'https://mainbdsed.pages.dev');
    assert.equal(upstream.pathname, '/pricing');

    assert.equal(rewriter.state.transforms, 1);
    for (const selector of [
      'title',
      'meta[name="description"]',
      'meta[name="robots"]',
      'meta[property^="og:"]',
      'meta[name^="twitter:"]',
      'link[rel="canonical"]',
      'head',
    ]) {
      assert.ok(rewriter.state.selectors.includes(selector), `missing rewriter selector ${selector}`);
    }
    const markup = rewriter.state.markup.join('\n');
    assert.ok(markup.includes('<link rel="canonical" href="https://socialagent.site/pricing">'));
    assert.ok(markup.includes('name="robots" content="index, follow, max-image-preview:large'));
    assert.ok(markup.includes('data-social-agent="1"'));
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('preview host responses keep noindex and never get a canonical', async () => {
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('<html><head></head><body>app</body></html>', {
    headers: { 'content-type': 'text/html' },
  }));
  try {
    const response = await handleRequest(new Request('https://mainbdsed.pages.dev/'), ENV);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow');
    const markup = rewriter.state.markup.join('\n');
    assert.ok(markup.includes('name="robots" content="noindex, nofollow, noarchive, nosnippet"'));
    assert.ok(!markup.includes('rel="canonical"'));
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});

test('non-HTML assets pass through untouched', async () => {
  const rewriter = stubHtmlRewriter();
  const fetcher = stubFetch(async () => new Response('body{color:red}', {
    headers: { 'content-type': 'text/css' },
  }));
  try {
    const response = await handleRequest(new Request('https://socialagent.site/assets/app.css'), ENV);
    assert.equal(await response.text(), 'body{color:red}');
    assert.equal(rewriter.state.transforms, 0);
  } finally {
    rewriter.restore();
    fetcher.restore();
  }
});
