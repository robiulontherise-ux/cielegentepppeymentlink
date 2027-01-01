// Reads the REAL brand catalog from BRAND_KV + the Website-Builder catalog document.
//
//   posts_cats:{brand}                       -> ["general", ...]
//   posts_index:{brand}:{category}           -> [{ slug, title, price, thumb_url, ... }]
//   post:{brand}:{category}:{slug}           -> full post (stock / authenticity / body)
//   external_catalog:{brand}                 -> { products: [...] } (WooCommerce / Custom Website sync)
//   section:site:{client}:{brand}:catalog    -> { rows: [{ row_type: "product" | "course", ... }] }
//
// Nothing is generated: the AI only ever sees (and may reference) these rows.

import { buildCatalog } from '../../shared/aiCatalog.js';
import { validateSafeCatalogUrl } from '../../shared/canonicalSchema.js';
import { readKvJson } from '../../shared/sectionRuntime.js';

export const MAX_CATEGORIES = 12;
export const MAX_DETAIL_POSTS = 40;

function cleanHostname(raw) {
  const host = String(raw || '').trim().toLowerCase()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '');
  return host && host.includes('.') ? host : '';
}

function attachNoCodeProductUrl(row, host) {
  if (!row || typeof row !== 'object') return row;
  if (validateSafeCatalogUrl(row.product_url)) return { ...row, source: row.source || 'nocode' };
  if (!host) return { ...row, source: row.source || 'nocode' };
  const courseId = String(row.course_id || (row.row_type === 'course' ? row.id : '') || '').trim();
  if (courseId) {
    return {
      ...row,
      course_id: courseId,
      type: 'course',
      product_type: 'course',
      requires_login: true,
      source: row.source || 'nocode',
      product_url: `https://${host}/course/${encodeURIComponent(courseId)}`,
    };
  }
  const slug = String(row.slug || '').trim().toLowerCase();
  if (slug) {
    const category = String(row.category_slug || row.category || 'general').trim().toLowerCase() || 'general';
    return {
      ...row,
      source: row.source || 'nocode',
      product_url: `https://${host}/category/${encodeURIComponent(category)}/${encodeURIComponent(slug)}?s=1`,
    };
  }
  return { ...row, source: row.source || 'nocode' };
}

export async function readBrandCatalog(env, { brandCode = '', clientId = '', brandId = '', hostname = '' } = {}) {
  const kv = env?.BRAND_KV;
  const code = String(brandCode || '').trim();
  if (!kv || typeof kv.get !== 'function' || !code) return [];

  const host = cleanHostname(hostname);

  const [rawCategories, externalDoc] = await Promise.all([
    readKvJson(kv, `posts_cats:${code}`, []),
    readKvJson(kv, `external_catalog:${code}`, null),
  ]);

  let categories = rawCategories;
  if (!Array.isArray(categories) || !categories.length) categories = ['general'];
  const slugs = [...new Set(categories.map((entry) => String(entry || '').trim()).filter(Boolean))].slice(0, MAX_CATEGORIES);

  const indexes = await Promise.all(
    slugs.map((category) => readKvJson(kv, `posts_index:${code}:${category}`, [])),
  );
  const posts = [];
  indexes.forEach((rows, index) => {
    const category = slugs[index];
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || typeof row !== 'object') continue;
      posts.push(attachNoCodeProductUrl({ ...row, category: String(row.category || category || 'general') }, host));
    }
  });

  const details = await Promise.all(posts.slice(0, MAX_DETAIL_POSTS).map((post) => {
    const category = String(post.category || 'general');
    const slug = String(post.slug || '').trim();
    if (!slug) return Promise.resolve(null);
    return readKvJson(kv, `post:${code}:${category}:${slug}`, null)
      .then((doc) => (doc ? attachNoCodeProductUrl(doc, host) : null));
  }));

  const externalProducts = Array.isArray(externalDoc?.products)
    ? externalDoc.products.filter((row) => row && typeof row === 'object')
    : (Array.isArray(externalDoc) ? externalDoc.filter((row) => row && typeof row === 'object') : []);

  let siteProducts = [];
  if (clientId && brandId) {
    const document = await readKvJson(
      env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
      `section:site:${String(clientId).toLowerCase()}:${brandId}:catalog`,
      { rows: [] },
    );
    siteProducts = (Array.isArray(document?.rows) ? document.rows : [])
      .filter((row) => row && (row.row_type === 'product' || row.row_type === 'course' || row.course_id))
      .map((row) => attachNoCodeProductUrl(row, host));
  }

  return buildCatalog({
    posts,
    details: details.filter(Boolean),
    products: [...externalProducts, ...siteProducts],
  });
}

export default { readBrandCatalog };
