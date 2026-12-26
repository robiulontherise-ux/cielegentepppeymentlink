// my-read-worker — My Section (read) — profile preferences, dashboard summary, brand/device overview, webhook/alert settings.
//
// Mount: /api/my/read/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { MY_READ_ROUTES } from '../../shared/sectionMy.js';

export default createSectionWorker({
  name: 'my-read-worker',
  section: 'my',
  mode: 'read',
  mount: '/api/my/read',
  routes: MY_READ_ROUTES,
});
