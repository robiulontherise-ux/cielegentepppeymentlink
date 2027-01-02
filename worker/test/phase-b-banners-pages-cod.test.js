import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildClientWorkerSource,
  sanitizeAdBanners,
  sanitizeDesign,
  DEFAULT_DESIGN,
} from '../middle-worker/src/clientTemplate.js';
import { filterPublicPosts, postSummary } from '../middle-worker/src/index.js';
import {
  computeOrderBreakdown,
  normalizePaymentModes,
  resolveAdvanceAmount,
} from '../shared/orderPricing.js';
import { validatePaylinkPayload } from '../checkout-worker/src/paylink.js';
import { buildCourierParcel } from '../checkout-worker/src/courier-auto.js';
import { renderStep1Page } from '../checkout-worker/src/pages.js';
import { normalizeCategory, normalizeSiteSettings, publicSiteSettings } from '../shared/sectionStore.js';
import { buildMiddleDesignPayload } from '../shared/sectionSite.js';

const BRAND = '12-000012';

function jsonResponse(data) {
  return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } });
}

async function fetchHomeHtml(design, posts = []) {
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
    if (href.includes('/api/nc/v1/posts')) return jsonResponse({ ok: true, posts });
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

test('Unlimited 16:9 Ad Banner Slider sanitizes https URLs, preserves order, renders below Category Bar and above Featured Categories, and auto-hides when empty/off', async () => {
  const manyBanners = Array.from({ length: 14 }, (_, i) => ({
    id: `b${i + 1}`,
    image_url: `https://cdn.example/banner-${i + 1}.jpg`,
    link_url: i % 2 === 0 ? `https://shop.example/deal-${i + 1}` : 'javascript:alert(1)',
    order_index: 14 - i,
  }));
  manyBanners.push({ id: 'bad-http', image_url: 'http://insecure.example/x.jpg', order_index: 1 });
  manyBanners.push({ id: 'bad-js', image_url: 'javascript:alert(1)', order_index: 2 });

  const clean = sanitizeAdBanners(manyBanners);
  assert.equal(clean.length, 14, 'all 14 valid https banners should be preserved (unlimited)');
  assert.equal(clean[0].id, 'b14');
  assert.equal(clean[0].order_index, 1);
  assert.equal(clean[0].link_url, undefined, 'javascript link_url must be dropped');
  assert.equal(clean[1].link_url, 'https://shop.example/deal-13');

  const design = sanitizeDesign({
    ...DEFAULT_DESIGN,
    adBannersEnabled: true,
    adBanners: clean.slice(0, 3),
    adBannersDirection: 'rtl',
    adBannersIntervalSec: 7,
    adBannersPauseOnHover: true,
    featuredCategoriesEnabled: true,
    featuredCategoriesTitle: 'Top Picks',
    categories: [
      { id: 'c1', name: 'Normal Cat', order_index: 1, featured: false },
      { id: 'c2', name: 'Featured B', order_index: 2, featured: true, featured_order: 2, featured_image: 'https://cdn.example/fb.png' },
      { id: 'c3', name: 'Featured A', order_index: 3, featured: true, featured_order: 1, featured_image: 'https://cdn.example/fa.png', featured_text_bold: true },
    ],
  });

  const html = await fetchHomeHtml(design, [
    { slug: 'p1', title: 'Main Product', category: 'c1', price: 500, status: 'published', show_on_home: true },
    { slug: 'pg-private', title: 'Secret Page', category: 'general', is_custom_page: true, isHidden: true, is_private: true, show_on_home: true, status: 'published' },
    { slug: 'pg-top', title: 'Top Notice Page', category: 'general', is_custom_page: true, isHidden: false, is_private: false, show_on_home: true, homepage_placement: 'below_banner', status: 'published' },
    { slug: 'pg-bot', title: 'Bottom Info Page', category: 'general', is_custom_page: true, isHidden: false, is_private: false, show_on_home: true, homepage_placement: 'below_grid', status: 'published' },
  ]);

  const catPos = html.indexOf('class="cat-bar-shell');
  const adPos = html.indexOf('id="ncAdBanner"');
  const featPos = html.indexOf('id="ncFeatCats"');
  const topPagePos = html.indexOf('Top Notice Page');
  const prodPos = html.indexOf('Main Product');
  const botPagePos = html.indexOf('Bottom Info Page');

  assert.ok(catPos > 0 && adPos > catPos, 'Ad Banner Slider must render strictly below Category Bar');
  assert.ok(featPos > adPos, 'Featured Categories must render strictly below Ad Banner Slider');
  assert.ok(topPagePos > featPos && topPagePos < prodPos, 'below_banner page must render above product grid');
  assert.ok(botPagePos > prodPos, 'below_grid page must render below product grid');
  assert.doesNotMatch(html, /Secret Page/, 'private pages must never appear on Home');
  assert.match(html, /aspect-ratio:16\/9/);
  assert.match(html, /data-dir="rtl"/);
  assert.match(html, /data-interval="7000"/);
  assert.match(html, /data-pause="1"/);
  assert.match(html, /Top Picks/);
  const featSection = html.slice(featPos, topPagePos);
  assert.ok(featSection.indexOf('Featured A') >= 0 && featSection.indexOf('Featured A') < featSection.indexOf('Featured B'), 'Featured Categories must sort by featured_order');
  assert.doesNotMatch(featSection, /Normal Cat/, 'non-featured categories must not appear in Featured carousel');

  // Auto-hide when disabled or empty
  const hiddenBanner = await fetchHomeHtml({ ...design, adBannersEnabled: false, featuredCategoriesEnabled: false });
  assert.doesNotMatch(hiddenBanner, /id="ncAdBanner"/);
  assert.doesNotMatch(hiddenBanner, /id="ncFeatCats"/);
  const emptyBanner = await fetchHomeHtml({ ...design, adBanners: [], categories: [{ id: 'only', name: 'Only', order_index: 1, featured: false }] });
  assert.doesNotMatch(emptyBanner, /id="ncAdBanner"/);
  assert.doesNotMatch(emptyBanner, /id="ncFeatCats"/);
});

test('Server-side privacy lock forces show_on_home=false for private pages and keeps public pages placed cleanly', () => {
  const privSummary = postSummary({
    slug: 'hidden-ad',
    title: 'Hidden Ad',
    category: 'general',
    is_custom_page: true,
    isHidden: true,
    is_private: true,
    show_on_home: true,
    homepage_placement: 'below_banner',
    status: 'published',
  }, 1);
  assert.equal(privSummary.show_on_home, false);
  assert.equal(privSummary.is_private, true);

  const pubSummary = postSummary({
    slug: 'faq',
    title: 'FAQ',
    category: 'general',
    is_custom_page: true,
    isHidden: false,
    is_private: false,
    show_on_home: true,
    homepage_placement: 'below_banner',
    status: 'published',
  }, 2);
  assert.equal(pubSummary.show_on_home, true);
  assert.equal(pubSummary.homepage_placement, 'below_banner');

  const feed = filterPublicPosts([privSummary, pubSummary]);
  assert.deepEqual(feed.map((p) => p.slug), ['faq']);
});

test('AdminPanel removes Display & Privacy Settings clutter and enforces Pages privacy lock & placement', async () => {
  const adminSrc = await readFile(new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(adminSrc, /Display & Privacy Settings/);
  assert.match(adminSrc, /Make it Private/);
  assert.match(adminSrc, /disabled=\{isEditingPage && isCustomPage\}/);
  assert.match(adminSrc, /Standalone Landing Page \(Full-Width, Hidden from Home\)/);
  assert.match(adminSrc, /Homepage Placement/);
  assert.match(adminSrc, /Below Ad Banner/);
  assert.match(adminSrc, /Below Products Grid/);
  assert.match(adminSrc, /Add 16:9 Banner/);
  assert.match(adminSrc, /Show Featured Categories/);
  assert.match(adminSrc, /Step 1 &mdash; Top Category Bar|Step 1 — Top Category Bar/);
  assert.match(adminSrc, /Step 2 — Ad Banner Slider/);
  assert.match(adminSrc, /Step 3 &mdash; Featured Categories Carousel|Step 3 — Featured Categories Carousel/);
  assert.match(adminSrc, /Show Text Name on Desktop/);
  assert.match(adminSrc, /Show Text Name on Mobile/);
  assert.match(adminSrc, /Desktop Preview/);
  assert.match(adminSrc, /Mobile Preview/);
  assert.match(adminSrc, /handleUploadAdBanner/);
  assert.doesNotMatch(adminSrc, /Show Hero Heading on Home/);
  assert.doesNotMatch(adminSrc, /Text Size: Small/);
  assert.doesNotMatch(adminSrc, /Leave blank for clean feed/);
});

test('16:9 Ad Banners (with 2s interval), unrestricted category limits, category color/font, and featured_display_mode round-trip through sectionStore & buildMiddleDesignPayload', async () => {
  const saved = normalizeSiteSettings({
    brand_unique_code: BRAND,
    site_name: 'Banner Test Shop',
    ad_banners_enabled: true,
    ad_banners_direction: 'rtl',
    ad_banners_interval_sec: 2,
    ad_banners_pause_on_hover: true,
    ad_banners: [
      { id: 'b1', image_url: 'https://cdn.example/hero-1.jpg', link_url: 'https://shop.example/sale', order_index: 1 },
      { id: 'bad', image_url: 'http://insecure.example/bad.jpg', order_index: 2 },
    ],
    category_desktop_max: 14,
    category_mobile_max: 0,
    category_text_color: '#10b981',
    category_font_size: 16,
    featured_categories_enabled: true,
    featured_categories_title: 'Popular Picks',
    featured_categories_auto_slide: true,
  });

  const pub = publicSiteSettings(saved);
  assert.equal(pub.ad_banners_enabled, true);
  assert.equal(pub.ad_banners_interval_sec, 2);
  assert.equal(pub.ad_banners_direction, 'rtl');
  assert.equal(pub.ad_banners.length, 1);
  assert.equal(pub.ad_banners[0].image_url, 'https://cdn.example/hero-1.jpg');
  assert.equal(pub.category_desktop_max, 14);
  assert.equal(pub.category_mobile_max, 0);
  assert.equal(pub.category_text_color, '#10b981');
  assert.equal(pub.category_font_size, 16);

  const cat = normalizeCategory({
    id: 'cat-shoes',
    name: 'Shoes',
    slug: 'shoes',
    order_index: 1,
    featured: true,
    featured_order: 1,
    featured_image: 'https://cdn.example/shoes.png',
    featured_display_mode: 'image',
    icon_name: '👟',
  });
  assert.equal(cat.featured_display_mode, 'image');
  assert.equal(cat.featured_show_name, false);

  const payload = buildMiddleDesignPayload(saved, { categories: [cat] });
  assert.equal(payload.adBannersEnabled, true);
  assert.equal(payload.adBannersIntervalSec, 2);
  assert.equal(payload.adBanners.length, 1);
  assert.equal(payload.categoryDesktopMax, 14);
  assert.equal(payload.categoryMobileMax, 0);
  assert.equal(payload.categoryTextColor, '#10b981');
  assert.equal(payload.categoryFontSize, 16);
  assert.equal(payload.categories[0].featured_display_mode, 'image');
  assert.equal(payload.categories[0].featured, true);

  const baked = sanitizeDesign(payload, DEFAULT_DESIGN);
  const html = await fetchHomeHtml(baked);
  assert.match(html, /id="ncAdBanner"/);
  assert.match(html, /data-interval="2000"/);
  assert.match(html, /https:\/\/cdn\.example\/hero-1\.jpg/);
  assert.match(html, /--cat-font-size:16px;--cat-color:#10b981/);
  assert.match(html, /data-feat-mode="image"/);
  assert.doesNotMatch(html, /class="feat-cat-name"/);
});

test('E-commerce 3 payment modes (full_payment, advance_cod, full_cod), fixed/% math, digital/course blocking, courier remaining_cod, and Step 1 selector', () => {
  const allModes = normalizePaymentModes(['full_payment', 'advance_cod', 'full_cod'], {
    productType: 'physical_full_payment',
    productCategory: 'ecommerce',
  });
  assert.deepEqual(allModes, ['full_payment', 'advance_cod', 'full_cod']);

  // 1) full_payment
  const full = computeOrderBreakdown({
    productCategory: 'ecommerce',
    productType: 'physical_full_payment',
    paymentModes: allModes,
    selectedPaymentMode: 'full_payment',
    productPrice: 1000,
    deliveryZone: 'inside_dhaka',
    deliveryFees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
  });
  assert.equal(full.total_amount, 1060);
  assert.equal(full.payable_amount, 1060);
  assert.equal(full.cod_due, 0);
  assert.equal(full.remaining_cod, 0);

  // 2) advance_cod (fixed)
  const advFixed = computeOrderBreakdown({
    productCategory: 'ecommerce',
    productType: 'physical_full_payment',
    paymentModes: allModes,
    selectedPaymentMode: 'advance_cod',
    advanceType: 'fixed',
    advanceValue: 200,
    productPrice: 1000,
    deliveryZone: 'inside_dhaka',
    deliveryFees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
  });
  assert.equal(advFixed.total_amount, 1060);
  assert.equal(advFixed.payable_amount, 200);
  assert.equal(advFixed.cod_due, 860);
  assert.equal(advFixed.remaining_cod, 860);

  // 3) advance_cod (percent)
  const advPct = computeOrderBreakdown({
    productCategory: 'ecommerce',
    productType: 'physical_full_payment',
    paymentModes: allModes,
    selectedPaymentMode: 'advance_cod',
    advanceType: 'percent',
    advanceValue: 25,
    productPrice: 1000,
    deliveryZone: 'free',
    deliveryFees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
  });
  assert.equal(advPct.total_amount, 1000);
  assert.equal(advPct.payable_amount, 250);
  assert.equal(advPct.remaining_cod, 750);

  // 4) full_cod
  const cod = computeOrderBreakdown({
    productCategory: 'ecommerce',
    productType: 'physical_full_payment',
    paymentModes: allModes,
    selectedPaymentMode: 'full_cod',
    productPrice: 1000,
    deliveryZone: 'outside_dhaka',
    deliveryFees: { inside_dhaka: 60, sub_dhaka: 100, outside_dhaka: 150, free: 0 },
  });
  assert.equal(cod.total_amount, 1150);
  assert.equal(cod.payable_amount, 0);
  assert.equal(cod.cod_due, 1150);
  assert.equal(cod.remaining_cod, 1150);

  // Advance validation bounds
  assert.equal(resolveAdvanceAmount({ total: 1000, advanceType: 'fixed', advanceValue: 0 }).ok, false);
  assert.equal(resolveAdvanceAmount({ total: 1000, advanceType: 'fixed', advanceValue: 1000 }).ok, false);
  assert.equal(resolveAdvanceAmount({ total: 1000, advanceType: 'percent', advanceValue: 100 }).ok, false);
  assert.equal(resolveAdvanceAmount({ total: 1000, advanceType: 'percent', advanceValue: 20 }).ok, true);

  // Strictly block COD / advance_cod on digital & course items
  assert.deepEqual(normalizePaymentModes(['full_payment', 'advance_cod', 'full_cod'], { productType: 'digital', productCategory: 'edtech' }), ['full_payment']);
  assert.deepEqual(normalizePaymentModes(['full_cod'], { productType: 'physical_cod', productCategory: 'ecommerce', courseId: 'c101' }), ['full_payment']);

  const badDigitalPaylink = validatePaylinkPayload(
    { title: 'Course', payable_amount: 500, product_type: 'physical_cod', course_id: 'course1' },
    { brandUniqueCode: BRAND },
  );
  assert.equal(badDigitalPaylink.ok, false);
  assert.equal(badDigitalPaylink.error.code, 'cod_not_allowed_for_digital');

  const badDigitalModes = validatePaylinkPayload(
    { title: 'Ebook', payable_amount: 300, product_type: 'digital', payment_modes: ['full_payment', 'full_cod'] },
    { brandUniqueCode: BRAND },
  );
  assert.equal(badDigitalModes.ok, false);
  assert.equal(badDigitalModes.error.code, 'cod_not_allowed_for_digital');

  // Courier parcel receives exact remaining_cod (0 stays 0!)
  assert.equal(buildCourierParcel({ total_amount: 1060, remaining_cod: 0, cod_due: 0 }).cod_amount, 0);
  assert.equal(buildCourierParcel({ total_amount: 1060, remaining_cod: 860, cod_due: 860 }).cod_amount, 860);
  assert.equal(buildCourierParcel({ total_amount: 1150, remaining_cod: 1150, cod_due: 1150 }).cod_amount, 1150);

  // Step 1 renders payment mode radios when >1 mode enabled
  const step1Html = renderStep1Page({
    paylink: {
      link_id: 'pl_test1234',
      title: 'Cotton Panjabi',
      payable_amount: 1200,
      currency: 'BDT',
      product_type: 'physical_full_payment',
      payment_modes: ['full_payment', 'advance_cod', 'full_cod'],
      fields: [],
    },
    brand: { brandUniqueCode: BRAND, public: { name: 'Demo Shop' } },
    signature: { sig: 'abc', ts: 123 },
  });
  assert.match(step1Html, /name="payment_mode" value="full_payment"/);
  assert.match(step1Html, /name="payment_mode" value="advance_cod"/);
  assert.match(step1Html, /name="payment_mode" value="full_cod"/);
});

test('Settings cleanup, custom homepage_rows (grid/slider/category/fallback), decoupled Make Featured modal fields, and icon position/size', async () => {
  const adminSrc = await readFile(new URL('../../src/mysite/components/AdminPanel.tsx', import.meta.url), 'utf8');
  const navbarSrc = await readFile(new URL('../../src/mysite/components/Navbar.tsx', import.meta.url), 'utf8');
  const homeSrc = await readFile(new URL('../../src/mysite/components/Home.tsx', import.meta.url), 'utf8');

  // 1) Settings tab has NO duplicate 16:9 Ad Banner editor and NO global Slide Row checkbox
  assert.doesNotMatch(adminSrc, /4b\. 16:9 Ad Banner Slider/);
  assert.doesNotMatch(adminSrc, /Row Slide \/ Carousel \(Course Cards\)/);

  // 2) Categories tab separates Add New Category from Make Featured modal & exposes icon position/size
  assert.match(adminSrc, /Add New Category/);
  assert.match(adminSrc, /Make Featured/);
  assert.match(adminSrc, /Edit Featured/);
  assert.match(adminSrc, /Remove from Featured/);
  assert.match(adminSrc, /Featured Label \/ Name/);
  assert.match(adminSrc, /Icon \/ Image Position/);
  assert.match(adminSrc, /Icon \/ Image Size/);

  // 3) React storefront honors category_icon_position/size, featured_label/position/size, and homepage_rows
  assert.match(navbarSrc, /category_icon_position/);
  assert.match(navbarSrc, /category_icon_size/);
  assert.match(homeSrc, /featured_label/);
  assert.match(homeSrc, /featured_icon_position/);
  assert.match(homeSrc, /featured_icon_size/);
  assert.match(homeSrc, /HomepageRowSection/);
  assert.match(homeSrc, /homepage_rows/);

  // 4) sectionStore -> buildMiddleDesignPayload -> sanitizeDesign round-trip
  const settings = normalizeSiteSettings({
    brand_unique_code: BRAND,
    category_icon_position: 'top',
    category_icon_size: 28,
    desktop_cols: 4,
    mobile_cols: 2,
    homepage_rows: [
      { id: 'r_grid', title: 'Trending Picks', post_ids: ['p2', 'p1'], mode: 'grid', auto_slide: false, interval_sec: 5, enabled: true },
      { id: 'r_slide', title: 'Hot Slider', post_ids: ['p1', 'p2'], mode: 'slider', auto_slide: true, interval_sec: 3, enabled: true },
      { id: 'r_off', title: 'Hidden Row', post_ids: ['p1'], mode: 'grid', auto_slide: false, interval_sec: 7, enabled: false },
    ],
  });
  const pub = publicSiteSettings(settings);
  assert.equal(pub.category_icon_position, 'top');
  assert.equal(pub.category_icon_size, 28);
  assert.equal(pub.homepage_rows.length, 3);
  assert.equal(pub.homepage_rows[1].mode, 'slider');
  assert.equal(pub.homepage_rows[1].auto_slide, true);
  assert.equal(pub.homepage_rows[1].interval_sec, 3);

  const cat = normalizeCategory({
    id: 'cat-art',
    name: 'Digital Art',
    slug: 'digital-art',
    order_index: 1,
    featured: true,
    featured_order: 2,
    featured_label: 'Art Deals',
    featured_display_mode: 'icon_text',
    featured_text_color: '#22c55e',
    featured_text_size: 'large',
    featured_text_bold: true,
    featured_icon_position: 'left',
    featured_icon_size: 72,
    icon_name: '🎨',
  });
  assert.equal(cat.featured_label, 'Art Deals');
  assert.equal(cat.featured_icon_position, 'left');
  assert.equal(cat.featured_icon_size, 72);

  const payload = buildMiddleDesignPayload(settings, { categories: [cat] });
  assert.equal(payload.categoryIconPosition, 'top');
  assert.equal(payload.categoryIconSize, 28);
  assert.equal(payload.homepageRows.length, 3);

  const baked = sanitizeDesign(payload, DEFAULT_DESIGN);
  const samplePosts = [
    { id: 'p1', slug: 'item-one', title: 'Item One', category: 'cat-art', price: 100, status: 'published', show_on_home: true },
    { id: 'p2', slug: 'item-two', title: 'Item Two', category: 'cat-other', price: 200, status: 'published', show_on_home: true },
  ];

  // Homepage renders custom rows + icon position/size + featured custom label/position/size
  const homeHtml = await fetchHomeHtml(baked, samplePosts);
  assert.match(homeHtml, /cat-pos-top/);
  assert.match(homeHtml, /--cat-icon-size:28px/);
  assert.match(homeHtml, /data-icon-pos="left"/);
  assert.match(homeHtml, /--feat-icon-size:72px/);
  assert.match(homeHtml, /Art Deals/);
  assert.match(homeHtml, /Trending Picks/);
  assert.match(homeHtml, /Hot Slider/);
  assert.doesNotMatch(homeHtml, /Hidden Row/);
  assert.match(homeHtml, /data-hrow-slider="1" data-auto="1" data-interval="3000"/);
  const trendingSlice = homeHtml.slice(homeHtml.indexOf('Trending Picks'), homeHtml.indexOf('Hot Slider'));
  assert.ok(trendingSlice.indexOf('Item Two') < trendingSlice.indexOf('Item One'), 'row post order must be preserved');

  // Empty / unmatched homepage_rows falls back cleanly to standard grid
  const fallbackHtml = await fetchHomeHtml(
    sanitizeDesign({ ...payload, homepageRows: [{ id: 'empty', title: 'No Matches', post_ids: ['missing-id'], mode: 'grid', enabled: true }] }, DEFAULT_DESIGN),
    samplePosts,
  );
  assert.doesNotMatch(fallbackHtml, /No Matches/);
  assert.match(fallbackHtml, /Item One/);
  assert.match(fallbackHtml, /Item Two/);

  // Category page ignores custom homepage_rows and renders its own posts normally
  const originalFetch = globalThis.fetch;
  const originalCaches = globalThis.caches;
  globalThis.caches = { default: { match: async () => null, put: async () => {}, delete: async () => {} } };
  globalThis.fetch = async (input) => {
    const href = String(input);
    if (href.includes('/api/nc/v1/posts')) return jsonResponse({ ok: true, posts: [samplePosts[0]] });
    if (href.includes('/api/nc/v1/brand')) return jsonResponse({ ok: true, brand: { brand_unique_code: BRAND } });
    return jsonResponse({ ok: true });
  };
  try {
    const source = buildClientWorkerSource({ design: baked });
    const mod = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
    const catRes = await mod.default.fetch(
      new Request('https://shop.example/category/cat-art'),
      {
        BRAND_UNIQUE_CODE: BRAND,
        MIDDLE_WORKER_URL: 'https://nc-middle.socialagent.site',
        AUTH_LOGIN_URL: 'https://socialagent.site/api/auth/nc/login',
        WORKER_API_KEY: 'worker-api-key-with-enough-length',
      },
      { waitUntil() {} },
    );
    const catHtml = await catRes.text();
    assert.doesNotMatch(catHtml, /Trending Picks/);
    assert.doesNotMatch(catHtml, /Hot Slider/);
    assert.match(catHtml, /Item One/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.caches = originalCaches;
  }
});

