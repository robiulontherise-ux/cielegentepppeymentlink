// Cloudflare entry point: the default fetch handler plus the Durable Object class.
// `src/index.js` stays importable in `node --test` (no `cloudflare:workers` import).
import worker, { handleRequest } from './index.js';

export { ClientBillingObject } from './client-billing-object.js';
export { handleRequest };

export default worker;
