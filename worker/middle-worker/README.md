# No-Code Website Builder Workers (KV + R2 only — no SQL)

Three pieces:

1. **`worker/middle-worker/`** — central orchestrator and KV/R2 API (zero SQL, zero Hyperdrive).
2. **`worker/nocode-client-worker/`** — the Client Worker that is generated for every site
   (`src/index.js` is generated from `clientTemplate.js`; never edit it by hand).
3. **`worker/src/nocode-auth/routes.js`** — No-Code login routes mounted in `authworker`.

## Storage layout

| Store | Contents |
|---|---|
| `NC_POOL_STATE_KV` (middle-worker only) | site records, per-account serials/counters, site lists |
| `BRAND_KV` | **posts only**: `posts_index:{brand}` (serial + position/order) and `post:{brand}:{slug}` |
| `SOCIAL_AGENT_WEBSITE_SERVICE_KV` | `hostname` → `{ brand_unique_code, status: "on" \| "off" }` (shared with authworker) |
| `SITE_ASSETS` (R2) | uploaded media |

## Worker pool & rollover

- Account 1 keeps **50 Workers reserved**, so the first No-Code site gets serial **51**, then
  52, 53 … up to **500**.
- When an account's serial range is exhausted, the next configured account is used automatically:
  `CF_ACCOUNT_2_ID` + `CF_ACCOUNT_2_TOKEN`, then `CF_ACCOUNT_3_*`, and so on
  (serials 501–1000, 1001–1500, …).
- Cross-account Worker Routes do not work, so a site's free-subdomain route is created **only**
  in the zone of the account that owns the Worker (`MAIN_ZONE_ID` for Account 1,
  `CF_ACCOUNT_N_ZONE_ID` for the others).
- `used` counters are monotonic: deleting a site never re-issues its serial.
- Account 2/3 need **no** KV/R2/Auth bindings — every Client Worker calls the main
  `MIDDLE_WORKER_URL` and `AUTH_LOGIN_URL` over HTTPS.

## Client Worker (everything is embedded)

Each deployed Client Worker contains, inside its own source:

- the **Login** button (links to the main authworker `/api/auth/nc/login`),
- the **Order Access** button,
- **categories** (add / remove / reorder in the Admin Panel),
- **footer social links** (add / remove / reorder),
- **colour and size settings** — colour pickers + hex inputs, button/text/card sizes and
  border radii, all emitted as validated CSS variables (never raw CSS),
- smooth CSS animations with a `prefers-reduced-motion` escape hatch,
- the Admin Panel that proxies saves to the middle worker, which **redeploys the Client Worker**
  with the new embedded configuration.

Only posts are read from KV at runtime (`/api/nc/v1/posts` → `posts_index:{brand}`), ordered by
serial/`position`, and rendered on the home page and on `/category/:id` pages.

## Middle Worker configuration

`worker/middle-worker/wrangler.toml`:

- `MAIN_ZONE_ID`, `SITE_ROOT_DOMAIN`, `MIDDLE_WORKER_URL`, `AUTH_LOGIN_URL`,
  `SITE_ASSETS_PUBLIC_BASE_URL`, `ALLOWED_ORIGINS`, `ACCOUNT_WORKER_LIMIT` (default `500`),
  `CF_ACCOUNT_1_ID`, `CF_ACCOUNT_2_ID`, optional `CF_ACCOUNT_2_ZONE_ID` /
  `CF_ACCOUNT_2_ROOT_DOMAIN`.
- KV bindings: `BRAND_KV`, `NC_POOL_STATE_KV`, `SOCIAL_AGENT_WEBSITE_SERVICE_KV`.
- R2 binding: `SITE_ASSETS`.

Secrets (Cloudflare Dashboard → Settings → Variables and Secrets):

- `JWT_Secret` — must equal authworker's `JWT_Secret` (≥ 32 chars). It is **never** embedded in a
  Client Worker.
- `CF_ACCOUNT_1_TOKEN` — Workers Scripts Edit + Zone Routes Edit on Account 1.
- `CF_ACCOUNT_2_TOKEN` (optional, same scope on Account 2), then `CF_ACCOUNT_3_TOKEN`, …

There is **no** `INTERNAL_AUTH_SECRET`, no `ADMIN_EMAILS` and no super-admin list: every
endpoint is scoped to the signed-in site owner, and `/__purge` authenticates with the Worker's own
`WORKER_API_KEY`.

## Regenerating the Client Worker template

```bash
node worker/scripts/build-client-template.mjs
```

`worker/test/client-worker-embed.test.js` regenerates the same source in memory and asserts the
checked-in file is byte-identical, so the two can never drift.

## Tests

```bash
cd worker && node --test test/*.test.js
```

Covers: Signup / Password Login / Forgot-Password JWT flows, hostname `on`/`off` gating, worker
embedded Category / Design / Social / Order button, posts serial/position order, and the
51 → 52 → 500 → Account 2 rollover.

## Site types + EdTech course access (new)

