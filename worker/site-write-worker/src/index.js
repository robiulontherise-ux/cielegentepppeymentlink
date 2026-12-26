// site-write-worker — Site Section (write) — save/update/toggle site mode, domain, tracking, catalog, courses and Admin category features.
//
// Mount: /api/site/write/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { SITE_WRITE_ROUTES, SITE_BUILDER_WRITE_ROUTES } from '../../shared/sectionSite.js';

export default createSectionWorker({
  name: 'site-write-worker',
  section: 'site',
  mode: 'write',
  mount: '/api/site/write',
  routes: [...SITE_WRITE_ROUTES, ...SITE_BUILDER_WRITE_ROUTES],
});
