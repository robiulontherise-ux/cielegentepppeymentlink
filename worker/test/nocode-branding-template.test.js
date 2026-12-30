import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClientWorkerSource,
  sanitizeDesign,
  sanitizeCustomThemeCss,
  resolveSiteTitle,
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

function makeDisplayJwt(payload) {
  const enc = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(payload)}.sig`;
}

async function fetchHtml(design, requestUrl = 'https://shop.example/', options = {}) {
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
    const reqInit = options.cookie ? { headers: { cookie: options.cookie } } : undefined;
    const res = await worker.fetch(new Request(requestUrl, reqInit), makeEnv(options.envOverrides), { waitUntil() {} });
    assert.equal(res.status, 200);
    return await res.text();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

async function fetchHomeHtml(design, envOverrides = {}) {
  return fetchHtml(design, 'https://shop.example/', { envOverrides });
}

test('favicon uses site_favicon first, falls back to site_logo with absolute https:// URLs, and rejects unsafe URLs', async () => {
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
  assert.match(fallbackLogo, /<link rel="icon" href="https:\/\/shop\.example\/assets\/logo\.png" \/>/);
  assert.match(fallbackLogo, /<link rel="shortcut icon" href="https:\/\/shop\.example\/assets\/logo\.png" \/>/);
  assert.match(fallbackLogo, /<link rel="apple-touch-icon" href="https:\/\/shop\.example\/assets\/logo\.png" \/>/);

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
  assert.match(unsafeFavicon, /<span class="brand-name"[^>]*>Brand C<\/span>/);

  const sanitized = sanitizeDesign({
    site_favicon: 'javascript:alert(1)',
    site_logo: '//evil.example/logo.png',
    site_name_color: 'red;}body{display:none}',
    logo_position: 'diagonal',
    site_name_size: 'gigantic',
    account_icon_position: 'bottom',
  });
  assert.equal(sanitized.faviconUrl, '');
  assert.equal(sanitized.logoUrl, '');
  assert.equal(sanitized.siteNameColor, '');
  assert.equal(sanitized.logoPosition, 'left');
  assert.equal(sanitized.siteNameSize, 'normal');
  assert.equal(sanitized.accountIconPosition, 'right');
});

test('showLogo: false hides logo <img> in header while keeping absolute favicon and og:image fallback', async () => {
  const html = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Stealth Header Brand',
    site_logo: 'https://cdn.example/brand-mark.png',
    showLogo: false,
  });
  const header = html.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.doesNotMatch(header, /<img\b/i, 'header must hide logo img when showLogo is false');
  assert.match(html, /<link rel="icon" href="https:\/\/cdn\.example\/brand-mark\.png" \/>/);
  assert.match(html, /<link rel="shortcut icon" href="https:\/\/cdn\.example\/brand-mark\.png" \/>/);
  assert.match(html, /<link rel="apple-touch-icon" href="https:\/\/cdn\.example\/brand-mark\.png" \/>/);
  assert.match(html, /property="og:image" content="https:\/\/cdn\.example\/brand-mark\.png"/);
});

test('tab <title> strictly follows siteName > custom domain > subdomain prefix with zero My Store/Social Agent leaks', async () => {
  assert.equal(resolveSiteTitle({ siteName: 'Explicit Brand' }, 'custom.org'), 'Explicit Brand');
  assert.equal(resolveSiteTitle({ siteName: '' }, 'custom.org'), 'custom.org');
  assert.equal(resolveSiteTitle({ siteName: '   ' }, 'rsg.socialagent.site'), 'rsg');

  const explicitHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: 'My Brand' }, 'https://rsg.socialagent.site/');
  assert.match(explicitHtml, /<title>My Brand<\/title>/);
  assert.doesNotMatch(explicitHtml, /My Store|Social Agent/i);

  const customDomainHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: '' }, 'https://example.com/');
  assert.match(customDomainHtml, /<title>example\.com<\/title>/);
  assert.doesNotMatch(customDomainHtml, /My Store|Social Agent/i);

  const subdomainHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: '' }, 'https://rsg.socialagent.site/');
  assert.match(subdomainHtml, /<title>rsg<\/title>/);
  assert.doesNotMatch(subdomainHtml, /My Store|Social Agent/i);

  const subpageHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: '', categories: [{ id: 'books', name: 'Books' }] }, 'https://rsg.socialagent.site/category/books');
  assert.match(subpageHtml, /<title>Books — rsg<\/title>/);
});

test('full-site colors, linear/radial gradients, and customThemeCss sanitize XSS breakouts cleanly', async () => {
  const dirtyCss = [
    '--primary: #22c55e;',
    '</style><script>alert(1)</script>',
    '@import url("https://evil.example/x.css");',
    'body { background-image: url("javascript:alert(1)"); behavior: url(x); -moz-binding: url(y); }',
    '.evil { width: expression(alert(1)); background: url("http://insecure.example/a.png"); }',
    '.bad-data { background: url("data:text/html,<script>alert(1)</script>"); }',
    '.ok { background: url("https://cdn.example/bg.png"); }',
  ].join('\n');

  const cleaned = sanitizeCustomThemeCss(dirtyCss);
  assert.match(cleaned, /--primary:\s*#22c55e/);
  assert.match(cleaned, /https:\/\/cdn\.example\/bg\.png/);
  assert.doesNotMatch(cleaned, /<\/style|<script|@import|javascript:|expression\(|-moz-binding|behavior:|data:text\/html|http:\/\/insecure\.example/i);

  const gradientDesign = sanitizeDesign({
    ...DEFAULT_DESIGN,
    primaryColor: '#38bdf8',
    bgColor: '#061638',
    headerBgColor: '#071b45',
    footerBgColor: '#020617',
    cardBgColor: '#0b2556',
    textColor: '#f0f9ff',
    btnTextColor: '#061638',
    bgMode: 'linear',
    bgGradientStops: ['#061638', '#0a2558', '#0b3474'],
    bgGradientAngle: 145,
    headerBgMode: 'radial',
    headerBgGradientStops: ['#0f172a', '#020617'],
    footerBgMode: 'solid',
    customThemeCss: dirtyCss,
  });

  const html = await fetchHomeHtml(gradientDesign);
  assert.match(html, /--bg-paint:linear-gradient\(145deg, #061638, #0a2558, #0b3474\)/);
  assert.match(html, /--header-bg:radial-gradient\(circle at center, #0f172a, #020617\)/);
  assert.match(html, /--footer-bg:#020617/);
  assert.match(html, /--card:#0b2556/);
  assert.match(html, /--text:#f0f9ff/);
  assert.match(html, /--btn-text:#061638/);
  assert.match(html, /background-image:var\(--bg-paint\)/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/i);
  assert.doesNotMatch(html, /@import|expression\(|javascript:/i);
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
  assert.match(centerHtml, /font-weight:400;font-size:1\.35rem;font-family:[^"]+;color:#38bdf8/);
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
  assert.match(smallNameHtml, /style="font-weight:700;font-size:0\.95rem;font-family:[^"]+"/);
  assert.match(smallNameHtml, /Small &lt;Brand&gt;/);
  assert.doesNotMatch(smallNameHtml, /invalid-color/);
});

test('Oracle-style account icon renders only when logged in and honors accountIconPosition left/center/right', async () => {
  const jwt = makeDisplayJwt({ sub: 'user@example.com', email: 'user@example.com' });

  const loggedOut = await fetchHtml({ ...DEFAULT_DESIGN, siteName: 'Store' }, 'https://shop.example/');
  const outHeader = loggedOut.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.match(outHeader, />Sign In</);
  assert.match(outHeader, />Sign Up</);
  assert.doesNotMatch(outHeader, /id="ncAcctBtn"/);

  const rightHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: 'Store', accountIconPosition: 'right' }, 'https://shop.example/', { cookie: `nc_session=${jwt}` });
  const rightHeader = rightHtml.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.match(rightHeader, /class="wrap nav"/);
  assert.doesNotMatch(rightHeader, /acct-pos-left|acct-pos-center/);
  assert.doesNotMatch(rightHeader, />Sign In</);
  assert.doesNotMatch(rightHeader, />Sign Up</);
  assert.match(rightHeader, /id="ncAcctBtn"[^>]*aria-label="Account menu"[^>]*title="Account"/);
  assert.match(rightHeader, /stroke-width="1\.5"[\s\S]*?<circle cx="12" cy="12" r="10"[\s\S]*?<circle cx="12" cy="9\.2" r="3\.2"/);
  assert.match(rightHeader, /id="ncAcctClose"/);

  const leftHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: 'Store', accountIconPosition: 'left' }, 'https://shop.example/', { cookie: `nc_session=${jwt}` });
  assert.match(leftHtml, /class="wrap nav acct-pos-left"/);

  const centerHtml = await fetchHtml({ ...DEFAULT_DESIGN, siteName: 'Store', accountIconPosition: 'center' }, 'https://shop.example/', { cookie: `nc_session=${jwt}` });
  assert.match(centerHtml, /class="wrap nav acct-pos-center"/);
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
  assert.match(legacyHtml, /<span class="brand-name" style="font-weight:700;font-size:1\.1rem;font-family:[^"]+">Legacy Shop<\/span>/);
});

test('showLogo: true with showFavicon: false renders header logo while omitting favicon and logo og:image fallback', async () => {
  const html = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Header Only Logo',
    site_logo: 'https://brand-assets.socialagent.site/12-000012/logo.png',
    showLogo: true,
    showFavicon: false,
  });
  const header = html.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.match(header, /<img src="https:\/\/brand-assets\.socialagent\.site\/12-000012\/logo\.png"/);
  assert.doesNotMatch(html, /<link rel="icon"/i);
  assert.doesNotMatch(html, /<link rel="shortcut icon"/i);
  assert.doesNotMatch(html, /<link rel="apple-touch-icon"/i);
  assert.doesNotMatch(html, /property="og:image" content="https:\/\/brand-assets\.socialagent\.site\/12-000012\/logo\.png"/);
});

test('showLogo: false with showFavicon: true hides header logo while keeping absolute favicon', async () => {
  const html = await fetchHomeHtml({
    ...DEFAULT_DESIGN,
    siteName: 'Favicon Only Brand',
    site_logo: 'https://brand-assets.socialagent.site/12-000012/logo.png',
    showLogo: false,
    showFavicon: true,
  });
  const header = html.match(/<header>[\s\S]*?<\/header>/)?.[0] || '';
  assert.doesNotMatch(header, /<img\b/i);
  assert.match(html, /<link rel="icon" href="https:\/\/brand-assets\.socialagent\.site\/12-000012\/logo\.png" \/>/);
});

test('siteNameMode gradient renders clipped gradient text and rejects unsafe stops', async () => {
  const clean = sanitizeDesign({
    ...DEFAULT_DESIGN,
    siteName: 'Gradient Brand',
    siteNameMode: 'gradient',
    siteNameGradientStops: ['#38bdf8', '#a855f7', 'red;}body{display:none}'],
    siteNameGradientAngle: 120,
  });
  assert.equal(clean.siteNameMode, 'gradient');
  assert.deepEqual(clean.siteNameGradientStops, ['#38bdf8', '#a855f7']);
  assert.equal(clean.siteNameGradientAngle, 120);

  const html = await fetchHomeHtml(clean);
  assert.match(html, /background:linear-gradient\(120deg,#38bdf8,#a855f7\)/);
  assert.match(html, /-webkit-background-clip:text/);
  assert.match(html, /-webkit-text-fill-color:transparent/);
  assert.doesNotMatch(html, /body\{display:none\}/);
});

test('embedded /admin design panel places live preview before inputs, uses Brand logo notice, and shows 6 serial sections', async () => {
  const source = buildClientWorkerSource({ design: { ...DEFAULT_DESIGN, siteName: 'Demo' } });
  const previewIdx = source.indexOf('id="themeLivePreview"');
  const firstInputIdx = source.indexOf('name="siteName"', source.indexOf('id="designForm"'));
  assert.ok(previewIdx > 0, 'embedded /admin should contain #themeLivePreview');
  assert.ok(firstInputIdx > 0, 'embedded /admin should contain design form inputs');
  assert.ok(previewIdx < firstInputIdx, 'live preview should appear before the form inputs');
  assert.match(source, /Please upload your logo in My Section &rarr; Brands/);
  assert.match(source, /1\. Logo &amp; Favicon/);
  assert.match(source, /2\. Website Name/);
  assert.match(source, /3\. Account Icon/);
  assert.match(source, /4\. Notice \/ Marquee Bar/);
  assert.match(source, /5\. Layout &amp; Theme/);
  assert.match(source, /6\. Footer Bar/);
  assert.doesNotMatch(source, /name="site_favicon"/, 'duplicate favicon input must be removed');
});

test('home page does NOT render duplicate h1 siteName hero by default; honors showHeroHeading and tagline', async () => {
  const defaultHome = await fetchHomeHtml({ ...DEFAULT_DESIGN, siteName: 'NoDup Brand', tagline: '' });
  assert.doesNotMatch(defaultHome, /<section class="hero">/i);
  assert.doesNotMatch(defaultHome, /<h1>NoDup Brand<\/h1>/i);
  assert.match(defaultHome, /<span class="brand-name"[^>]*>NoDup Brand<\/span>/);

  const taglineHome = await fetchHomeHtml({ ...DEFAULT_DESIGN, siteName: 'NoDup Brand', tagline: 'Fresh drops daily' });
  assert.match(taglineHome, /<section class="hero"><p>Fresh drops daily<\/p><\/section>/);
  assert.doesNotMatch(taglineHome, /<h1>NoDup Brand<\/h1>/i);

  const heroEnabled = await fetchHomeHtml({ ...DEFAULT_DESIGN, siteName: 'Hero Brand', showHeroHeading: true });
  assert.match(heroEnabled, /<section class="hero"><h1>Hero Brand<\/h1><\/section>/);
});

test('desktopCols supports 2-6 and postStyle defaults to seamless flat layout', async () => {
  for (const cols of [2, 3, 4, 5, 6]) {
    const clean = sanitizeDesign({ ...DEFAULT_DESIGN, desktopCols: cols });
    assert.equal(clean.desktopCols, cols);
    const html = await fetchHomeHtml(clean);
    assert.match(html, new RegExp(`--cols-desktop:${cols};`));
  }
  assert.equal(sanitizeDesign({ ...DEFAULT_DESIGN, desktopCols: 9 }).desktopCols, 3);
  assert.equal(sanitizeDesign({ ...DEFAULT_DESIGN }).postStyle, 'seamless');
  assert.equal(sanitizeDesign({ ...DEFAULT_DESIGN, postStyle: 'boxed' }).postStyle, 'boxed');
  assert.equal(sanitizeDesign({ ...DEFAULT_DESIGN, postStyle: 'weird' }).postStyle, 'seamless');

  const seamlessHtml = await fetchHomeHtml({ ...DEFAULT_DESIGN, postStyle: 'seamless' });
  assert.match(seamlessHtml, /class="post-style-seamless"/);
  assert.match(seamlessHtml, /\.grid-seamless \.card\{background:transparent;border:0/);

  const boxedHtml = await fetchHomeHtml({ ...DEFAULT_DESIGN, postStyle: 'boxed' });
  assert.match(boxedHtml, /class="post-style-boxed"/);
});

test('siteNameFontStyle, account icon colors, and marquee notice bar render and sanitize safely', async () => {
  const dirty = sanitizeDesign({
    ...DEFAULT_DESIGN,
    siteName: 'Styled Brand',
    siteNameFontStyle: 'evil-font',
    accountIconColor: 'javascript:alert(1)',
    accountIconBgColor: '#1e293b',
    noticeEnabled: true,
    noticeText: '  <b>Big Sale</b>  ',
    noticeDirection: 'diagonal',
    noticeSpeed: 'warp',
    noticeBgColor: '#111827',
    noticeTextColor: '#fde047',
    noticeFontStyle: 'serif',
    noticeBold: true,
  });
  assert.equal(dirty.siteNameFontStyle, 'sans');
  assert.equal(dirty.accountIconColor, '');
  assert.equal(dirty.accountIconBgColor, '#1e293b');
  assert.equal(dirty.noticeDirection, 'left');
  assert.equal(dirty.noticeSpeed, 'normal');
  assert.equal(dirty.noticeFontStyle, 'serif');

  const valid = sanitizeDesign({
    ...DEFAULT_DESIGN,
    siteName: 'Mono Brand',
    siteNameFontStyle: 'mono',
    accountIconColor: '#38bdf8',
    accountIconBgColor: '#0f172a',
    noticeEnabled: true,
    noticeText: 'Flash Sale <Now>',
    noticeDirection: 'right',
    noticeSpeed: 'fast',
    noticeBgColor: '#0f172a',
    noticeTextColor: '#fde047',
    noticeSize: 'large',
    noticeBold: true,
    noticeFontStyle: 'display',
  });
  const html = await fetchHomeHtml(valid);
  assert.match(html, /--acct-icon-color:#38bdf8;/);
  assert.match(html, /--acct-icon-bg:#0f172a;/);
  assert.match(html, /ui-monospace/);
  assert.match(html, /class="notice-bar"/);
  assert.match(html, /class="notice-track dir-right"/);
  assert.match(html, /--notice-dur:10s/);
  assert.match(html, /Flash Sale &lt;Now&gt;/);
  assert.match(html, /prefers-reduced-motion: reduce/);

  const emptyNotice = await fetchHomeHtml({ ...valid, noticeText: '   ' });
  assert.doesNotMatch(emptyNotice, /class="notice-bar"/);
  const disabledNotice = await fetchHomeHtml({ ...valid, noticeEnabled: false });
  assert.doesNotMatch(disabledNotice, /class="notice-bar"/);
});


