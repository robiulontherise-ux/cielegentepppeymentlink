// pay-write-worker — Pay Section (write) — create/update/delete/toggle + invoice status/cancel/verify (KV + checkoutworker DOs).
//
// Mount: /api/pay/write/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { PAY_WRITE_ROUTES } from '../../shared/sectionPay.js';

export default createSectionWorker({
  name: 'pay-write-worker',
  section: 'pay',
  mode: 'write',
  mount: '/api/pay/write',
  routes: PAY_WRITE_ROUTES,
});
