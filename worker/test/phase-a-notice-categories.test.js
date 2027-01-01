import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  buildClientWorkerSource,
  sanitizeCategories,
  sanitizeDesign,
  DEFAULT_DESIGN,
} from '../middle-worker/src/clientTemplate.js';
import { handleAdminSaveCategories } from '../middle-worker/src/index.js';

const BRAND = '12-000012';
const OWNER_EMAIL = 'owner@shop.example';
const JWT_SECRET = 'phase-a-notice-categories-jwt-secret-32chars!';

function b64url(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function signJwt(payload, secret = JWT_SECRET) {
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, ...payload }));
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`${header}.${body}`)
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
  return `${header}.${body}.${sig}`;
}

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key, type) {
      const val = store.get(key);
      if (val === undefined) return null;
      return type === 'json' ? JSON.parse(val) : val;
    },
    async put(key, value) {
      store.set(key, typeof value === 'string' ? value : JSON.stringify(value));
    },
    async delete(key) {
      store.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const keys = [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name }));
      return { keys, list_complete: true };
    },
  };
}

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

async function fetchHomeHtml(design) {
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
    const source = buildClientWorkerSource({ design });
    const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
    const mod = await import(moduleUrl);
    const res = await mod.default.fetch(
      new Request('https://shop.example/'),
      {
        BRAND_UNIQUE_CODE: BRAND,
        MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
        AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
        WORKER_API_KEY: 'worker-api-key-with-enough-length',
      },
      { waitUntil() {} },
    );
    assert.equal(res.status, 200);
    return await res.text();
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
}

test('Notice Bar renders above Category Bar, supports text/image/both, sanitizes https-only URLs, and auto-collapses when empty/off', async () => {
  const dirty = sanitizeDesign({
    ...DEFAULT_DESIGN,
    noticeEnabled: true,
    noticeMode: 'invalid-mode',
    noticeLink: 'javascript:alert(1)',
    noticeImageUrl: 'http://insecure.example/banner.png',
    noticeFontSize: 99,
    noticeFontWeight: 999,
    noticeImageWidth: 9999,
    noticeImageHeight: 4,
    categoryDesktopMax: 42,
    categoryMobileMax: 9,
  });
  assert.equal(dirty.noticeMode, 'text');
  assert.equal(dirty.noticeLink, '');
  assert.equal(dirty.noticeImageUrl, '');
  assert.equal(dirty.noticeFontSize, 28);
  assert.equal(dirty.noticeImageWidth, 1200);
  assert.equal(dirty.noticeImageHeight, 16);
  assert.equal(dirty.categoryDesktopMax, 42);
  assert.equal(dirty.categoryMobileMax, 9);

  const bothDesign = sanitizeDesign({
    ...DEFAULT_DESIGN,
    noticeEnabled: true,
    noticeMode: 'both',
    noticeText: 'Eid Sale Live',
    noticeLink: 'https://shop.example/offer',
    noticeImageUrl: 'https://cdn.example/notice.png',
    noticeImageWidth: 160,
    noticeImageHeight: 36,
    noticeFontSize: 18,
    noticeFontWeight: 700,
    categories: [{ id: 'shirts', name: 'Shirts', order_index: 1, description: 'Cotton shirts' }],
  });
  const html = await fetchHomeHtml(bothDesign);
  const noticePos = html.indexOf('class="notice-bar"');
  const catBarPos = html.indexOf('class="cat-bar-shell');
  assert.ok(noticePos > 0, 'notice bar should render');
  assert.ok(catBarPos > 0, 'category bar should render');
  assert.ok(noticePos < catBarPos, 'notice bar must render strictly above category bar');
  assert.match(html, /font-size:18px;font-weight:700;/);
  assert.match(html, /href="https:\/\/shop\.example\/offer"/);
  assert.match(html, /class="notice-img" src="https:\/\/cdn\.example\/notice\.png"/);
  assert.match(html, /max-width:160px;height:36px/);

  // Image-only mode renders with empty text when https image exists, collapses when image missing/invalid.
  const imgOnly = await fetchHomeHtml(sanitizeDesign({
    ...DEFAULT_DESIGN,
    noticeEnabled: true,
    noticeMode: 'image',
    noticeText: '',
    noticeImageUrl: 'https://cdn.example/only.png',
  }));
  assert.match(imgOnly, /class="notice-bar"/);
  assert.match(imgOnly, /src="https:\/\/cdn\.example\/only\.png"/);

  const imgOnlyEmpty = await fetchHomeHtml(sanitizeDesign({
    ...DEFAULT_DESIGN,
    noticeEnabled: true,
    noticeMode: 'image',
    noticeText: 'Should not appear in image-only mode',
    noticeImageUrl: '',
  }));
  assert.doesNotMatch(imgOnlyEmpty, /class="notice-bar"/);

  const offNotice = await fetchHomeHtml({ ...bothDesign, noticeEnabled: false });
  assert.doesNotMatch(offNotice, /class="notice-bar"/);
});

