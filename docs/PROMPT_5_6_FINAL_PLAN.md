# Social Agent — Prompt 5 & Prompt 6 Final Architecture Plan & Context

Last updated: 2026-12-28
Platform: `https://socialagent.site`
Repository: `cielegentepppeymentlink-web`
Cloudflare Account ID: `fb351b8bac2c238f7705938e9ca75f71` (Workers Paid plan active; Pages project `mainbdsed.pages.dev`)

---

## 0. Security & Hard Constraints (Always Enforced)

- Never commit, log, echo, or hardcode any API token, Neon password/URL, `JWT_SECRET`, `HMAC_SECRET`, or Bot token.
- Strict Neon boundary on Site/AI/Email Workers: NO Hyperdrive binding, NO `pg`, NO Neon URL.
- Protected paths/workers (DO NOT modify unless explicitly instructed):
  - `src/components/my-section/AppsTab.jsx` (`mecopay.apk`)
  - `worker/rizon-email-worker`
  - `worker/email-routing-worker`
  - `mecopay-brand-logos` R2 bucket
  - Neon database schema/data
- NO new KV namespaces — reuse existing `BRAND_KV` (`eb698fbd3df04952beb3b36fd34164b3`) and `SOCIAL_AGENT_WEBSITE_SERVICE_KV` (`01699c50a3a441f5bed029bc009cfe80`) plus SQLite Durable Objects.
- Removed features (do NOT re-add):
  - WhatsApp Business Cloud API (`waba_id`, `phone_number_id`, `whatsapp_business_account`)
  - TikTok Social Bot
  - Legacy `MecoPay` / `mecopay.space` / `mecopay_verify_token_2026` references

---

## 1. Completed Baseline (Prompts 1–4)

- **Prompt 1 (`a986fd2`)**: Notification queues (`billing-notify-queue` 5, `order-notify-queue` 10, `edtech-exam-eval-queue` 8, `notify-dlq`), OTP direct `env.EMAIL.send()`, course state backend, 5 couriers, EdTech exam backend (`ExamSessionObject`, Llama 4 Scout → Llama 3.2 11B Vision).
- **Prompt 2 (`d64a753`, `b1e084f`)**: Separate `rizon-email-worker` (`RizonPaymentMailObject`) and `email-routing-worker` (`EmailInboxObject` + private R2 `socialagent-email-inbox`).
- **Prompt 3 (`555e8a1`, `26b7a83`)**: 100% BYOK Social (`webhook_code` in `BRAND_KV`, AES-GCM encrypted via HKDF from `HMAC_SECRET`, Telegram auto `setWebhook`/`deleteWebhook`/regenerate, TikTok Social removed), `Meta Ads Control` under `My Site` (`*/30 * * * *` cron on `site-write-worker`), white-label cleanup.
- **Prompt 4 (`3a43cc9`, `eccbb47`, `3c9596e`)**:
  - **A**: `meta:page:{page_id}` `409` hijack guard, `payments@socialagent.site` sender separation, per-brand Meta Ads error isolation, merchant webhook `3x 2s` retry.
  - **B**: WhatsApp Business Cloud API removed (`WhatsApp Baileys` card retained for Prompt 5).
  - **C**: Social `?s=1` payment link carries `{ source: 'social', channel, chat_id, brand_code }` server-side + `PAID` auto-confirmation + idempotency.
  - **D**: Direct `dispatchPurchaseCapi()` in `ctx.waitUntil` (`markInvoicePaid`/`settleMatch`), shared `worker/shared/capi.js`, `event_id` = GA4 `transaction_id` = `invoice_no`, `_fbp`/`_fbc` cookie capture + fallback, zero global token fallback, never fails payment on CAPI error.
  - **E**: Voice `3 MiB` body cap / `2 MiB` decoded-audio guard on `custom-web-ai-worker` and No-Code voice proxy (`256 KiB` cap preserved on normal JSON); Custom Web AI guest history in SQLite `GuestWebChatShardObject` (8 shards, last 30, 2,000-char cap, 8 GB/500-row prune guard, NO alarm); Logged-in No-Code history in `auth-worker` (last 50 messages); `Web Chat History` tab (`src/components/my-site/WebChatHistory.tsx`). Only **text transcript + AI reply** are saved (NO raw audio).
  - **F**: 4-tab **My Courses** (Recorded / Live / Exams / Archive) driven by backend flags (`state`, `archived`, `can_join_live`, `can_start_exam`), server countdown, `30/15/1` warning modal, 4-option MCQ runner, offline photo upload, protected in-page PDF viewer (student watermark, right-click deterrence), gated live join.
  - **Social History**: `SocialChatShardObject` (8 shards, last 10 messages, 2,000-char cap, 8 GB/500-row prune guard, NO alarm, text-only `{ role, content }`).

