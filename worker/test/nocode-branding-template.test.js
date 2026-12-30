import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientWorkerSource,
  sanitizeDesign,
  DEFAULT_DESIGN,
} from '../middle-worker/src/clientTemplate.js';

const BRAND = '12-000012';

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

async function loadWorker(design) {
  const source = buildClientWorkerSource({ design });
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const mod = await import(moduleUrl);
  return mod.default;
}

function makeEnv(overrides = {}) {
  return {
    BRAND_UNIQUE_CODE: BRAND,
    MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
    AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
    WORKER_API_KEY: 'worker-api-key-with-enough-length',
    ...overrides,
  };
}

async function fetchHomeHtml(design, envOverrides = {}) {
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
    if (href.includes('/api/nc/v1/posts')) return jsonResponse({ ok: true, posts: [] });
    if (href.includes('/api/nc/v1/brand')) return jsonResponse({ ok: true, brand: { brand_unique_code: BRAND } });
    return jsonResponse({ ok: true });
  };
  try {
    const worker = await loadWorker(design);
    const res = await worker.fetch(new Request('https://shop.example/'), makeEnv(envOverrides), { waitUntil() {} });
    assert.equal(res.status, 200);
    return await res.text();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

test('favicon uses site_favicon first, falls back to site_logo, and rejects unsafe URLs', async () => {
  const withFavicon = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Brand A',
    site_logo: 'https://cdn.example/logo.png',
    site_favicon: 'https://cdn.example/fav.png',
  });
  assert.match(withFavicon, /<link rel="icon" href="https:\/\/cdn\.example\/fav\.png" \/>/);
  assert.match(withFavicon, /<link rel="shortcut icon" href="https:\/\/cdn\.example\/fav\.png" \/>/);
  assert.match(withFavicon, /<link rel="apple-touch-icon" href="https:\/\/cdn\.example\/fav\.png" \/>/);

  const fallbackLogo = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Brand B',
    site_logo: '/assets/logo.png',
  });
  assert.match(fallbackLogo, /<link rel="icon" href="\/assets\/logo\.png" \/>/);
  assert.match(fallbackLogo, /<link rel="shortcut icon" href="\/assets\/logo\.png" \/>/);
  assert.match(fallbackLogo, /<link rel="apple-touch-icon" href="\/assets\/logo\.png" \/>/);

  const unsafeFavicon = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Brand C',
    site_favicon: 'javascript:alert(1)',
    site_logo: 'data:text/html,<script>alert(1)</script>',
  });
  assert.doesNotMatch(unsafeFavicon, /rel="icon"/);
  assert.doesNotMatch(unsafeFavicon, /javascript:/i);
  assert.doesNotMatch(unsafeFavicon, /data:text\/html/i);
  assert.doesNotMatch(unsafeFavicon, /brand-dot/, 'fake green dot is never rendered when logoUrl is empty');
  // Safe empty logo keeps site name visible so header still shows the configured brand name.
  assert.match(unsafeFavicon, /<span class="brand-name"[^>]*>Brand C<\/span>/);

  const sanitized = sanitizeDesign({
    site_favicon: 'javascript:alert(1)',
    site_logo: '//evil.example/logo.png',
    site_name_color: 'red;}body{display:none}',
    logo_position: 'diagonal',
    site_name_size: 'gigantic',
  });
  assert.equal(sanitized.faviconUrl, '');
  assert.equal(sanitized.logoUrl, '');
  assert.equal(sanitized.siteNameColor, '');
  assert.equal(sanitized.logoPosition, 'left');
  assert.equal(sanitized.siteNameSize, 'normal');
});

test('header applies logo_position, show_site_name, site_name_bold, site_name_color, and site_name_size', async () => {
  const centerHtml = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Center Brand',
    site_logo: 'https://cdn.example/logo.png',
    logo_position: 'center',
    site_name_bold: false,
    site_name_color: '#38bdf8',
    site_name_size: 'large',
  });
  assert.match(centerHtml, /class="wrap nav nav-center"/);
  assert.match(centerHtml, /font-weight:400;font-size:1\.35rem;color:#38bdf8/);
  assert.match(centerHtml, />Center Brand</);

  const rightLogoOnlyHtml = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Logo Only',
    site_logo: 'https://cdn.example/logo.png',
    logo_position: 'right',
    show_site_name: false,
    site_name_size: 'small',
  });
  assert.match(rightLogoOnlyHtml, /class="wrap nav nav-right"/);
  assert.match(rightLogoOnlyHtml, /<img src="https:\/\/cdn\.example\/logo\.png"/);
  assert.doesNotMatch(rightLogoOnlyHtml, /class="brand-name"/);

  const smallNameHtml = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Small <Brand>',
    show_site_name: false, // No logo -> name must stay visible
    site_name_size: 'small',
    site_name_color: 'invalid-color;position:fixed',
  });
  assert.match(smallNameHtml, /class="wrap nav"/);
  assert.doesNotMatch(smallNameHtml, /class="wrap nav (?:nav-center|nav-right)"/);
  assert.match(smallNameHtml, /style="font-weight:700;font-size:0\.95rem"/);
  assert.match(smallNameHtml, /Small &lt;Brand&gt;/);
  assert.doesNotMatch(smallNameHtml, /invalid-color/);
});

test('undefined branding fields preserve clean legacy defaults', async () => {
  const legacyHtml = await fetchHomeHtml({
    siteName: 'Legacy Shop',
    tagline: 'Old site',
    primaryColor: '#10b981',
  });
  assert.match(legacyHtml, /<div class="wrap nav">/);
  assert.doesNotMatch(legacyHtml, /rel="icon"/);
  assert.doesNotMatch(legacyHtml, /brand-dot/, 'no fake brand-dot on legacy sites without a logo');
  assert.match(legacyHtml, /<span class="brand-name" style="font-weight:700;font-size:1\.1rem">Legacy Shop<\/span>/);
});
