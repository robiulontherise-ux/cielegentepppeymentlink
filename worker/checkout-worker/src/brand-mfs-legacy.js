// Deprecated placeholder for the retired `BrandMfsObject`.
//
// Personal MFS state moved to `ClientMfsObject` (keyed by `client_id`). This class is
// kept exported ONLY so the historical `v1` Durable Object migration in wrangler.toml
// stays valid; no binding references it and it never receives traffic.

import { DurableObject } from 'cloudflare:workers';

export class BrandMfsObject extends DurableObject {}

export default BrandMfsObject;