test('Category Bar removes forced All pill, clamps desktop/mobile max, renders overflow arrows, fixed dropdowns, and mobile drawer', async () => {
  const categories = [];
  for (let i = 1; i <= 10; i += 1) {
    categories.push({
      id: `cat-${i}`,
      name: `Category ${i}`,
      order_index: i,
      description: `SEO description ${i}`,
      ...(i === 1 ? { icon_name: '🔥', display_mode: 'icon_text' } : {}),
    });
  }
  categories.push({
    id: 'sub-1a',
    name: 'Sub 1A',
    parent_id: 'cat-1',
    order_index: 1,
    description: 'Nested child',
  });

  const design = sanitizeDesign({
    ...DEFAULT_DESIGN,
    categories,
    categoryDisplayMode: 'text',
    categoryDesktopMax: 15,
    categoryMobileMax: 0,
    categoryTextColor: '#34d399',
    categoryFontSize: 16,
  });

  const html = await fetchHomeHtml(design);
  assert.doesNotMatch(html, /href="\/">All<\/a>/);
  assert.match(html, /class="cat-bar-shell mob-zero"/);
  assert.match(html, /data-dt-max="15" data-mb-max="0"/);
  assert.match(html, /--cat-font-size:16px;--cat-color:#34d399/);
  assert.match(html, /class="cat-drop"/);
  assert.match(html, /\.cat-drop\{display:none;position:fixed;/);
  assert.match(html, /id="ncCatDrawer"/);
  assert.match(html, /class="cat-drawer-group"/);
  assert.match(html, /Sub 1A/);
  assert.match(html, /class="cat-ico" aria-hidden="true">🔥<\/span>/);
  assert.match(html, /placeDrop\(it\)/);

  // Overflow arrows render when root categories exceed Desktop Max Visible.
  const overflowHtml = await fetchHomeHtml(sanitizeDesign({ ...design, categoryDesktopMax: 8 }));
  assert.match(overflowHtml, /id="ncCatPrev"/);
  assert.match(overflowHtml, /id="ncCatNext"/);

  // Zero-category fallback still avoids broken All button.
  const emptyHtml = await fetchHomeHtml({ ...DEFAULT_DESIGN, categories: [] });
  assert.doesNotMatch(emptyHtml, /class="cat-bar-shell/);
});

test('sanitizeCategories keeps parent-child coupling, prevents orphans/cycles, preserves featured fields, and caps description at 500 chars', () => {
  const longDesc = 'x'.repeat(620);
  const out = sanitizeCategories([
    { id: 'b', name: 'Second Root', order_index: 2, description: longDesc, featured: true, featured_order: 1, featured_image: 'https://cdn.example/b.png', featured_show_name: false, featured_text_color: '#ff00aa', featured_text_size: 'large', featured_text_bold: true },
    { id: 'a-sub', name: 'Child A', parent_id: 'a', order_index: 1, description: 'child' },
    { id: 'a', name: 'First Root', order_index: 1, description: 'parent' },
    { id: 'orphan', name: 'Orphan', parent_id: 'missing', order_index: 3, description: 'promoted' },
    { id: 'self', name: 'Self Loop', parent_id: 'self', order_index: 4, description: 'promoted' },
  ]);

  assert.deepEqual(
    out.map((c) => `${c.id}:${c.parent_id || 'root'}`),
    ['a:root', 'a-sub:a', 'b:root', 'orphan:root', 'self:root'],
  );
  const b = out.find((c) => c.id === 'b');
  assert.equal(b.description.length, 500);
  assert.equal(b.featured, true);
  assert.equal(b.featured_order, 1);
  assert.equal(b.featured_image, 'https://cdn.example/b.png');
  assert.equal(b.featured_show_name, false);
  assert.equal(b.featured_text_color, '#ff00aa');
  assert.equal(b.featured_text_size, 'large');
  assert.equal(b.featured_text_bold, true);
});

test('handleAdminSaveCategories enforces 500-char max and required SEO description for new categories while allowing legacy blank edits', async () => {
  const kv = makeKv();
  const siteKey = `nc:pool:site:${BRAND}`;
  const initialSite = {
    brand_unique_code: BRAND,
    owner_email: OWNER_EMAIL,
    status: 'active',
    design_config: {
      ...DEFAULT_DESIGN,
      categories: [{ id: 'legacy-blank', name: 'Legacy', order_index: 1, description: '' }],
    },
  };
  await kv.put(siteKey, initialSite);

  const env = {
    NC_POOL_STATE_KV: kv,
    JWT_Secret: JWT_SECRET,
    CLOUDFLARE_API_TOKEN: '',
    CLOUDFLARE_ACCOUNT_ID: '',
  };
  const token = signJwt({ iss: 'social-agent', sub: OWNER_EMAIL, brand_unique_code: BRAND });
  const makeReq = (categories) => new Request('https://nc-middle.socialagent.site/api/nc/v1/admin/categories', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'x-brand-code': BRAND,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ categories }),
  });

  // 1) >500 chars rejected with 400 description_too_long
  const tooLongRes = await handleAdminSaveCategories(
    makeReq([{ id: 'legacy-blank', name: 'Legacy', description: 'a'.repeat(501) }]),
    env,
  );
  assert.equal(tooLongRes.status, 400);
  const tooLongBody = await tooLongRes.json();
  assert.equal(tooLongBody.error, 'description_too_long');

  // 2) Brand-new category with blank description rejected with 400 description_required
  const missingRes = await handleAdminSaveCategories(
    makeReq([
      { id: 'legacy-blank', name: 'Legacy', description: '' },
      { id: 'fresh-cat', name: 'Fresh', description: '   ' },
    ]),
    env,
  );
  assert.equal(missingRes.status, 400);
  const missingBody = await missingRes.json();
  assert.equal(missingBody.error, 'description_required');
  assert.equal(missingBody.category_id, 'fresh-cat');

  // 3) Legacy category with blank description passes validation (reaches redeploy step, not 400)
  const legacyRes = await handleAdminSaveCategories(
    makeReq([{ id: 'legacy-blank', name: 'Legacy Renamed', description: '' }]),
    env,
  );
  assert.notEqual(legacyRes.status, 400);
});

