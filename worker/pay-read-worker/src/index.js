// pay-read-worker — Pay Section (read) — payment numbers/gateways + live MFS counters, payment links, invoices, courier, notifications, Full COD, Digital Telegram.
//
// Mount: /api/pay/read/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { PAY_READ_ROUTES } from '../../shared/sectionPay.js';

export default createSectionWorker({
  name: 'pay-read-worker',
  section: 'pay',
  mode: 'read',
  mount: '/api/pay/read',
  routes: PAY_READ_ROUTES,
});
