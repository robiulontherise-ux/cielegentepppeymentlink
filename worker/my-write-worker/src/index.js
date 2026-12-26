// my-write-worker — My Section (write) — profile preferences, webhook/alert toggles, service ON/OFF state.
//
// Mount: /api/my/write/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { MY_WRITE_ROUTES } from '../../shared/sectionMy.js';

export default createSectionWorker({
  name: 'my-write-worker',
  section: 'my',
  mode: 'write',
  mount: '/api/my/write',
  routes: MY_WRITE_ROUTES,
});
