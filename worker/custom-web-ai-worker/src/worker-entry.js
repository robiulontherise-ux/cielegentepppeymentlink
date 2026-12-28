// Cloudflare entry point: the fetch handler + the GuestWebChatShardObject Durable
// Object. `src/index.js` stays free of `cloudflare:workers`, so the router keeps
// running under plain `node --test`.
import worker from './index.js';

export { GuestWebChatShardObject } from './guest-web-chat-object.js';

export default worker;
