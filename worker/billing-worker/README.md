# billingworker — service subscriptions (30 days) + EdTech top-ups

`billing.socialagent.site` is the ONLY place a client buys a 30-day service
subscription or an EdTech Video / Live Class top-up.

## Prices

* `SOCIAL_AGENT_WEBSITE_SERVICE_KV` → `platform:pricing`
  * `{ "currency": "USD", "services": [{ "id", "name", "price", "available", "days" }] }`
  * `{ "nocode": { "tier3": [...] } }` and `{ "capi": 2 }` map shapes are also accepted.
* Top-up packages: `platform:edtech-topup` → `{ "video": [...], "live": [...] }`
  (falls back to `platform:pricing.edtech_topup`, then to safe defaults).
* The browser never sends a price; `POST /api/invoices` only sends `service_ids`.

## Endpoints

| Route | Purpose |
|---|---|
| `GET /api/pricing` | Server prices + top-up packages + `pricing_signature` (HMAC) |
| `GET /api/services` | ON/OFF + each service's own `expires_at` / warning |
| `GET /api/invoices` | Every invoice (30-day retention) + signed `pay_url` |
| `POST /api/invoices` | Pending invoice (JWT) with server-computed total |
| `POST /api/invoices/:no/cancel` | 15-minute Cancel (JWT or signed page link) |
| `POST /api/invoices/:no/pay` | Signed payment confirmation |
| `GET /invoice/:no?sig=&ts=` | Invoice page (Nagad QR + Rizon/RedotPay + Cancel + PDF) |
| `POST /api/pay/sessions` | Start a 10-minute Nagad / Rizon / RedotPay session |
| `GET /api/pay/sessions/:id` | Session status + countdown (capability id) |
| `POST /internal/pay/sms` | Nagad SMS webhook (HMAC): exact sender + amount → `Paid!` |
| `POST /internal/pay/email` | Rizon / RedotPay email webhook (HMAC + strict domain) |
| `POST /api/topup/invoices` | EdTech top-up (HMAC from the Middle Worker) |
| `POST /internal/services/expire` | DO alarm → ONLY that service OFF in both KVs |

## Direct payment (no checkoutworker)

* **Nagad / Bangla QR** — the customer enters the Nagad sender number first. The
  `(nagad, sender_phone, amount)` triple is locked for 10 minutes (a second session for
  the same number is rejected with `409 phone_locked`), then the QR is shown. Only an SMS
  from that exact number with the exact amount marks the invoice paid.
* **Rizon / RedotPay** — the amount is the invoice amount plus a unique `$0.01..$0.99`
  suffix (e.g. `USD 10.07`). The page shows a countdown, a clear note and a Copy Amount
  button. `rizon@socialagent.site` (`rizon-email-worker`) only forwards mail from
  `rizon.com` / `*.rizon.com` and `redotpay.com` / `*.redotpay.com`; billingworker
  repeats the domain check and (optionally) requires SPF + DKIM.

## Two-KV service map + 4-step alarm

* Paid → the purchased service is ON in **both** KVs:
  * `SOCIAL_AGENT_WEBSITE_SERVICE_KV`: `no-code-website`, `custom-domain`, `capi`,
    `business-email`
  * `BRAND_KV`: `personal-mfs`, `local-gateway`, `international-gateway`,
    `notifications`, `courier`, `inventory`
* `ClientBillingObject.alarm()` sends **7-day / 3-day / 1-day** reminders (Telegram when
  `client:{client_id}:contact.telegram_chat_id` exists, else the `EMAIL` binding /
  `ALERT_WEBHOOK_URL`, with the dashboard warning as the always-on fallback), then at
  30 days switches **only that service** OFF in both KVs.


## Storage

* `ClientBillingObject` (one DO per `client_id`): invoices + each purchased
  service's `expires_at`. `alarm()` expires pending invoices after 15 minutes and
  calls `billingworker` when a service's 30 days end.
* `SOCIAL_AGENT_WEBSITE_SERVICE_KV`:
  * `client:{client_id}:services` → `{ services: { id: { status, expires_at, invoice_no } } }`
  * `billing_invoice:{invoice_no}` → `{ client_id, amount, kind }` (30-day TTL)

Paying an invoice sets **only the purchased services** to `on`; expiry sets **only
that one service** to `off` (every other active service stays untouched).

## Required configuration

* Secrets (never in this file): `JWT_Secret` (dashboard session) and `HMAC_SECRET`
  (invoice links, top-up request, internal expiry call).
* Bindings: `SOCIAL_AGENT_WEBSITE_SERVICE_KV`, `BRAND_KV`, `CLIENT_BILLING_OBJECT`,
  `EDTECH_WORKER` → `nocode-middle-worker`, optional `EMAIL` (send_email) for reminders.
* `BRAND_KV` holds the second half of the 2-KV service map (`personal-mfs`,
  `local-gateway`, `international-gateway`, `notifications`, `courier`, `inventory`).
* The dashboard reaches this Worker through the same-origin authworker proxy
  `/api/billing/*`, so the HttpOnly session cookie is forwarded.
