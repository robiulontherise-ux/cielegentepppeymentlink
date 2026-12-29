// site-write-worker — Site Section (write) — save/update/toggle site mode, domain, tracking, catalog, courses and Admin category features.
//
// Mount: /api/site/write/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js
//
// Also runs the Meta Ads auto-rule cron. The cron evaluates ONLY the brand codes listed
// in the compact `meta_ads:enabled_brands` index, so it never scans the KV namespace and
// does nothing at all when every brand has auto rules OFF (the default).

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { SITE_WRITE_ROUTES, SITE_BUILDER_WRITE_ROUTES } from '../../shared/sectionSite.js';
import { DESIGNER_READ_ROUTES, DESIGNER_WRITE_ROUTES } from '../../shared/sectionDesigner.js';
import { runMetaAdsAutoRules } from '../../shared/metaAds.js';

const worker = createSectionWorker({
  name: 'site-write-worker',
  section: 'site',
  mode: 'write',
  mount: '/api/site/write',
  routes: [...SITE_WRITE_ROUTES, ...SITE_BUILDER_WRITE_ROUTES, ...DESIGNER_READ_ROUTES, ...DESIGNER_WRITE_ROUTES],
});

export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, env, ctx);
  },
  scheduled(event, env, ctx) {
    const task = runMetaAdsAutoRules(env).catch(() => ({ ok: false }));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(task);
    return task;
  },
};
