// Cloudflare entry point: exports the fetch handler plus the two Durable Object
// classes. `src/index.js` stays free of `cloudflare:workers` so the router can be
// unit tested with plain `node --test`.

import worker from './index.js';

// ReportIndexObject: single index (invoice_id -> shard, brand counters, pause state).
// ReportShardObject: report-shard-1 .. report-shard-N (full report bodies).
export { ReportIndexObject } from './report-index-object.js';
export { ReportShardObject } from './report-shard-object.js';
export default worker;
