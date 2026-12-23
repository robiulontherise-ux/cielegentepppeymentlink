# No-Code Website Builder Workers (KV + R2 Only — No SQL)

Two standalone Cloudflare Workers for the No-Code Website Builder (completely separate from Custom Hostname / Server-Side Tracking):

1. **`worker/middle-worker/`** — Central orchestrator & KV/R2 API (zero SQL, zero Hyperdrive, zero `pg`):
   - Tracks account Worker counts in `BRAND_KV` (`nc:account_counts`).
   - Checks `ACCOUNT_WORKER_LIMIT` (default `400`): once Account 1 hits 400, it automatically deploys new Workers to Account 2 (`CF_ACCOUNT_2_ID` + `CF_ACCOUNT_2_TOKEN`), Account 3, and so on—no code edit required.
   - Deploys/redeploys self-contained HTML+CSS+JS Client Workers via Cloudflare API (`PUT /accounts/{id}/workers/scripts/{name}`).
   - Automates direct Worker routes (`POST /zones/{zone_id}/workers/routes`) and custom domains (`PUT /accounts/{id}/workers/domains`).
   - Exposes `/api/nc/v1/*` so any Client Worker in **any** account reads KV (`posts_index`, single `post:{slug}`, `categories`, `allowed-host`), uploads/serves public R2 links (`SITE_ASSETS`), and purges caches cleanly.

2. **`worker/nocode-client-worker/`** — Standalone No-Code Client Worker template:
   - Pure HTML/CSS/JS (zero build step).
   - Footer **Login** button links directly to the main `authworker` route (`/api/auth/nc/login?brand=<brand_unique_code>&return_to=<origin>/auth/callback`).
   - Exchanges a 60-second single-use code server-to-server at `/api/auth/nc/exchange` and stores the session in an `HttpOnly; Secure` cookie.
   - Caches Middle Worker responses via `caches.default` and supports `/__purge` with a per-worker HMAC secret.
   - Proxies `/admin/api/*` server-side so `WORKER_API_KEY` never reaches the browser.

3. **`worker/middle-worker/authworker-nocode-routes.js`** — Ready-to-wire route module for the main `authworker`:
   - Verifies `brand_unique_code` + `return_to` hostname against `BRAND_KV` (`allowed-host:{hostname}`).
   - Stores OTP & sessions in `AuthVerifyObject` keyed by `nc:${brand_unique_code}:${email}`.

## Deploy steps (no SQL needed)

1. Fill `MAIN_ZONE_ID`, `CF_ACCOUNT_1_ID`, and `ADMIN_EMAILS` in `worker/middle-worker/wrangler.toml`.
2. Add secrets on `nocode-middle-worker`:
   - `JWT_Secret` (same value as `authworker`)
   - `CF_ACCOUNT_1_TOKEN` (Scoped API token: Workers Scripts Edit + Zone Routes Edit)
   - `INTERNAL_AUTH_SECRET` (random 32+ char secret)
3. Deploy `worker/middle-worker/` (`cd worker/middle-worker && npx wrangler deploy`).
4. When Account 1 approaches 400 Workers, add `CF_ACCOUNT_2_ID` variable and `CF_ACCOUNT_2_TOKEN` secret on `nocode-middle-worker`—new sites roll over automatically.
5. Mount `authworker-nocode-routes.js` in `worker/src/index.js` under `/api/auth/nc/` (binding `BRAND_KV`) and redeploy `authworker`.