`site_type` is chosen in `WebsiteBuilderHub` **before** the Create button unlocks and is validated
in `handleCreateSite` (`ecommerce` | `edtech`). It is stored on `nc:pool:site:{brand}` and deployed
to the Client Worker as the `SITE_TYPE` plain-text binding:

| site_type | `/account` fixed buttons | Public site |
|---|---|---|
| `ecommerce` | Orders, Access | — |
| `edtech` | Orders, Access, Classes, Live Class, Exams, Results | `Products`/`/shop` button |

KV layout (always keyed by `brand_unique_code`, never by hostname):

```
posts_cats:{brand}                       -> ['general', 'classes', ...]
posts_index:{brand}:{category_slug}      -> [{ slug, title, serial, thumb_url, type, price, isHidden, course_id }]
post:{brand}:{category_slug}:{post_slug} -> full post + seoTitle/seoDescription/seoKeywords/og_image/isHidden/course_id
courses_index:{brand}                    -> [course_id, ...]
course:{brand}:{course_id}               -> video (Stream video_uid / R2 url), live_class, exam PDF metadata, telegram slot
access:{brand}:{email}:{course_id}       -> owner-granted course access ({ status: 'active' | 'revoked' })
```

`serial` is admin controlled (max+1 when omitted) and every list is served serial-sorted.
`isHidden: true` posts are removed from the public feed and `/sitemap.xml`, and their page renders
`<meta name="robots" content="noindex, nofollow" />`.

Customer course pages (`/account/course/:course_id`) are gated twice:

1. owner-granted KV access (`access:{brand}:{email}:{course_id}`), or
2. the authworker `NoCodeAuthObject` `access_list` entry — verified by forwarding the customer's
   own JWT to `/api/auth/nc/access` (no new shared secret).


## Custom Hostnames (Cloudflare for SaaS, no Supabase edge)

`POST /api/nc/custom-hostname` (owner JWT + `x-brand-code`) replaces the old Supabase edge
function:

* `action: "create"` → `POST /zones/{zone}/custom_hostnames`
* `action: "verify"` → `GET /zones/{zone}/custom_hostnames?hostname=...`
* `action: "sync_brand"` → KV-only sync (no Cloudflare call)

The result is stored in `SOCIAL_AGENT_WEBSITE_SERVICE_KV`:
`hostname -> { hostname, brand_unique_code, status: "on", custom_hostname_id, hostname_status, ssl_status, origin: "cname.socialagent.site" }`.
Env: `CUSTOM_HOSTNAME_ORIGIN`, optional `CF_CUSTOM_HOSTNAME_ZONE_ID` (defaults to
`MAIN_ZONE_ID`) and the secret `CF_CUSTOM_HOSTNAME_TOKEN` (falls back to `CF_ACCOUNT_1_TOKEN`).

## EdTech media (signed Teacher Join Link + Auto-Record)

| Route | Purpose |
|---|---|
| `POST /api/nc/v1/admin/live/teacher-link` | Signed `host` / `speaker` (max 20) / `listener` link |
| `GET /api/nc/v1/live/join?token=` | Verifies the link, returns role + listener queue position |
| `POST /api/nc/v1/internal/edtech/room-event` | RealtimeKit `joined` / `left` / `ping` (HMAC) |
| `POST /api/nc/v1/internal/edtech/recording` | `recording.statusUpdate` → R2 URL → serial lesson (HMAC) |

* `speaker` is capped at **20 active speakers**; the 21st is downgraded to a queued listener.
* Listeners have an **unlimited FIFO queue** (`listenerQueuePosition`).
* A participant stays active while the client sends the **30-second ping**
  (`ROOM_PING_WINDOW_MS = 60s`, so two pings).
* `status: finished | ready` appends an `auto_recorded: true` video lesson to the course
  (`edtech_room:{brand}:{course_id}` keeps presence).
* `worker/docs/platform-pricing.seed.json` contains the 50% margin media rates
  (Storage ৳1.25/min, View ৳0.25/min, Live A/V ৳0.50/min, Audio ৳0.125/min,
  Broadcast ৳0.25/min, Auto-Record A/V ৳2.50/min).

## Inventory automation

* `post` records carry `stock` (`-1` = unlimited), `stock_auto_decrement`,
  `stock_block_when_zero`, `stock_blocked`.
* `POST /api/nc/v1/admin/inventory/stock` is the manual stock click.
* `POST /api/nc/v1/internal/inventory/order-paid` (HMAC) is the automation hook:
  `{ brand_unique_code, order_id, items: [{ slug, category?, qty }], ts, signature }`.
  It decrements the stock and sets `stock_blocked` at zero, so the same flags power both
  the manual and automatic paths.

## KV secret mirror

On the first login and on `POST /api/auth/client/secret/regenerate`, authworker writes
`client:{client_id}:secret` + `client:{client_id}:contact` to
`SOCIAL_AGENT_WEBSITE_SERVICE_KV`. `ClientMfsObject` reads the same key as a fallback, so
the Android forwarder never starts with a stale `hmac_secret`.

MCQ / AI exam checking is **not implemented** yet: see `worker/docs/EDTECH_EXAM_PLAN.md`.
