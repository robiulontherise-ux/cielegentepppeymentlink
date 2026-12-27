# email-routing-worker — `report@` / `info@` / `support@` inbox

Cloudflare Email Routing sends `report@socialagent.site`, `info@socialagent.site` and
`support@socialagent.site` to this Worker. It does two things, and they never overlap:

1. **Inbound storage (unchanged + new):**
   - the legacy `EmailMailbox` DO keeps the historical per-sender copy exactly as before;
   - the new `EmailInboxObject` DO keeps the searchable inbox index (folder, sender,
     subject, message-id, unread flag, totals) while the **raw MIME, parsed body and
     attachments are stored in the private R2 bucket `socialagent-email-inbox`**
     (no public domain, no `r2.dev` URL). No email row is ever written to Neon.
2. **Super Admin inbox API (`/api/email-inbox/*`, same origin):** folders + total/unread
   counts, message list, message body, private attachment download and **Reply** using
   Cloudflare Email Sending with `In-Reply-To` / `References` headers.

Auth gate: every admin endpoint verifies the authworker session JWT and asks
`accessmaintainworker` (`/internal/support-authorize`) for `invoices.view`,
`invoices.audit` or `support_calls.manage`. Reply additionally requires
`support_calls.manage`. A Super Admin holds every key. Missing session → `401`,
missing role → `403`. The Worker never prints a secret.

## Routes

| Method | Path | Permission |
|---|---|---|
| GET | `/api/email-inbox/health` | public |
| GET | `/api/email-inbox/admin/folders` | view |
| GET | `/api/email-inbox/admin/messages?folder=report` | view |
| GET | `/api/email-inbox/admin/messages/:id` | view (marks read) |
| POST | `/api/email-inbox/admin/messages/:id/read` | view |
| GET | `/api/email-inbox/admin/messages/:id/attachments/:idx` | view |
| POST | `/api/email-inbox/admin/messages/:id/reply` | `support_calls.manage` |
| GET | `/api/email-inbox/admin/stats` | `support_calls.manage` |

## Deploy

```bash
cd worker/email-routing-worker
npx wrangler deploy --keep-vars
```

Secrets (Cloudflare Dashboard → Settings → Variables and Secrets):
`JWT_Secret` (optional, forwarded-token mode works without it) and `HMAC_SECRET`.