### Prompt 4 Final Closure Items (must be closed before Prompt 5)
1. **No-Code guest Web AI history gap**: `nocode-client-worker` & `middle-worker/src/clientTemplate.js` pass `guest_session_id` to `socialagent-ai-worker`, but `worker/ai-worker/src/index.js` ignores it. Fix: add internal-only `POST /internal/web-chat-history` (reject `Origin`/`Referer` + HMAC-verify) on `custom-web-ai-worker`, bind `CUSTOM_WEB_AI_WORKER` service binding on `socialagent-ai-worker`, and write guest history in `ctx.waitUntil` ONLY when `body.store_guest_history === true` (prevents double-write from `custom-web-ai-worker`).
2. **Voice queue >2 MiB guard**: `handleQueue()` (`isVoiceQueue`) in `worker/ai-worker/src/index.js` calls `transcribeVoice()` before checking `MAX_VOICE_BYTES` (2 MiB). Add the `MAX_VOICE_BYTES` guard there (and remove unsafe `7 * 1024 * 1024` silent slicing in `worker/shared/aiQueues.js` and `worker/ai-worker/src/index.js:520`).
3. **Orders page raw live link check**: `renderOrdersPage()` in `worker/nocode-client-worker/src/index.js` (and `middle-worker/src/clientTemplate.js`) still prints raw `<a href="${live.join_url}">` instead of gating via `/account/api/course/:id/live-join` (or linking to `/account/course/:id`).
4. **Stale legal copy**: Remove `whatsapp_business_messaging`, `whatsapp_business_management`, and `TikTok Business API` mentions in `src/pages/LegalPages.jsx` (EN + BN).
5. **Sync note**: Whenever modifying `worker/nocode-client-worker/src/index.js`, keep `worker/middle-worker/src/clientTemplate.js` in sync so newly provisioned No-Code client workers receive the exact same behavior.

---

## 2. Verified Cloudflare Platform Limits (Dec 2026)

- **Cloudflare Containers (Native API — `this.ctx.container`, NOT deprecated `@cloudflare/containers`)**:
  - `basic`: `1/4 vCPU`, `1 GiB RAM`, `4 GB Disk` (~`$7.21/mo` gross 24/7).
  - `standard-1`: `4 GiB` (~`$27/mo`); `standard-4`: `12 GiB` (~`$81–$82/mo`).
  - Account quota: `15,000 vCPU`, `60 TiB RAM`, `300 TB Disk`; max `8 vCPU / 24 GiB / 40 GB` per instance.
  - Disk is ephemeral — ALL persistent auth state lives in encrypted Durable Object storage.
  - Placement: use `ns.get(id, { locationHint: 'apac-se' })` on the Durable Object (do NOT use `[containers.constraints]`).
- **Durable Objects**:
  - `1,000 req/sec` soft limit/DO; `32,768` WebSocket Hibernation connections/DO.
  - SQLite DO storage: `10 GB` max/DO, `5 GB` included/mo across account, then `$0.20/GB-month`; requests/alarms `1M/mo` free, then `$0.15/M`.
- **Cloudflare Queues**:
  - `5,000 msg/sec` ingest/queue, `25 GB` backlog/queue, `14 days` retention (Paid).
  - `max_concurrency` is **per queue** (min `1`, NOT globally shared across multiple queues).
- **Workers AI RPM (separate per task)**:
  - Text: `300 RPM`
  - Whisper/ASR: `720 RPM`
  - Image-to-Text: `720 RPM`

---

## 3. Prompt 5 — Sharded AI Queues + Sharded Baileys Container Bridge

### 3A. Sharded AI Queues (`max_concurrency = 1` per shard)
Replace single `ai-text-queue` / `ai-voice-queue` / `edtech-exam-eval-queue` with fixed hash-sharded queues routed by `hash(brand_code + ':' + chat_id) % N` (FNV-1a deterministic hash):
- **Text (`ai-text-0` .. `ai-text-5`)**: **6** queues — `30K/sec` ingest, `6` concurrent workers (`max_concurrency = 1` each).
- **Voice (`ai-voice-0` .. `ai-voice-9`)**: **10** queues — `50K/sec` ingest, `10` concurrent workers (`max_concurrency = 1` each).
- **Exam Eval (`exam-eval-0` .. `exam-eval-7`)**: **8** queues — `40K/sec` ingest, `8` concurrent workers (`max_concurrency = 1` each).
- Keep `notify-dlq` (or per-domain DLQ) with `max_retries = 3`.
- Keep existing `billing-notify-queue` (5) and `order-notify-queue` (10) untouched.
- Enforce `MAX_VOICE_BYTES` (`2 MiB`) before Whisper on every voice shard.
- Zero raw audio stored in any DO or queue after Whisper succeeds (`audio_base64: ''`).
- Shared routing helper in `worker/shared/aiQueues.js` with unit tests verifying deterministic shard distribution and fallback/drain behavior during migration from old single queues.

