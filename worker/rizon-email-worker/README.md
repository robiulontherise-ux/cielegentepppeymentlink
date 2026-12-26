# rizon-email-worker — strict Rizon / RedotPay payment email receiver

`rizon@socialagent.site` receives Rizon and RedotPay payment notifications and
forwards a **signed** JSON webhook to `billingworker` (`/internal/pay/email`).

## Hard rules

* Only `rizon.com` / `*.rizon.com` and `redotpay.com` / `*.redotpay.com` senders are
  accepted. Every other sender is dropped before any billing call.
* The body must contain a USD amount; `billingworker` only accepts the invoice amount
  plus its unique 1..99 cent suffix.
* `Authentication-Results` (SPF/DKIM) is forwarded. Set `REQUIRE_EMAIL_AUTH=true` on
  billingworker to reject mail whose SPF **and** DKIM did not both pass.
* The webhook is HMAC signed with the same `HMAC_SECRET` as billingworker; the secret
  is never printed, stored or embedded in the response.

## Setup

1. `cd worker/rizon-email-worker && npx wrangler deploy --keep-vars`
2. Cloudflare dashboard → **Email Routing** → enable for `socialagent.site`.
3. **Routing rules** → send `rizon@socialagent.site` to the `rizon-email-worker`.
4. Add the `HMAC_SECRET` secret (byte-identical to billingworker).
5. Verify with `GET https://rizon-email-worker.<account>.workers.dev/health`.
