// Cloudflare entry point: the fetch handler + the single InfluencerChatObject.
// `src/index.js` stays free of `cloudflare:workers` so the router tests keep running
// under plain `node --test`.

import worker, { handleRequest } from './index.js';

export { handleRequest };
export { InfluencerChatObject } from './influencer-chat-object.js';
export default worker;
