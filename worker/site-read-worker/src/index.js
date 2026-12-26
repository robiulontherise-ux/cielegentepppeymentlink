// site-read-worker — Site Section (read) — site mode, custom domain/CNAME, CAPI/tracking, products/categories/pages, EdTech courses + category features.
//
// Mount: /api/site/read/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { SITE_READ_ROUTES, SITE_BUILDER_READ_ROUTES, SITE_PUBLIC_ROUTES } from '../../shared/sectionSite.js';

export default createSectionWorker({
  name: 'site-read-worker',
  section: 'site',
  mode: 'read',
  mount: '/api/site/read',
  routes: [...SITE_READ_ROUTES, ...SITE_BUILDER_READ_ROUTES, ...SITE_PUBLIC_ROUTES],
});
