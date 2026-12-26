# apiworker (`worker/api-worker`)

JSON API on **`api.socialagent.site`** — **no HTML pages**. Deploy with:

```bash
cd worker/api-worker && npx wrangler deploy --keep-vars
```

## Routes

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | `{ ok, service: "apiworker", host, checkout_host, time, endpoints }` |
| `POST` | `/v1/create-checkout` | create an invoice + signed checkout URL |
| `POST` | `/api/checkout` | alias of `/v1/create-checkout` |

Every response is `application/json; charset=utf-8` with `Cache-Control: no-store`.

## Auth

`Authorization: Bearer <brand api_key>` where the key is the `api_key` (`pk_live_...`)
stored in `BRAND_KV` (`brand:{client_id}:{brand_id}` authworker record or a canonical
`brand:{brand_unique_code}` record). Comparison is constant-time.

| Status | Error |
|---|---|
| 400 | `missing_brand_unique_code`, `invalid_product_type`, `invalid_amount`, `missing_order_id`, `invalid_json` |
| 401 | `missing_api_key`, `invalid_api_key` |
| 404 | `unknown_brand` |
| 503 | `brand_api_key_not_configured`, `hmac_secret_not_configured`, `brand_kv_not_configured` |

## Payload

```json
{
  "brand_unique_code": "12-000012",
  "order_id": "ORDER-1001",
  "product_type": "digital | physical_advance | physical_full_payment | physical_cod",
  "currency": "BDT",
  "product_name": "Course access",
  "amount": 150,
  "product_price": 1250,
  "courier_charge": 120,
  "advance_amount": 150,
  "cart": [{ "name": "Pen", "price": 10, "qty": 2 }],
  "customer_name": "Karim",
  "customer_phone": "01700000000",
  "customer_email": "karim@example.com",
  "customer_address": "Dhaka",
  "success_url": "https://merchant.example/thanks",
  "cancel_url": "https://merchant.example/cancel",
  "webhook_url": "https://merchant.example/webhook",
  "telegram_link": "https://t.me/...",
  "google_drive_link": "https://drive.google.com/..."
}
```

### Product-type / cart / multi-currency policy

| `product_type` | payable now | COD due |
|---|---|---|
| `digital` | `amount` (or `product_price`) | `0` |
| `physical_advance` | `min(advance_amount, product + courier)` | total − advance |
| `physical_full_payment` | `product_price + courier_charge` | `0` |
| `physical_cod` | `0` (`requires_payment: false`, no `checkout_url`) | `product_price + courier_charge` |

* `cart[]` is aggregated into `product_price` only when `product_price` is absent.
* `currency` is normalised to uppercase ISO-style (`BDT`, `USD`, `EUR`, `USDT`); an
  invalid/missing value falls back to the brand currency, then `DEFAULT_CURRENCY`.
  No FX conversion is performed — the amount stays in the requested currency.

## Response (201)

```json
{
  "ok": true,
  "success": true,
  "invoice_no": "INV-20261224-A1B2C3D4",
  "order_id": "ORDER-1001",
  "status": "pending",
  "product_type": "physical_advance",
  "currency": "BDT",
  "product_price": 1250,
  "courier_charge": 120,
  "advance_amount": 150,
  "total_amount": 1370,
  "payable_amount": 150,
  "cod_due": 1220,
  "requires_payment": true,
  "checkout_url": "https://checkout.socialagent.site/web/12-000012/INV-...?sig=...&ts=...",
  "checkout_signature": "<lowercase hex>",
  "checkout_ts": "1766563200"
}
```

`checkout_url` is signed with the **shared** helper
(`worker/shared/checkoutSignature.js`):

```
web|{brand_unique_code}|{invoice_no}|{payable_amount}|{ts}   -> HMAC-SHA256 lowercase hex
```

## Storage

`BRAND_KV` (TTL = `INVOICE_TTL_SECONDS`, default 30 days):

```
invoice:{brand_unique_code}:{invoice_no}  -> invoice JSON
order:{brand_unique_code}:{order_id}      -> invoice_no
```

Every created invoice is also mirrored into checkoutworker's `BrandInvoiceObject`
(one Durable Object per `brand_unique_code`) through the `CHECKOUT_WORKER` service
binding, so the merchant dashboard sees API invoices together with /pay, /web and
/social invoices and the 15-minute (`verify_trx_id` → 24-hour) expiry alarm runs.
The internal sync route is authenticated with the brand's own `api_key` — no new
shared secret. A sync failure never fails invoice creation
(`brand_invoice_synced: false` in the response).

The optional legacy database hook is intentionally not wired (no SQL / Neon / Hyperdrive
binding in this Worker).

## Dashboard bindings

| Binding | Type | Value |
|---|---|---|
| `BRAND_KV` | KV | `eb698fbd3df04952beb3b36fd34164b3` |
| `SOCIAL_AGENT_WEBSITE_SERVICE_KV` | KV | `01699c50a3a441f5bed029bc009cfe80` |
| `CHECKOUT_WORKER` | Service binding | `checkoutworker` |
| `HMAC_SECRET` | Secret | ≥ 32 chars, byte-identical to checkoutworker's |

No Email Service, no Marketplace, no database.
