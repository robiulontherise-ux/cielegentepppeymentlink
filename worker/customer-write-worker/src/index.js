// customer-write-worker — Customer Portal (write) — pending order + 15-minute auto-cancel alarm, manual Cancel, course access claim.
//
// Mount: /api/customer/write/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { CUSTOMER_WRITE_ROUTES } from '../../shared/sectionCustomer.js';

export default createSectionWorker({
  name: 'customer-write-worker',
  section: 'customer',
  mode: 'write',
  mount: '/api/customer/write',
  clientScoped: false,
  routes: CUSTOMER_WRITE_ROUTES,
});
