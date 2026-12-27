// Cloudflare entry point: the email + fetch handlers plus the read-only payment-mail
// Durable Object. `src/index.js` keeps no `cloudflare:workers` import, so the
// verification logic stays unit-testable with plain `node --test`.

import worker from './index.js';

// RizonPaymentMailObject: read-only log for the Super Admin "Rizon Payment Mail" tab.
export { RizonPaymentMailObject } from './payment-mail-object.js';

export default worker;
