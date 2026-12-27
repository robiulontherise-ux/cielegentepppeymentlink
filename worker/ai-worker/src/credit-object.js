// AiCreditObject — the Durable Object wrapper around the pure credit core.
// `src/index.js` never imports `cloudflare:workers`, so the router stays unit-testable.

import { DurableObject } from 'cloudflare:workers';
import { handleCreditOp } from './credit-core.js';

export class AiCreditObject extends DurableObject {
  async fetch(request) {
    const url = new URL(request.url);
    let payload = {};
    if (String(request.method || 'GET').toUpperCase() === 'POST') {
      payload = await request.json().catch(() => ({}));
    }
    const brandCode = String(url.searchParams.get('brand') || payload?.brand_unique_code || '').trim();
    const result = await handleCreditOp(this.ctx.storage, url.pathname, payload || {}, brandCode);
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    });
  }
}

export default AiCreditObject;
