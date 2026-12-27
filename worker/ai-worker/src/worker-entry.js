// Cloudflare entry point: exports the fetch/queue handlers plus the AiCreditObject
// Durable Object. `src/index.js` stays free of `cloudflare:workers`, so the router and
// the queue consumer run under plain `node --test`.

import worker, { handleQueue, handleRequest } from './index.js';

export { AiCreditObject } from './credit-object.js';
export { handleQueue, handleRequest };
export default worker;
