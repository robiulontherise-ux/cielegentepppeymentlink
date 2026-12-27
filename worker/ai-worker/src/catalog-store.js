// Reads the REAL brand catalog from BRAND_KV + the Website-Builder catalog document.
//
//   posts_cats:{brand}                       -> ["general", ...]
//   posts_index:{brand}:{category}           -> [{ slug, title, price, thumb_url, ... }]
//   post:{brand}:{category}:{slug}           -> full post (stock / authenticity / body)
//   section:site:{client}:{brand}:catalog    -> { rows: [{ row_type: "product", ... }] }
//
// Nothing is generated: the AI only ever sees (and may reference) these rows.

import { buildCatalog } from '../../shared/aiCatalog.js';
import { readKvJson } from '../../shared/sectionRuntime.js';

export const MAX_CATEGORIES = 12;
export const MAX_DETAIL_POSTS = 40;

export async function readBrandCatalog(env, { brandCode = '', clientId = '', brandId = '' } = {}) {
  const kv = env?.BRAND_KV;
  const code = String(brandCode || '').trim();
  if (!kv || typeof kv.get !== 'function' || !code) return [];

  let categories = await readKvJson(kv, `posts_cats:${code}`, []);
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
      posts.push({ ...row, category: String(row.category || category || 'general') });
    }
  });

  const details = await Promise.all(posts.slice(0, MAX_DETAIL_POSTS).map((post) => {
    const category = String(post.category || 'general');
    const slug = String(post.slug || '').trim();
    if (!slug) return Promise.resolve(null);
    return readKvJson(kv, `post:${code}:${category}:${slug}`, null);
  }));

  let products = [];
  if (clientId && brandId) {
    const document = await readKvJson(
      env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV,
      `section:site:${String(clientId).toLowerCase()}:${brandId}:catalog`,
      { rows: [] },
    );
    products = (Array.isArray(document?.rows) ? document.rows : [])
      .filter((row) => row && row.row_type === 'product');
  }

  return buildCatalog({ posts, details: details.filter(Boolean), products });
}

export default { readBrandCatalog };
