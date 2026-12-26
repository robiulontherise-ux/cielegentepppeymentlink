// customer-read-worker — Customer Portal (read) — brand + customer identity -> site_type, Admin-enabled buttons, orders, course access and join_live_class.
//
// Mount: /api/customer/read/*   Storage: KV + checkoutworker Durable Objects (no Neon).
// Shared auth/CORS/CSRF/tenant-isolation helpers: ../../shared/sectionRuntime.js

import { createSectionWorker } from '../../shared/sectionRuntime.js';
import { CUSTOMER_READ_ROUTES } from '../../shared/sectionCustomer.js';

export default createSectionWorker({
  name: 'customer-read-worker',
  section: 'customer',
  mode: 'read',
  mount: '/api/customer/read',
  clientScoped: false,
  routes: CUSTOMER_READ_ROUTES,
});
