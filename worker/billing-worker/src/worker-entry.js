// Cloudflare entry point: the default fetch handler plus the Durable Object class.
// `src/index.js` stays importable in `node --test` (no `cloudflare:workers` import).
import worker, { handleRequest } from './index.js';
import { handleBillingNotifyQueue } from './notify-queue.js';

export { ClientBillingObject } from './client-billing-object.js';
export { handleRequest };

export default {
  fetch(request, env, ctx) {
    return worker.fetch(request, env, ctx);
  },
  // `billing-notify-queue` consumer — the platform billing activation receipt
  // (billing@socialagent.site HTML + Telegram). Failed jobs land in `notify-dlq`.
  queue(batch, env) {
    return handleBillingNotifyQueue(batch, env);
  },
};
