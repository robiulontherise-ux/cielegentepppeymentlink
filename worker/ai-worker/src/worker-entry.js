// Cloudflare entry point: exports the fetch/queue handlers plus the AiCreditObject and
// SocialChatShardObject Durable Objects. `src/index.js` stays free of
// `cloudflare:workers`, so the router and the queue consumer run under plain `node --test`.

import worker, { handleQueue, handleRequest } from './index.js';

export { AiCreditObject } from './credit-object.js';
export { SocialChatShardObject } from './social-chat-shard-object.js';
export { DesignerWorkflow } from './designer-workflow.js';
export { handleQueue, handleRequest };
export default worker;
