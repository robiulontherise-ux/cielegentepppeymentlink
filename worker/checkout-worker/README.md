# checkoutworker (`worker/checkout-worker`)

Hosted 3-step checkout on **`checkout.socialagent.site`**. Deploy with:

```bash
cd worker/checkout-worker && npx wrangler deploy --keep-vars
```

## Flow (decided ONLY by the first URL segment — never the hostname)

| Path | Step |
|---|---|
| `/pay/:brand_unique_code/:link_id?sig=&ts=&ref=` | **Step 1** — paylink info form |
| `/web/:brand_unique_code/:invoice_no?sig=&ts=` | **Step 2** — summary + Report + badge + Continue |
| `/social/:brand_unique_code/:order_id?sig=&ts=` | **Step 2** — same page, no login |
| `/web` or `/social` `?step=gateways` | **Step 3** — enabled gateways (refresh-safe) |

* Every link is verified with `worker/shared/checkoutSignature.js`:
  `pay|web|social|{brand}|{record_id}|{payable_amount}|{ts}` → HMAC-SHA256 lowercase hex.
  A bad/missing signature answers **403** (`x-checkout-error: invalid_signature`).
* `brand.status === "off"` answers **403 Service Suspended**.
* `X-Frame-Options` is **never** sent; `Content-Security-Policy: frame-ancestors *` allows
  embedding from any merchant site (success, 400, 403, 404 and 405 share the header set).

### Step 1 (`/pay/...`)

* `paylink.require_login === true` and no customer session → the login-required page
  redirects to `AUTH_LOGIN_URL` (`socialagent.site/api/auth/nc/login`) with
  `return_to=https://{brand_hostname}/auth/callback?next={this pay URL}`. The Client
  Worker `/auth/callback` redirects back with `#ct=<JWT>`; Step 1 stores it in
  `sessionStorage`, strips the fragment and sends it as `customer_token`.
* The custom `fields[]` form (text / email / tel / number / textarea / select) is rendered
  with `escapeHtml`; `?ref=` is kept in a hidden input **and** in the embedded JSON so the
  Custom Website dashboard can map the order.
* **Checkout** → `POST /api/invoices` → `invoice_no` (`status: "pending"`) is created,
  signed for `web` + `social`, stored in KV and registered with `BrandMfsObject`, then the
  browser is redirected to Step 2.

### Step 2 (summary)

* First load embeds a safe JSON blob (`#sa-checkout-data`):
  `invoice`, `brand.badge_enabled`, `active_gateways`, `personal_mfs.online`.
* **Continue** performs **zero** API/KV calls: it reveals the embedded gateway list and
  sets `?step=gateways` with `history.replaceState` — F5 on any step keeps the view.
* **Green Verified Badge**: scalloped circular seal SVG in `#10b981` with a white tick and
  the text **“Secured by Social Agent”**, shown only when
  `brand:{brand_unique_code}.badge_enabled === true`.
* **Report** opens a mailto panel for the invoice; the Info form and Report button stay.

### Step 3 (`?step=gateways`)

Only enabled gateways are rendered: `Personal MFS` (`/assets/mfs/*`),
`Local Merchant` (`/assets/mfs/*`), `International` (`/assets/international/*`).
Personal MFS is disabled + “Offline” unless the forwarder heartbeat is < 90 s old.

## API

| Method | Path | Auth |
|---|---|---|
| `POST` | `/api/paylinks/create` | `JWT_Secret` (Bearer / `nc_session` cookie) |
| `POST` | `/api/invoices` | paylink signature (+ customer JWT when `require_login`) |
| `GET` | `/api/invoice/:brand/:invoice_no?sig&ts` | link signature |
| `GET` | `/api/session` | customer JWT |
| `GET` | `/api/mfs/status?brand=` | public |
| `GET` | `/api/mfs/ws?brand=&token=` | forwarder token (WebSocket upgrade) |
| `POST` | `/api/mfs/token` | brand JWT (rotates the forwarder token) |
| `POST` | `/api/sms-forwarder` | `x-sa-signature`/`x-sa-timestamp` (`sms` channel) **or** forwarder token |
| `GET` | `/internal/mfs/status?client_id=&brand_id=&device_id=` | authworker device heartbeat status (HMAC `mfs-device|status|...`) |
| `POST` | `/internal/mfs/device` | authworker register / deactivate a device in `ClientMfsObject` (HMAC `mfs-device|<action>|...`) |

### `POST /api/paylinks/create`

```json
{
  "title": "Premium course",
  "description": "Lifetime access",
  "image_url": "https://example.com/image.png",
  "payable_amount": 1200,
  "currency": "BDT",
  "product_type": "digital",
  "fields": [{ "name": "student_id", "label": "Student ID", "type": "text", "required": true }],
  "require_login": true,
  "webhook_url": "https://merchant.example/webhook",
  "success_url": "https://merchant.example/thanks",
  "telegram_chat_id": "-1001234567890",
  "drive_url": "https://drive.google.com/file/demo"
}
```

