// Cloudflare entry point: exports the email + fetch handlers and the two Durable
// Object classes. `src/index.js` stays free of `cloudflare:workers` so the inbox
// router can be unit tested with plain `node --test`.

import worker from './index.js';

// EmailMailbox: legacy per-sender copy (kept bound for historical data).
// EmailInboxObject: the new dashboard inbox (report@ / info@ / support@).
export { EmailMailbox } from './legacy-mailbox.js';
export { EmailInboxObject } from './inbox-object.js';

export default worker;
