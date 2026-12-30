import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { normalizeSiteSettings, publicSiteSettings, safeCustomThemeCss, safeGradientSpec } from '../shared/sectionStore.js';
import { SITE_BUILDER_READ_ROUTES, SITE_BUILDER_WRITE_ROUTES } from '../shared/sectionSite.js';

function makeMemoryKv(initial = {}) {
  const store = new Map(Object.entries(initial).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    store,
    async get(k, opts) {
      const val = store.get(k);
      if (val == null) return null;
      if (opts === 'json' || (opts && opts.type === 'json')) {
        try { return JSON.parse(val); } catch { return null; }
      }
      return val;
    },
    async put(k, v) {
      store.set(k, typeof v === 'string' ? v : JSON.stringify(v));
    },
    async delete(k) {
      store.delete(k);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function getRoute(routes, method, path) {
  const route = routes.find((r) => r.method === method && r.path === path);
  assert.ok(route, `route ${method} ${path} should exist`);
  return route.handler;
}

test('normalizeSiteSettings & publicSiteSettings preserve all fields and allow empty site_name without forcing My Site', () => {
  const normalized = normalizeSiteSettings({
    client_id: 'cli_1',
    brand_id: 'brd_1',
    brand_unique_code: '12-000012',
    site_name: '',
    tagline: 'Fresh drops',
    show_logo: false,
    show_favicon: false,
    show_site_name: true,
    logo_position: 'center',
    site_name_color: '#38bdf8',
    site_name_mode: 'gradient',
    site_name_gradient: { stops: ['#38bdf8', '#a855f7', 'bad'], angle: 120 },
    site_name_size: 'large',
    site_name_bold: false,
    account_icon_position: 'left',
    primary_color: '#0ea5e9',
    bg_color: '#020617',
    page_bg_mode: 'linear',
    page_gradient: { stops: ['#020617', '#0f172a'], angle: 145 },
    header_bg_color: '#0f172a',
    header_bg_mode: 'radial',
    header_gradient: { stops: ['#0f172a', '#1e293b'], angle: 90 },
    card_bg_color: '#0b1220',
    footer_bg_color: '#020617',
    footer_bg_mode: 'linear',
    footer_gradient: { stops: ['#020617', '#1e293b'], angle: 180 },
    text_color: '#f8fafc',
    btn_text_color: '#020617',
    custom_theme_css: '--x: 1; </style><script>alert(1)</script>@import url(x);',
    footer_note: 'Copyright 2026',
    social_links: [{ label: 'Site', url: 'https://example.com' }],
    footer_buttons: [{ label: 'Docs', url_or_page: '/docs', is_external: false }],
    text_size: 'lg',
    mobile_cols: 1,
    desktop_cols: 3,
  });

  assert.equal(normalized.site_name, '');
  assert.equal(normalized.show_logo, false);
  assert.equal(normalized.show_favicon, false);
  assert.equal(normalized.site_name_mode, 'gradient');
  assert.deepEqual(normalized.site_name_gradient.stops, ['#38bdf8', '#a855f7']);
  assert.equal(normalized.page_bg_mode, 'linear');
  assert.equal(normalized.header_bg_mode, 'radial');
  assert.equal(normalized.footer_bg_mode, 'linear');
  assert.equal(normalized.footer_note, 'Copyright 2026');
  assert.doesNotMatch(normalized.custom_theme_css, /<\/style|<script|@import/i);
  assert.deepEqual(safeGradientSpec({ stops: ['bad'] }), { stops: [], angle: 135 });
  assert.doesNotMatch(safeCustomThemeCss('a{width:expression(1)}'), /expression\(/i);

  const pub = publicSiteSettings(normalized);
  assert.equal(pub.site_name, '');
  assert.equal(pub.show_logo, false);
  assert.equal(pub.show_favicon, false);
  assert.equal(pub.site_name_mode, 'gradient');
  assert.equal(pub.footer_note, 'Copyright 2026');
  assert.equal(pub.page_bg_mode, 'linear');
});

test('saveSettingsDocument persists across reload, pulls live brand logo without R2 duplication, and auto-redeploys via NC_MIDDLE_WORKER', async () => {
  const logoUrl = 'https://brand-assets.socialagent.site/12-000012/logo.png';
  const redeployCalls = [];
  const brandKv = makeMemoryKv({
    'brand:cli_1:brd_1': {
      id: 'brd_1',
      name: 'Brand Record Name',
      brand_unique_code: '12-000012',
      logo_url: logoUrl,
    },
    'brand:12-000012': {
      brand_unique_code: '12-000012',
      name: 'Brand Record Name',
      logo_url: logoUrl,
    },
  });
  const siteKv = makeMemoryKv();

  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    BRAND_KV: brandKv,
    MY_SECTION_KV: siteKv,
    NC_MIDDLE_WORKER: {
      async fetch(req) {
        const u = new URL(req.url);
        const body = req.method === 'POST' ? await req.json() : null;
        redeployCalls.push({ path: u.pathname, method: req.method, body });
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };

  const saveHandler = getRoute(SITE_BUILDER_WRITE_ROUTES, 'POST', '/settings');
  const getHandler = getRoute(SITE_BUILDER_READ_ROUTES, 'GET', '/settings');

  const saveResult = await saveHandler({
    env,
    clientId: 'cli_1',
    auth: { sub: 'cli_1', email: 'owner@example.com' },
    request: new Request('https://socialagent.site/api/site/settings', { method: 'POST' }),
    body: {
      brand_id: 'brd_1',
      brand_unique_code: '12-000012',
      site_name: '',
      show_logo: false,
      show_favicon: true,
      site_name_mode: 'gradient',
      site_name_gradient: { stops: ['#38bdf8', '#a855f7'], angle: 90 },
      bg_color: '#061638',
      page_bg_mode: 'linear',
      page_gradient: { stops: ['#061638', '#0a2558'], angle: 145 },
      footer_note: 'All rights reserved',
      custom_theme_css: '--accent: #38bdf8;',
      site_name_font_style: 'geometric',
      show_hero_heading: true,
      account_icon_color: '#38bdf8',
      account_icon_bg_color: '#0f172a',
      notice_enabled: true,
      notice_text: 'Free shipping today',
      notice_direction: 'right',
      notice_speed: 'fast',
      notice_bg_color: '#1e293b',
      notice_text_color: '#fef08a',
      notice_size: 'large',
      notice_bold: true,
      notice_font_style: 'serif',
      post_style: 'seamless',
      desktop_cols: 6,
    },
  });

  assert.equal(saveResult.ok, true);
  assert.equal(saveResult.redeployed, true);
  assert.equal(saveResult.redeploy_error, '');
  assert.equal(saveResult.settings.site_name, '');
  assert.equal(saveResult.settings.brand_logo_url, logoUrl);
  assert.equal(saveResult.settings.site_logo, logoUrl);
  assert.equal(saveResult.settings.show_logo, false);
  assert.equal(saveResult.settings.show_favicon, true);
  assert.equal(saveResult.settings.desktop_cols, 6);
  assert.equal(saveResult.settings.post_style, 'seamless');
  assert.equal(saveResult.settings.site_name_font_style, 'geometric');
  assert.equal(saveResult.settings.account_icon_color, '#38bdf8');
  assert.equal(saveResult.settings.account_icon_bg_color, '#0f172a');
  assert.equal(saveResult.settings.notice_enabled, true);
  assert.equal(saveResult.settings.notice_text, 'Free shipping today');

  assert.equal(redeployCalls.length, 1);
  assert.equal(redeployCalls[0].path, '/api/nc/sites/12-000012/redeploy');
  assert.equal(redeployCalls[0].body.design.logoUrl, logoUrl);
  assert.equal(redeployCalls[0].body.design.showLogo, false);
  assert.equal(redeployCalls[0].body.design.showFavicon, true);
  assert.equal(redeployCalls[0].body.design.siteName, '');
  assert.equal(redeployCalls[0].body.design.siteNameMode, 'gradient');
  assert.equal(redeployCalls[0].body.design.desktopCols, 6);
  assert.equal(redeployCalls[0].body.design.postStyle, 'seamless');
  assert.equal(redeployCalls[0].body.design.siteNameFontStyle, 'geometric');
  assert.equal(redeployCalls[0].body.design.showHeroHeading, true);
  assert.equal(redeployCalls[0].body.design.accountIconColor, '#38bdf8');
  assert.equal(redeployCalls[0].body.design.accountIconBgColor, '#0f172a');
  assert.equal(redeployCalls[0].body.design.noticeEnabled, true);
  assert.equal(redeployCalls[0].body.design.noticeText, 'Free shipping today');
  assert.equal(redeployCalls[0].body.design.noticeDirection, 'right');
  assert.equal(redeployCalls[0].body.design.noticeSpeed, 'fast');
  assert.equal(redeployCalls[0].body.design.noticeFontStyle, 'serif');

  const reloaded = await getHandler({
    env,
    clientId: 'cli_1',
    query: { brand_id: 'brd_1' },
  });
  assert.equal(reloaded.ok, true);
  assert.equal(reloaded.settings.site_name, '');
  assert.equal(reloaded.settings.brand_logo_url, logoUrl);
  assert.equal(reloaded.settings.show_logo, false);
  assert.equal(reloaded.settings.show_favicon, true);
  assert.equal(reloaded.settings.site_name_mode, 'gradient');
  assert.equal(reloaded.settings.footer_note, 'All rights reserved');
  assert.equal(reloaded.settings.custom_theme_css, '--accent: #38bdf8');
  assert.equal(reloaded.settings.desktop_cols, 6);
  assert.equal(reloaded.settings.post_style, 'seamless');
  assert.equal(reloaded.settings.site_name_font_style, 'geometric');
  assert.equal(reloaded.settings.show_hero_heading, true);
  assert.equal(reloaded.settings.account_icon_color, '#38bdf8');
  assert.equal(reloaded.settings.account_icon_bg_color, '#0f172a');
  assert.equal(reloaded.settings.notice_enabled, true);
  assert.equal(reloaded.settings.notice_text, 'Free shipping today');
  assert.equal(reloaded.settings.notice_direction, 'right');
  assert.equal(reloaded.settings.notice_speed, 'fast');
  assert.equal(reloaded.settings.notice_font_style, 'serif');
});

test('saveSettingsDocument reports redeployed: false and honest redeploy_error when NC_MIDDLE_WORKER fails', async () => {
  const siteKv = makeMemoryKv();
  const brandKv = makeMemoryKv({
    'brand:cli_1:brd_1': { id: 'brd_1', brand_unique_code: '12-000012', logo_url: '' },
  });
  const env = {
    SOCIAL_AGENT_WEBSITE_SERVICE_KV: siteKv,
    BRAND_KV: brandKv,
    MY_SECTION_KV: siteKv,
    NC_MIDDLE_WORKER: {
      async fetch() {
        return new Response(JSON.stringify({ error: 'deploy_boom', message: 'Upstream deploy failed' }), {
          status: 502,
          headers: { 'content-type': 'application/json' },
        });
      },
    },
  };
  const saveHandler = getRoute(SITE_BUILDER_WRITE_ROUTES, 'POST', '/settings');
  const res = await saveHandler({
    env,
    clientId: 'cli_1',
    auth: { sub: 'cli_1' },
    request: new Request('https://socialagent.site/api/site/settings', { method: 'POST' }),
    body: { brand_id: 'brd_1', brand_unique_code: '12-000012', site_name: 'Shop' },
  });
  assert.equal(res.ok, true);
  assert.equal(res.redeployed, false);
  assert.match(res.redeploy_error, /Upstream deploy failed/);
});

test('WebsiteBuilderHub removes redundant Clear Branding & Footer button', () => {
  const src = fs.readFileSync(new URL('../../src/components/my-site/WebsiteBuilderHub.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /Clear Branding & Footer/);
  assert.doesNotMatch(src, /handleClearBranding/);
  assert.match(src, /Update Site Template \/ Redeploy/);
});
