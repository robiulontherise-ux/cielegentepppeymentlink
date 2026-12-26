// Cloudflare entry point: exports the fetch handler plus the Durable Object classes.
// `src/index.js` stays free of `cloudflare:workers` so the router can be unit tested
// with plain `node --test`.

import worker from './index.js';

// BrandInvoiceObject: one per brand_unique_code (dashboard invoice list + 15m/24h expiry).
// ClientMfsObject:   one per client_id (Android SMS forwarder + Personal MFS matching).
// InvoiceStoreObject / InventoryStoreObject: the per-client auto-sharded stores
//   (`invoice_store_1`, `invoice_store_2`, ... / `inventory_store_1`, ...) plus the
//   Hibernatable WebSocket live channel (`/ws/live`).
// CustomerStateObject: one per `${brand_id}:${identity}` (No-Code customer orders,
//   the 15-minute auto-cancel alarm and the course access list).
// BrandMfsObject:    retired placeholder kept only for the historical v1 DO migration.
export { BrandInvoiceObject } from './brand-invoice-object.js';
export { ClientMfsObject } from './client-mfs-object.js';
export { InvoiceStoreObject, InventoryStoreObject } from './shard-store-object.js';
export { CustomerStateObject } from './customer-state-object.js';
export { BrandMfsObject } from './brand-mfs-legacy.js';
export default worker;
