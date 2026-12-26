# Social Agent Auth Worker (`authworker`)

This directory contains the server-side authentication service for the payment-link frontend. The browser calls:

- `POST /api/auth/request-code` — sends a 6-digit OTP email with a `Verify Code:` prefix (`intent: "signup"` or `"reset"`) using Cloudflare Email Service (`env.EMAIL.send()`). On `signup`, returns `409` (`ACCOUNT_EXISTS`) if the email already has an account. On `reset`, returns `{ ok: true }` generically if no account exists to avoid disclosing registered emails.
- `POST /api/auth/verify-code` — checks the hashed OTP (constant-time comparison, max 5 attempts, intent-bound). On `signup` or `reset`, returns a short-lived `setupToken` scoped to that purpose.
- `POST /api/auth/set-password` — requires a valid `setupToken` matching `intent`, verifies `password` and `confirmPassword` match (minimum 8 characters), hashes the password with PBKDF2-SHA256 in the per-user Durable Object, revokes prior sessions on password reset, and issues a cryptographically signed HS256 JWT.
- `POST /api/auth/login` — verifies email and password against the PBKDF2-SHA256 hash in the Durable Object (with constant-time comparison and failed-attempt cooldown) and issues a cryptographically signed HS256 JWT.
- `GET /api/auth/me` — verifies the HS256 JWT signature, claims, and active `jti` entry in the Durable Object on page refresh.
- `POST /api/auth/logout` — revokes the current JWT `jti` in the Durable Object and clears the session cookie.

### No-Code (white-label site) login — `/api/auth/nc/*`

Mounted from `src/nocode-auth/routes.js` before the global `ALLOWED_ORIGINS` gate, so browser
navigations and Client-Worker server-to-server calls are not blocked. The mother-site
`/api/auth/*` flow and `AuthVerifyObject` are untouched.

Hostname verification reads **only** `SOCIAL_AGENT_WEBSITE_SERVICE_KV`
(key = hostname, value = `{ "brand_unique_code": "...", "status": "on" | "off" }`):

- hostname must exist in the KV,
- `brand_unique_code` must match the `brand` query/body value,
- `status === "off"` blocks every login entry point.

That KV never stores customer passwords, sessions or account counters.

| Route | Purpose |
|---|---|
| `GET /api/auth/nc/login?brand=&return_to=` | Hosted login page with **Sign In / Sign Up / Forgot Password** tabs |
| `POST /api/auth/nc/signup/request-code` | Sends the HTML OTP card; `409` (`Login করুন`) when the account already exists |
| `POST /api/auth/nc/signup/verify-code` | Verifies the OTP and returns a short-lived `setupToken` |
| `POST /api/auth/nc/signup/set-password` | Saves the PBKDF2 password and returns a 60-second one-time `redirect_url` |
| `POST /api/auth/nc/login` | Password login with lockout (8 failures → 10 minute lock) |
| `POST /api/auth/nc/password/forgot` | Sends a reset OTP (generic success, no email enumeration) |
| `POST /api/auth/nc/password/verify-code` | Verifies the reset OTP and returns a `setupToken` |
| `POST /api/auth/nc/password/reset` | New password, revokes **all** sessions, returns a one-time `redirect_url` |
| `POST /api/auth/nc/exchange` | Called server-to-server by the Client Worker `/auth/callback`; swaps the one-time code for a 30-day HS256 JWT |
| `POST /api/auth/nc/orders/record` | Called server-to-server by checkoutworker after a paid invoice; forwards the customer's own JWT and upserts `orders_list` (+ `access_list` for `course_id`) |
| `GET /api/auth/nc/host-status?brand=&host=` | Hostname/brand/status probe |

Customer accounts live in the dedicated **`NOCODE_AUTH_OBJECT`** SQLite Durable Object
(`src/nocode-auth/object.js`), keyed `${brand_unique_code}:${email}` so the same email can own
separate accounts on different No-Code brands. Raw OTPs, setup tokens and passwords are never
stored — only SHA-256 hashes and PBKDF2 password hashes.


### Mother-client identity — `hmac_secret` (dashboard / Android app)

| Route | Purpose |
|---|---|
| `GET /api/auth/client/secret` | Authenticated read of the caller's own `hmac_secret` (`{ ok, hmac_secret, has_secret, updated_at, telegram_chat_id }`) |
| `POST /api/auth/client/secret/regenerate` | Rotates the secret in **Neon first, then the Durable Object** and returns the new `hmac_secret` |

- The secret is generated with Web Crypto inside the Worker on the **first** login/signup only:
  `whsec_` + 64 lowercase hex characters (32 random bytes).
- On that first login the Worker writes `hmac_secret` (plus `telegram_chat_id` for a Telegram
  login) to `public.profiles` in Neon and caches both in the client's Durable Object.
