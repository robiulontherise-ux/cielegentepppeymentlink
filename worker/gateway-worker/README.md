# gatewayworker (`worker/gateway-worker`)

Single entry point for `socialagent.site`, `www.socialagent.site` and every Custom Website
host. Deploy with:

```bash
cd worker/gateway-worker && npx wrangler deploy --keep-vars
```

## Routing (exactly these rules)

| Host | Request | Destination |
|---|---|---|
| `socialagent.site`, `www.socialagent.site` | `/api/auth` or `/api/auth/*` | `env.AUTH_WORKER.fetch(request)` — nothing else goes here |
| same | bot user agent (`Googlebot`, `bingbot`, social previews, …) | `env.SEO_WORKER.fetch(request)` |
| same | everyone else (logged in or not) | `https://mainbdsed.pages.dev` (production Pages project) |
| Custom Website host (via fallback origin) | `/api/capi/tracker.js` | external tracker script served by this Worker |
| same | `/api/capi/ping` | local handler → 204 + 6 CAPI channels in `ctx.waitUntil` |
| same | bot user agent | **raw** client origin server (Yoast / SEO plugin output untouched) |
| same | normal visitor | reverse proxy + cache + `TimeTrackerInjector` |

`AUTH_WORKER` and `SEO_WORKER` are **never** called for a Custom Website host — not for
`/api/auth/*`, not for bots.

The old No-Code `pages.dev/src/mysite/index.html` proxy and the `isNoCodeSite` auth/SEO
branches are removed; No-Code sites are served by their own Client Worker.

## Routes

`wrangler.toml` declares only:

```
socialagent.site/*
www.socialagent.site/*
```

No dev subdomains and no extra wildcards. Custom domains do **not** get a route here:
`cname.socialagent.site` is a **Custom Domain + Fallback Origin** (Cloudflare for SaaS) in
the dashboard, so every customer hostname arrives at this Worker with its own hostname in
`request.url`.

## KV record (`SOCIAL_AGENT_WEBSITE_SERVICE_KV`, id `01699c50a3a441f5bed029bc009cfe80`)

Key = hostname (or `brand:<brand_unique_code>` for direct lookups), value = JSON:

```json
{
  "hostname": "shop.example.com",
  "brand_unique_code": "12-000012",
  "status": "on",
  "origin_url": "https://origin.example.net",
  "site_url": "https://shop.example.com",
  "capi": {
    "meta": { "pixel_id": "…", "access_token": "…" },
    "ga4": { "measurement_id": "G-…", "api_secret": "…" },
    "tiktok": { "pixel_code": "…", "access_token": "…" },
    "x": { "pixel_id": "…", "access_token": "…" },
    "linkedin": { "conversion_id": "…", "access_token": "…" },
    "pinterest": { "ad_account_id": "…", "access_token": "…" }
  }
}
```

* unregistered hostname → `503 Service Suspended`
* `status: "off"` → `403 Service Suspended`
* `origin_url` must differ from the public hostname (otherwise `502 Origin Not Configured`,
  which prevents a proxy loop through the fallback origin).

## `POST /api/internal/sync-cache`

Replaces the old hardcoded `SUPABASE_URL` / `SUPABASE_ANON_KEY` call. The caller must send
authworker's session JWT (`Authorization: Bearer …` or the `session` cookie); it is verified
with the same `JWT_Secret` (HS256, issuer `social-agent`). No SQL, no Neon, no Supabase.

```json
{ "entries": [ { "hostname": "shop.example.com", "brand_unique_code": "12-000012", "status": "on", "origin_url": "https://origin.example.net" } ] }
```

`{ "delete": true }` (or `"action": "delete"`) removes a record. Max 200 entries per call.

## Dashboard bindings to create

| Binding | Type | Value |
|---|---|---|
| `SOCIAL_AGENT_WEBSITE_SERVICE_KV` | KV namespace | `01699c50a3a441f5bed029bc009cfe80` (already in `wrangler.toml`) |
| `AUTH_WORKER` | Service binding | `authworker` (already in `wrangler.toml`) |
| `SEO_WORKER` | Service binding | `seoworker` (already in `wrangler.toml`) |
| `JWT_Secret` | Secret | same value as `authworker`'s `JWT_Secret` (≥ 32 chars) |

Service bindings are declared in `wrangler.toml` on purpose: `wrangler deploy` replaces the
binding list, so dashboard-only bindings would vanish on the next deploy.

## Notes

* HTML is cached for `GATEWAY_HTML_CACHE_TTL` seconds (default 30) only when the request has
  no `Cookie`/`Authorization`/`Range` and the origin response is cacheable; the state is
  exposed as `x-gateway-cache: HIT|MISS`.
* `TimeTrackerInjector` appends `<script src="/api/capi/tracker.js" data-site="…" defer>`
  before `</body>` (external script, no inline JS). If a customer CSP blocks it, allow
  `'self'` in `script-src`.
* CAPI secrets live only in the KV record; nothing is logged and the ping response carries
  status codes only.