### 3B. Sharded WhatsApp Baileys Bridge (`worker/baileys-bridge-worker/`)
- **Runtime**: Cloudflare Containers native `this.ctx.container` API (NOT `@cloudflare/containers`).
- **Instance type**: `basic` (`1/4 vCPU`, `1 GiB RAM`, `4 GB Disk`).
- **Region**: `locationHint: 'apac-se'` on DO stub lookup (`ns.get(id, { locationHint: 'apac-se' })`).
- **Durable Objects**:
  1. **`BaileysRegistry` DO** (singleton per platform or global):
     - Atomic `ON/OFF` feature flag & per-brand assignment.
     - Config: `clients_per_shard = 10` (default, tunable by Super Admin), `max_shards` cap.
     - Reconciles shard allocation atomically; blocks assigning > `clients_per_shard` or > `max_shards`.
  2. **`BaileysShardObject` DO** (SQLite-backed, holds `this.ctx.container`):
     - Stores **AES-GCM encrypted `auth_state`** (key derived via HKDF from `HMAC_SECRET`) per brand — survives container restarts/ephemeral disk wipes.
     - **Lifecycle (cost = `$0` when idle):**
       - `0 -> 1` active client: `this.ctx.container.start()` + `setInactivityTimeout(20 * 60 * 1000)` (20m) + `10m alarm()` health/keepalive check while active clients > 0.
       - `1 -> 0` active clients: `this.ctx.container.destroy()` immediately (drops billing to `$0`).
     - **Incoming outbox**: HMAC-signed forward to `socialagent-ai-worker` with durable retry queue so no incoming WhatsApp message is dropped on transient failures.
     - **Outgoing queue**: Per-number **`1.5–2.5s` random jitter** spacing to reduce WhatsApp ban risk.
- **Node Container (`Dockerfile` + bridge app inside `worker/baileys-bridge-worker/container/`)**:
  - `syncFullHistory: false` (minimal RAM footprint on `1 GiB`).
  - Voice notes rejected/noticed if `> 2 MB` (`MAX_VOICE_BYTES`).
  - QR pairing event streamed back to `BaileysShardObject` (short TTL, cleared on connect/disconnect).
  - Never stores chat history or raw audio inside the container disk.
- **Frontend UI**:
  - `SocialCustomAgent.tsx`: WhatsApp Baileys card (`Unofficial · Ban Risk` badge), Connect/QR pairing flow, Disconnect (wipes encrypted `auth_state` + releases shard slot), status view.
  - `SuperAdminPanel.jsx`: **`WhatsApp / Baileys Manager`** card — global ON/OFF toggle, `clients_per_shard` (default `10`), `max_shards` cap, live shard list & active count, force-restart/destroy shard action (owner/super-admin RBAC checked server-side).
- **Deployment Note (Docker Requirement)**:
  - Manus AI has **no Docker daemon**. Have Manus implement ALL code, `Dockerfile`, `wrangler.toml`, Super Admin/UI components, and unit tests, then build & deploy the Docker container image from a machine with Docker (local laptop or Codespace after Jan 1, 2027 `00:00 UTC` quota reset).

---

## 4. Prompt 6 — Cloudflare Workflow AI Post & Page Designer

- **Engine**: **Cloudflare Workflows** (4 durable steps):
  1. **Context & Intent Step**: Load brand metadata, products/courses, tone, language (BN/EN), and existing SEO constraints (read-only from KV/DO; NO Neon).
  2. **Structured Layout Generation Step**: Generate **Safe JSON Design Blocks** only (hero, feature grid, testimonial, pricing, FAQ, CTA, product/course showcase, blog post body blocks) — **strictly NO arbitrary raw `<script>`, `<iframe>`, `javascript:` URLs, or unsanitized HTML from AI**.
  3. **SEO & Accessibility Metadata Step**: Generate `meta_title`, `meta_description`, `slug`, `og_title`, `og_description`, image `alt` suggestions, and validated JSON-LD (`Product`, `Course`, `Article`, or `FAQPage`).
  4. **Validation & Draft Save Step**: Zod/schema-validate every block type, strip disallowed attributes/URLs, compute preview snapshot, and save as a **draft** (never auto-publish without user click).
- **Frontend Studio**:
  - Safe block renderer (shared schema between editor preview & published No-Code storefront).
  - **Desktop / Mobile live preview toggle**.
  - Block-level reorder, edit, regenerate-single-block, and delete controls.
  - SEO preview card (Google SERP snippet + JSON-LD validity indicator).
  - Explicit **Save Draft** and **Publish** actions (with confirmation + rollback to previous published version).
- **Security & Quota**:
  - Tenant-isolated (`requireBrand` ownership check on every route).
  - AI credit deduction via existing `socialagent-ai-worker` credit DO.
  - Rate limit workflow triggers per brand to protect Workers AI RPM (`300 RPM` text).