- **Every later login is served from the Durable Object — Neon is not called.**
- A Neon outage never blocks a login that already has a `profileId`: the secret stays in the
  Durable Object and the sync is retried on the next login. A regenerate fails with `503`
  and leaves the old secret in place if Neon rejects the write.
- The same secret (plus `telegram_chat_id` / email) is mirrored to
  `SOCIAL_AGENT_WEBSITE_SERVICE_KV` as `client:{client_id}:secret` and
  `client:{client_id}:contact` on the first login **and** on regenerate. `ClientMfsObject`
  (checkoutworker) reads the same key as a fallback, so the Android forwarder never starts
  with a stale `hmac_secret`.


### App Bootstrap + Android devices — `/api/app/*`

Every route requires the dashboard JWT (cookie or `Authorization: Bearer`); without it the
answer is `401`. A request for another client's brand/device is `403`, and the caller's own
`hmac_secret` is only ever returned to its owner (never logged).

| Route | Purpose |
|---|---|
| `GET /api/app/bootstrap` | `{ ok, brands:[{id,name,brand_unique_code}], devices:[{brand_id,device_id,country,online,last_heartbeat_at,numbers}], sms_rules, message_code, message }`. `message_code` is `no_brand` (no Brand yet) or `no_device` (Brand exists, no device yet), otherwise `ok`. |
| `GET /api/app/devices?brand_id=` | Devices of one brand (max **2**), Neon `sms_forwarder_settings` + live `ClientMfsObject` heartbeat |
| `POST /api/app/devices` | `{ brand_id, device_id, country = 'Bangladesh' }` → `ClientMfsObject` register (2/brand enforced) + the country rule copied into Neon `sms_forwarder_settings` / `device_status` + the per-client `hmac_secret` ensured |
| `DELETE /api/app/devices/:device_id?brand_id=` | Deactivate (DO device removed, Neon `is_active = false`) |
| `GET /api/app/device-config?brand_id=&device_id=` | `{ device_id, brand_id, country, sender_number, text_filter, headers, json_payload_template, webhook_url, ws_url, heartbeat_ws_url, hmac_secret }` |

- The authworker → checkoutworker hop uses the `CHECKOUT_WORKER` service binding and is
  HMAC-signed with the shared `HMAC_SECRET`
  (`mfs-device|<action>|<client_id>|<brand_id>|<device_id>|<ts>`, see
  `worker/shared/mfsDevice.js`). No new secret is introduced.
- `GET /api/auth/client/secret` is unchanged and additionally returns `brands_count`,
  `devices_count` and `sms_rules` (additive, never a secret).
- Country rules live in `SOCIAL_AGENT_WEBSITE_SERVICE_KV` key `platform:sms-rules`
  (`worker/shared/smsRules.js`) and are edited from the Super Admin panel
  (`GET/PUT /api/access/sms-rules`, Super Admin or `pricing.edit`).
- Neon side: run `worker/migrations/0005_sms_rules_and_devices.sql` (add-only; the rule row
  keeps `anon_key = ''` and `hmac_secret = NULL`).


### Telegram Login — `/api/auth/telegram/*`

Follows the public `robiulontherise-ux/mecopay` reference (`docs/telegram-login-flow.md`,
`cloudflare/authworker/telegram-login-routes.js`). Mounted **before** the global origin gate
because the webhook is a server-to-server POST without an `Origin` header.

| Route | Purpose |
|---|---|
| `POST /api/auth/telegram/request-link` | Signed HttpOnly `__Host-sa_tg_flow` cookie + 5-minute challenge in the Durable Object; returns `login_url` (`https://t.me/<bot>?start=<one-time token>`) |
| `POST /api/auth/telegram/webhook` | Verifies `X-Telegram-Bot-Api-Secret-Token`, consumes the one-time start token and stores `telegram_chat_id` on the challenge |
| `POST /api/auth/telegram/verify` | User clicks "Verify and sign in": `pending` until confirmed, then the challenge is consumed once and a normal HS256 JWT is issued |

- **No polling / no WebSocket**: the browser asks only when the user presses the button.
- Limits: **2 links per 5 minutes per cookie** and **10 requests per 5 minutes per IP**.
- A new link cancels the previous active challenge for that cookie.
- Telegram has no verified email, so the identity gets the synthetic address
  `telegram-<id>@users.invalid` and is **never auto-merged** with an email account.
- The challenge/rate-limit storage reuses `AUTH_VERIFY_OBJECT` through a dedicated
  `telegram-login-flow` instance (no extra binding or DO migration).

## Service-alert Telegram ("Connect Telegram for Service Alert")

Profile → Brand shows the connected account (`Connected: @username` / `Not connected`) with
the note **"এমন Telegram অ্যাকাউন্ট কানেক্ট করুন যেটা সবসময় আপনার সাথে থাকে।"**.
This uses a **separate Alert Bot** (`TELEGRAM_ALERT_BOT_TOKEN` /
`TELEGRAM_ALERT_BOT_USERNAME`), never the login bot.