test('React Navbar & AdminPanel satisfy Phase A Notice Bar, Category Bar, Featured, and SEO contracts', async () => {
  const navbarSrc = await readFile(new URL('../../src/mysite/components/Navbar.tsx', import.meta.url), 'utf8');
  const adminSrc = await readFile(new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url), 'utf8');

  const noticeIdx = navbarSrc.indexOf('{noticeBarNode}');
  const catIdx = navbarSrc.indexOf('aria-label="Open categories menu"');
  assert.ok(noticeIdx > 0 && catIdx > 0 && noticeIdx < catIdx, 'Navbar must render Notice Bar above Category Bar');
  assert.match(navbarSrc, /catDrawerOpen/);
  assert.doesNotMatch(navbarSrc, />\s*All\s*<\/button>/);

  assert.match(adminSrc, /Required for SEO &amp; search rankings|Required for SEO & search rankings/);
  assert.match(adminSrc, /maxLength=\{500\}/);
  assert.match(adminSrc, /handleMoveCategory/);
  assert.match(adminSrc, /featured_order/);
  assert.match(adminSrc, /featured_show_name/);
  assert.match(adminSrc, /featured_text_size/);
  assert.match(adminSrc, /featured_text_bold/);
  assert.match(adminSrc, /Live Preview/);
});