`require_login` is a **boolean**: `true` forces No-Code login, `false` pays without login.
The response contains `pay_url` = `/pay/{brand}/{link_id}?sig=…&ts=…` (signed with
`HMAC_SECRET`), stored at `paylink:{brand}:{link_id}` in `BRAND_KV`.

## BrandInvoiceObject (Durable Object, key = `brand_unique_code`)

* Every invoice created by `/pay`, `/web`, `/social` or apiworker is mirrored here as a
  secret-free summary (`invoice_no`, status, amounts, customer contact, verify mode,
  timestamps — never the customer JWT, webhook URL or forwarder token).
* `GET /api/brand-invoices?brand=<code>` (`JWT_Secret` verified, owner scoped) lists them
  for the merchant dashboard.
* `alarm()` expires unpaid `pending` invoices: **15 minutes**, or **24 hours** when
  `verify_trx_id === true`. Expiry deletes the summary and flips the BRAND_KV invoice to
  `expired`.
* `markPaid()` flips the summary to `paid` immediately (even inside the first minute) and
  pushes the order to the customer's `NoCodeAuthObject` (`orders_list` / `access_list`)
  through `AUTH_WORKER`, forwarding the customer's own JWT.

## ClientMfsObject (Durable Object, key = `client_id`)

Replaces the old per-brand `BrandMfsObject`.

* Limits: **max 2 devices per brand**, **max 2 MFS numbers per device**, and a
  `daily_limit` / `monthly_limit` per number that resets automatically when the UTC
  date / month changes.
* Heartbeat per `(brand_id, device_id)`: ONLINE while younger than **90 s**.
* Every SMS / heartbeat / register frame is HMAC-SHA256 verified with the **client's own
  `hmac_secret`** (`whsec_…` issued by authworker on first login, cached inside the DO via
  `AUTH_WORKER`). A wrong signature or a timestamp older than 5 minutes is rejected.
  Signing text (pipe separated, `timestamp` in ms):
  - `heartbeat|client|brand|device|ts`
  - `sms|client|brand|device|ts|provider|sender_phone|amount|trx_id`
  - `register|client|brand|device|ts|number:provider:daily:monthly,…`
* Matching:
  - `verify_phone` (10-minute live window): `(brand_id, provider, sender_phone,
    amount >= payable_amount)`; the tuple is locked for 10 minutes so two identical
    invoices can never race for the same SMS → instant `Paid!`.
  - `verify_trx_id` (24-hour window): unmatched SMS are buffered for 24 hours and a
    single TrxID + `amount >= payable_amount` match marks the invoice paid (an SMS that
    arrives before the invoice still pays it).
* Routes: `GET /ws/mfs?client_id=&brand_id=&device_id=&token=<dashboard JWT>`,
  `POST /api/sms-forwarder` (signed HTTP backup), `GET /api/mfs/status?client_id=&brand_id=`,
  `GET /ws/checkout/:invoice_no` (customer listens for `{ message: "Paid!" }`).
* `POST /api/mfs/token` is retired (`410 mfs_token_retired`).

## Paid fulfillment (exactly once per invoice)

1. **No-Code hook** (`require_login === true`): forwards the customer's own JWT to
   authworker `POST /api/auth/nc/orders/record` → `NoCodeAuthObject`
   `orders_list` (+ `access_list` for `course_id`). No new shared secret.
2. **Signed webhook** (`webhook_url`): JSON `{ invoice_no, status: "paid", amount, ref,
   customer_email, customer_phone, product_name, … }` with
   `x-sa-signature` = HMAC-SHA256 of `{invoice_no}|paid|{amount}|{ref}|{ts}` and
   `x-sa-timestamp`.
3. **Digital delivery**: Telegram one-time invite (`member_limit: 1`) for EdTech group
   orders via `TELEGRAM_GROUP_BOT_TOKEN` (a **different** secret from authworker's
   `TELEGRAM_AUTH_BOT_TOKEN`), and/or a Drive URL, shown on the `Paid!` page.

## Dashboard bindings & secrets

| Name | Type | Value |
|---|---|---|
| `BRAND_KV` | KV | `eb698fbd3df04952beb3b36fd34164b3` |
| `SOCIAL_AGENT_WEBSITE_SERVICE_KV` | KV | `01699c50a3a441f5bed029bc009cfe80` |
| `BRAND_INVOICE_OBJECT` | Durable Object (SQLite) | `BrandInvoiceObject` |
| `CLIENT_MFS_OBJECT` | Durable Object (SQLite) | `ClientMfsObject` |
| `AUTH_WORKER` | Service binding | `authworker` |
| `JWT_Secret` | Secret | ≥ 32 chars, same as authworker |
| `HMAC_SECRET` | Secret | ≥ 32 chars, same as apiworker |
| `TELEGRAM_GROUP_BOT_TOKEN` | Secret (optional) | EdTech group bot for `member_limit: 1` invites |

The per-client Personal MFS key is not a Worker secret: each client has its own
`hmac_secret` (`whsec_…`) issued by authworker and cached inside `ClientMfsObject`.

No Email Service, no Marketplace, no database, and no No-Code Client Worker ever receives
`JWT_Secret` or `HMAC_SECRET`.