| Route | Purpose |
|---|---|
| `POST /api/alerts/telegram/connect-link` | JWT required. Returns a 5-minute one-time `https://t.me/<ALERT_BOT_USERNAME>?start=link_<token>` |
| `POST /api/alerts/telegram/webhook` | Verifies `X-Telegram-Bot-Api-Secret-Token`, reads the real numeric `message.chat.id` + `@username`, consumes the token once and saves `alert_telegram_chat_id` in the client's DO **and** KV `client:{client_id}:contact` |
| `GET /api/alerts/telegram/status` | JWT required. `Connected: @username` / `Not connected` + the effective alert tier |

Strict 3-tier delivery priority (`worker/shared/alertTarget.js`) for billing 7d/3d/1d expiry,
low-stock and order alerts:

1. `alert_telegram_chat_id` — the account connected above;
2. `telegram_chat_id` — the Telegram **login** chat id;
3. `email` — the account email address.

`ALERT_TELEGRAM_CHAT_ID` is **only** an optional platform-owner fallback, used after all three
tiers are absent. One-time tokens live in `AUTH_VERIFY_OBJECT` (`telegram-alert-flow`), so no
extra binding or DO migration is required. A new login mirror never wipes
`alert_telegram_chat_id`.


### Durable Object key rules

| Account | Key |
|---|---|
| Mother client (email) | `email:<email>` |
| Mother client (Telegram) | `tg:<chat_id>` |
| No-Code customer (email) | `<brand_unique_code>:email:<email>` |
| No-Code customer (Telegram) | `<brand_unique_code>:tg:<chat_id>` |

Accounts created before these prefixed keys keep their legacy object (`<email>` /
`<brand_unique_code>:<email>`) so no session, OTP, order or access entry is lost; every new
account uses the canonical key above.

### Secret isolation

`JWT_Secret` and the global `HMAC_SECRET` never reach a browser, Neon, the Android app or a
No-Code Client Worker. Only the caller's own per-account `hmac_secret` is returned by
`/api/auth/client/secret`. The No-Code customer path never calls Neon at all: login, orders,
access and invoice state live 100% in the customer's single permanent `NOCODE_AUTH_OBJECT`.

### Neon columns

Run `migrations/0003_profiles_client_identity.sql` once:

```sql
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS hmac_secret text,
  ADD COLUMN IF NOT EXISTS telegram_chat_id text;
```

### Telegram env vars (`authworker`)

| Name | Type | Purpose |
|---|---|---|
| `TELEGRAM_AUTH_BOT_TOKEN` | Secret | Auth bot token (t.me deep link + `sendMessage`) |
| `TELEGRAM_AUTH_BOT_USERNAME` | Var/Secret | Bot username without `@` |
| `TELEGRAM_WEBHOOK_SECRET` | Secret | `secret_token` registered with `setWebhook` |

The EdTech group bot used by checkoutworker is a **different** secret
(`TELEGRAM_GROUP_BOT_TOKEN`) and is never shared with the auth bot.

Each normalized email address maps to one `AuthVerifyObject` Durable Object via the `AUTH_VERIFY_OBJECT` binding (`env.AUTH_VERIFY_OBJECT.idFromName('email:<email>')`). The object stores the verified email state, short-lived hashed OTP, short-lived hashed password-setup token, PBKDF2 password hash/salt, failed-login cooldown state, and active JWT `jti` hashes for server-side revocation. Raw OTPs, raw setup tokens, and raw passwords are never stored.

JWTs use symmetric **HS256** (`crypto.subtle` HMAC-SHA256). There is **no separate public key**: the same `JWT_Secret` inside the Worker both signs and verifies tokens.

## Live Cloudflare Dashboard Settings (`authworker`)

- **Variable**: `EMAIL_FROM` = `auth@socialagent.site`
- **Secret**: `JWT_Secret` (Type: Secret)
- **Durable Object Binding**: `AUTH_VERIFY_OBJECT` -> `authworker_AuthVerifyObject` (`AuthVerifyObject`)
- **Email Service Binding**: `EMAIL`

> Note: On the Cloudflare Free plan, `env.EMAIL.send()` can only deliver to verified destination addresses on the account. If sending fails, the Worker clears the temporary OTP and returns `503`.

## Generating `JWT_Secret` (Windows PowerShell)

PowerShell 7+:

```powershell
[Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
```

Windows PowerShell 5.1:

```powershell
$bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); [Convert]::ToBase64String($bytes)
```

Save the generated value as a Worker secret (never commit it to Git):

```powershell
npx wrangler secret put JWT_Secret
```

The frontend expects this Worker to be mounted behind the same origin so that `/api/auth/*` requests work without exposing a cross-origin auth endpoint.
