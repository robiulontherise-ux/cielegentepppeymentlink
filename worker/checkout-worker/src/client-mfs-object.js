// ClientMfsObject — one Durable Object per `client_id` (mother-client Neon profile id).
//
// Replaces the old per-brand BrandMfsObject. It owns every brand of that client:
//   - max 2 Android devices per brand, max 2 MFS numbers per device
//   - per-number Super Admin limits with automatic Asia/Dhaka (UTC+6) date/month reset
//   - heartbeat per (brand_id, device_id): ONLINE while < 90s old
//   - verify_phone (10-minute live window) and verify_trx_id (24-hour TrxID window)
//
// WebSocket Hibernation (`ctx.acceptWebSocket`) keeps the forwarder connected without
// billing idle duration. Every SMS and heartbeat is HMAC-SHA256 verified with the
// CLIENT'S OWN `hmac_secret` (issued by authworker on first login and cached here
// through the AUTH_WORKER service binding). Wrong or stale timestamps are rejected.

import { DurableObject } from 'cloudflare:workers';
import {
  acquireQrLock as acquireQrLockInState,
  addPendingInvoice as addPendingInvoiceToState,
  consumeSms,
  createClientMfsState,
  normalizeMethodGroup,
  personalMfsView,
  publicBrandStatus,
  readQrLock as readQrLockInState,
  recordHeartbeat,
  recordPersonalMfsPayment as recordPersonalMfsPaymentInState,
  registerDevice as registerDeviceInState,
  releaseQrLock as releaseQrLockInState,
  removeDevice as removeDeviceFromState,
  sanitizeClientMfsState,
  submitTrxId as submitTrxIdInState,
  MAX_DEVICES_PER_BRAND,
  PHONE_VERIFY_WINDOW_MS,
} from './client-mfs-core.js';
import {
  heartbeatSigningText,
  isFreshMfsTimestamp,
  normalizeMfsTimestamp,
  registerSigningText,
  smsSigningText,
  verifyMfsSignature,
} from './mfs-signature.js';
import { verifyJwt } from './jwt.js';
import { markInvoicePaid, readInvoice } from './invoice.js';
import { runFulfillment } from './fulfillment.js';
import { pushInvoiceLive } from './live-sync.js';
import { readMfsProviders } from '../../shared/mfsProviders.js';
import { normalizeAlertEmail, normalizeChatId, sendTelegramAlert } from '../../shared/alertTarget.js';

const STATE_KEY = 'client_mfs';
const SECRET_KEY = 'hmac_secret';
const CLIENT_KEY = 'client_id';
// platform:mfs-providers is cached inside the Durable Object for 60s so a checkout never
// pays a KV round-trip per request, while an admin ON/OFF still lands within a minute.
const PROVIDERS_KEY = 'mfs_providers';
const PROVIDERS_AT_KEY = 'mfs_providers_at';
const PROVIDERS_TTL_MS = 60 * 1000;
// TeleSales call history lives in this Durable Object forever (no Neon queries).
const TELESALES_CALLS_KEY = 'telesales_calls';
const TELESALES_CALL_LIMIT = 200;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function parseFrame(message) {
  try {
    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export class ClientMfsObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
  }

  async loadState() {
    return sanitizeClientMfsState((await this.ctx.storage.get(STATE_KEY)) || createClientMfsState());
  }

  async saveState(state) {
    const safe = sanitizeClientMfsState(state);
    await this.ctx.storage.put(STATE_KEY, safe);
    return safe;
  }

  async onlineWindowMs() {
    const value = Number(this.env?.MFS_ONLINE_WINDOW_SECONDS);
    return Number.isFinite(value) && value > 0 ? value * 1000 : undefined;
  }

  // Live `platform:mfs-providers` document (enabled + 4 limits per provider), cached for
  // 60 seconds inside this Durable Object. Never contains a secret.
  async providerConfig({ now = Date.now(), force = false } = {}) {
    try {
      const cachedAt = Number(await this.ctx.storage.get(PROVIDERS_AT_KEY)) || 0;
      const cached = await this.ctx.storage.get(PROVIDERS_KEY);
      if (!force && cached && now - cachedAt < PROVIDERS_TTL_MS) return cached;
    } catch {
      // fall through to KV
    }
    const { providers } = await readMfsProviders(this.env);
    try {
      await this.ctx.storage.put(PROVIDERS_KEY, providers);
      await this.ctx.storage.put(PROVIDERS_AT_KEY, now);
    } catch {
      // the cache write is best-effort
    }
    return providers;
  }

  // The per-client `whsec_...` secret is fetched once from authworker with the
  // client's own dashboard JWT and cached in this object. It never leaves the Worker.
  // The JWT's `client_id` MUST match this object's client, otherwise one client could
  // seed another client's Durable Object with its own secret.
  async ensureHmacSecret(token = '', clientId = '') {
    const expected = String(clientId || '').trim();
    const cached = await this.ctx.storage.get(SECRET_KEY);
    const cachedClient = String((await this.ctx.storage.get(CLIENT_KEY)) || '');
    if (typeof cached === 'string' && cached && (!expected || cachedClient === expected)) return cached;

    // authworker mirrors the same per-client secret to KV on first login / regenerate,
    // so a fresh Durable Object can seed itself without waiting for the Android app.
    const mirrored = await this.readMirroredSecret(expected || cachedClient);
    if (mirrored) return mirrored;

    const bearer = String(token || '').trim();
    if (!bearer || !this.env?.AUTH_WORKER || typeof this.env.AUTH_WORKER.fetch !== 'function') return '';
    const payload = await verifyJwt(bearer, this.env?.JWT_Secret);
    const tokenClient = String(payload?.client_id || '').trim();
    if (!tokenClient || (expected && tokenClient !== expected)) return '';
    try {
      const response = await this.env.AUTH_WORKER.fetch(new Request('https://authworker/api/auth/client/secret', {
        headers: { authorization: `Bearer ${bearer}` },
      }));
      if (!response.ok) return '';
      const data = await response.json().catch(() => null);
      const secret = typeof data?.hmac_secret === 'string' ? data.hmac_secret.trim() : '';
      if (!secret) return '';
      await this.ctx.storage.put(SECRET_KEY, secret);
      await this.ctx.storage.put(CLIENT_KEY, tokenClient);
      return secret;
    } catch {
      return '';
    }
  }

  async rememberClient(clientId) {
    const value = String(clientId || '').trim();
    if (value) await this.ctx.storage.put(CLIENT_KEY, value);
  }

  // Reads `client:{client_id}:secret` from SOCIAL_AGENT_WEBSITE_SERVICE_KV and caches it
  // inside this Durable Object. Only the client's own `whsec_...` key is stored.
  async readMirroredSecret(clientId) {
    const id = String(clientId || '').trim();
    const kv = this.env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
    if (!id || !kv) return '';
    try {
      const raw = await kv.get(`client:${id}:secret`);
      const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      const secret = typeof parsed?.hmac_secret === 'string' ? parsed.hmac_secret.trim() : '';
      if (!secret) return '';
      await this.ctx.storage.put(SECRET_KEY, secret);
      await this.ctx.storage.put(CLIENT_KEY, id);
      return secret;
    } catch {
      return '';
    }
  }

  // ---------- RPC: status / register / heartbeat / SMS ----------

  async status({ brandId = '', now = Date.now() } = {}) {
    const state = await this.loadState();
    const windowMs = await this.onlineWindowMs();
    const providers = await this.providerConfig({ now });
    return {
      ok: true,
      max_devices: MAX_DEVICES_PER_BRAND,
      provider_config: providers,
      ...publicBrandStatus(state, { brandId, now, windowMs, providers }),
    };
  }

  // Trusted register/deactivate path: only reachable from checkoutworker's HMAC-signed
  // `/internal/mfs/device` route (authworker -> CHECKOUT_WORKER service binding). The
  // per-client `hmac_secret` signature is NOT re-checked here because the caller is a
  // Worker that already authenticated the dashboard JWT — exactly like handleSmsTrusted.
  async registerDeviceTrusted({ clientId = '', brandId = '', deviceId = '', numbers = [] } = {}) {
    const state = await this.loadState();
    const providers = await this.providerConfig();
    const sanitizedNumbers = (Array.isArray(numbers) ? numbers : []).map((entry) => (
      entry && typeof entry === 'object'
        ? { number: entry.number, provider: entry.provider }
        : entry
    ));
    const result = registerDeviceInState(state, { brandId, deviceId, numbers: sanitizedNumbers }, Date.now());
    if (!result.ok) {
      return { ok: false, error: result.error, max_devices: MAX_DEVICES_PER_BRAND };
    }
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return {
      ok: true,
      error: '',
      device_id: result.device_id,
      numbers: result.numbers,
      provider_config: providers,
      max_devices: MAX_DEVICES_PER_BRAND,
    };
  }

  async deactivateDevice({ clientId = '', brandId = '', deviceId = '' } = {}) {
    const state = await this.loadState();
    const result = removeDeviceFromState(state, { brandId, deviceId }, Date.now());
    if (!result.ok) return { ok: false, error: result.error, removed: false, max_devices: MAX_DEVICES_PER_BRAND };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return {
      ok: true,
      error: '',
      device_id: String(deviceId || '').trim(),
      removed: result.removed,
      max_devices: MAX_DEVICES_PER_BRAND,
    };
  }

  async registerDevice({ clientId = '', brandId = '', deviceId = '', numbers = [], signature = '', timestamp = 0, token = '' }) {
    const now = Date.now();
    const ts = normalizeMfsTimestamp(timestamp);
    if (!isFreshMfsTimestamp(ts, now)) return { ok: false, error: 'stale_timestamp' };
    const secret = await this.ensureHmacSecret(token, clientId);
    if (!secret) return { ok: false, error: 'hmac_secret_unavailable' };
    const text = registerSigningText({ clientId, brandId, deviceId, timestamp: ts, numbers });
    if (!(await verifyMfsSignature(secret, text, signature))) return { ok: false, error: 'invalid_signature' };

    const state = await this.loadState();
    const providers = await this.providerConfig({ now });
    const sanitizedNumbers = (Array.isArray(numbers) ? numbers : []).map((entry) => (
      entry && typeof entry === 'object'
        ? { number: entry.number, provider: entry.provider }
        : entry
    ));
    const result = registerDeviceInState(state, { brandId, deviceId, numbers: sanitizedNumbers }, now);
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return { ok: true, device_id: result.device_id, numbers: result.numbers, provider_config: providers };
  }

  async heartbeat({ clientId = '', brandId = '', deviceId = '', signature = '', timestamp = 0, token = '' }) {
    const now = Date.now();
    const ts = normalizeMfsTimestamp(timestamp);
    if (!isFreshMfsTimestamp(ts, now)) return { ok: false, error: 'stale_timestamp' };
    const secret = await this.ensureHmacSecret(token, clientId);
    if (!secret) return { ok: false, error: 'hmac_secret_unavailable' };
    const text = heartbeatSigningText({ clientId, brandId, deviceId, timestamp: ts });
    if (!(await verifyMfsSignature(secret, text, signature))) return { ok: false, error: 'invalid_signature' };

    const state = await this.loadState();
    const result = recordHeartbeat(state, { brandId, deviceId }, now);
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return { ok: true, online: true, last_heartbeat_at: result.last_heartbeat_at };
  }


  async addPendingInvoice(invoice = {}) {
    const state = await this.loadState();
    const result = addPendingInvoiceToState(state, invoice, Date.now());
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    if (!result.matched) return { ok: true, pending_invoices: publicBrandStatus(result.state, { brandId: invoice.brand_id }).pending_invoices };

    const paid = await this.settleMatch(result.matched, invoice);
    return { ok: true, matched: true, ...paid };
  }

  async startPhoneSession({
    clientId = '',
    brandId = '',
    invoiceNo = '',
    provider = '',
    senderPhone = '',
    payableAmount = 0,
    methodGroup = 'personal',
    now = Date.now(),
  } = {}) {
    const state = await this.loadState();
    const result = addPendingInvoiceToState(state, {
      brand_id: brandId,
      invoice_no: invoiceNo,
      payable_amount: payableAmount,
      created_at: now,
      verify_phone: true,
      verify_trx_id: false,
      provider,
      sender_phone: senderPhone,
      method_group: methodGroup,
    }, now);
    if (!result.ok) {
      return { ok: false, error: result.error || 'session_start_failed' };
    }
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    if (result.matched) {
      const paid = await this.settleMatch(result.matched, {
        brand_id: brandId,
        sender_phone: senderPhone,
        client_id: clientId,
        method_group: methodGroup,
      });
      return { ok: true, matched: true, expires_at: now + PHONE_VERIFY_WINDOW_MS, ...paid };
    }
    return {
      ok: true,
      matched: false,
      expires_at: now + PHONE_VERIFY_WINDOW_MS,
      window_seconds: Math.round(PHONE_VERIFY_WINDOW_MS / 1000),
    };
  }

  async submitTrxId({
    clientId = '',
    brandId = '',
    invoiceNo = '',
    trxId = '',
    payableAmount = null,
    methodGroup = 'personal',
    now = Date.now(),
  } = {}) {
    const state = await this.loadState();
    const result = submitTrxIdInState(state, {
      brandId,
      invoiceNo,
      trxId,
      payableAmount,
      methodGroup,
      now,
    });
    if (result.state !== state) {
      await this.saveState(result.state);
    }
    await this.rememberClient(clientId);
    if (!result.ok || !result.matched) {
      return { ok: false, verified: false, matched: false, error: result.error || 'trx_not_found' };
    }
    const paid = await this.settleMatch(result, {
      brand_id: brandId,
      sender_phone: result.sender_phone || '',
      client_id: clientId,
      method_group: methodGroup,
    });
    return { ok: true, verified: true, matched: true, ...paid };
  }

  async handleSms({ clientId = '', brandId = '', deviceId = '', sms = {}, signature = '', timestamp = 0, token = '' }) {
    const now = Date.now();
    const ts = normalizeMfsTimestamp(timestamp);
    if (!isFreshMfsTimestamp(ts, now)) return { ok: false, matched: false, error: 'stale_timestamp' };
    const secret = await this.ensureHmacSecret(token, clientId);
    if (!secret) return { ok: false, matched: false, error: 'hmac_secret_unavailable' };
    const text = smsSigningText({
      clientId,
      brandId,
      deviceId,
      timestamp: ts,
      provider: sms.provider,
      senderPhone: sms.sender_phone,
      amount: sms.amount,
      trxId: sms.trx_id,
    });
    if (!(await verifyMfsSignature(secret, text, signature))) {
      return { ok: false, matched: false, error: 'invalid_signature' };
    }

    const state = await this.loadState();
    const providers = await this.providerConfig({ now });
    const result = consumeSms(state, { brandId, deviceId, sms, providers }, now);
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    if (Array.isArray(result.alerts) && result.alerts.length > 0) {
      await this.sendLimitAlerts({ clientId, brandId, alerts: result.alerts }).catch(() => ({ ok: false }));
    }
    if (!result.matched) return { ok: true, matched: false, reason: result.reason };

    const paid = await this.settleMatch(result, { brand_id: brandId, sender_phone: sms.sender_phone, client_id: clientId });
    return { ok: true, matched: true, ...paid };
  }

  // Trusted SMS path: only used after checkoutworker verified the legacy global
  // HMAC_SECRET signature (channel "sms"). No per-client signature check here.
  async handleSmsTrusted({ clientId = '', brandId = '', deviceId = '', sms = {} }) {
    const now = Date.now();
    const state = await this.loadState();
    const providers = await this.providerConfig({ now });
    const result = consumeSms(state, { brandId, deviceId, sms, providers }, now);
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    if (Array.isArray(result.alerts) && result.alerts.length > 0) {
      await this.sendLimitAlerts({ clientId, brandId, alerts: result.alerts }).catch(() => ({ ok: false }));
    }
    if (!result.matched) return { ok: true, matched: false, reason: result.reason };
    const paid = await this.settleMatch(result, { brand_id: brandId, sender_phone: sms.sender_phone, client_id: clientId });
    return { ok: true, matched: true, ...paid };
  }

  // ---------- Bangla QR: before-scan 10-minute number lock ----------

  async lockQrNumber({ clientId = '', brandId = '', qrType = '', senderNumber = '', amount = 0 } = {}) {
    const now = Date.now();
    const state = await this.loadState();
    const result = acquireQrLockInState(state, { brandId, qrType, senderNumber, amount, now });
    if (!result.ok) return { ok: false, error: result.error, duplicate: result.duplicate === true, lock: result.lock || null };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return { ok: true, error: '', lock: result.lock };
  }

  async releaseQrNumber({ clientId = '', brandId = '', qrType = '', senderNumber = '' } = {}) {
    const state = await this.loadState();
    const result = releaseQrLockInState(state, { brandId, qrType, senderNumber });
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    return { ok: true, error: '' };
  }

  async qrLockStatus({ brandId = '', qrType = '', senderNumber = '' } = {}) {
    const state = await this.loadState();
    const lock = readQrLockInState(state, { brandId, qrType, senderNumber }, Date.now());
    return { ok: true, locked: Boolean(lock), lock };
  }

  // ---------- brand-wise yearly Personal MFS ledger (৳4,00,000 lock) ----------

  async personalMfsStatus({ brandId = '', now = Date.now() } = {}) {
    const state = await this.loadState();
    const brand = state.brands?.[String(brandId || '').trim()] || null;
    return { ok: true, brand_id: brandId, personal_mfs: personalMfsView(brand, now) };
  }

  // Trusted RPC (called from settleMatch / the HMAC `/internal/mfs/*` bridge). Only a
  // `method_group: 'personal'` payment grows the yearly total; `business_qr` is a no-op.
  async recordPersonalMfsPayment({
    clientId = '',
    brandId = '',
    invoiceNo = '',
    amount = 0,
    methodGroup = 'personal',
  } = {}) {
    const now = Date.now();
    const state = await this.loadState();
    const result = recordPersonalMfsPaymentInState(state, {
      brandId,
      invoiceNo,
      amount,
      methodGroup,
      now,
    });
    if (!result.ok) return { ok: false, error: result.error || 'invalid_payment' };
    await this.saveState(result.state);
    await this.rememberClient(clientId);
    // Alert on yearly ৳3,00,000 warning and newly crossed ৳4,00,000 lock.
    if (result.warning) {
      await this.sendPersonalMfsWarning({
        clientId,
        brandId,
        total: result.personal_mfs.yearly_personal_mfs_total,
        disabled: false,
      }).catch(() => ({ ok: false }));
    }
    if (result.newly_disabled) {
      await this.sendPersonalMfsWarning({
        clientId,
        brandId,
        total: result.personal_mfs.yearly_personal_mfs_total,
        disabled: true,
      }).catch(() => ({ ok: false }));
    }
    return {
      ok: true,
      counted: result.counted === true,
      warning: result.warning === true,
      disabled: result.disabled === true,
      personal_mfs: result.personal_mfs,
    };
  }

  async readClientContact(clientId = '') {
    const kv = this.env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
    const id = String(clientId || '').trim();
    if (!kv || !id || typeof kv.get !== 'function') return {};
    try {
      const raw = await kv.get(`client:${id}:contact`);
      return raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : {};
    } catch {
      return {};
    }
  }

  // Non-OTP email sender reusing the existing Cloudflare EMAIL binding.
  // Never uses the OTP sender (`auth@socialagent.site`). Never throws.
  async sendMfsLimitEmail({ to = '', subject = '', text = '', html = '' } = {}) {
    const recipient = normalizeAlertEmail(to);
    if (!recipient || !this.env?.EMAIL || typeof this.env.EMAIL.send !== 'function') {
      return { ok: false, error: recipient ? 'email_binding_missing' : 'no_email_target' };
    }
    const sender = String(this.env?.MFS_ALERT_EMAIL_FROM || 'payments@socialagent.site').trim()
      || 'payments@socialagent.site';
    try {
      await this.env.EMAIL.send({
        from: { email: sender, name: 'Social Agent Payments' },
        to: recipient,
        subject: String(subject || 'Personal MFS Limit Alert').slice(0, 180),
        text: String(text || '').slice(0, 3800),
        html: String(html || '').slice(0, 8000),
      });
      return { ok: true, to: recipient };
    } catch (error) {
      return { ok: false, error: String(error?.message || error).slice(0, 160) };
    }
  }

  escapeAlertHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Sends to connected Brand Telegram (alert_telegram_chat_id -> telegram_chat_id)
  // AND to contact.email when present. Never throws or blocks payment verification.
  async dispatchLimitAlertChannels({ clientId = '', subject = '', text = '', html = '' } = {}) {
    const contact = await this.readClientContact(clientId);
    const chatId = normalizeChatId(contact?.alert_telegram_chat_id) || normalizeChatId(contact?.telegram_chat_id);
    const email = normalizeAlertEmail(contact?.email);
    const results = { telegram: { ok: false, skipped: true }, email: { ok: false, skipped: true } };

    if (chatId) {
      try {
        results.telegram = await sendTelegramAlert(this.env, { chatId, text });
      } catch (error) {
        results.telegram = { ok: false, error: String(error?.message || error).slice(0, 160) };
      }
    }
    if (email) {
      const safeHtml = html || `<p>${this.escapeAlertHtml(text).replace(/\n/g, '<br/>')}</p>`;
      results.email = await this.sendMfsLimitEmail({ to: email, subject, text, html: safeHtml });
    }
    return results;
  }

  formatLimitAlertMessage(alert = {}) {
    const providerLabel = String(alert.provider || 'MFS').toUpperCase();
    const phone = String(alert.phone || '').trim();
    const periodLabel = alert.period === 'monthly' ? 'মাসিক (monthly)' : 'দৈনিক (daily)';
    const pct = Number(alert.maxPercent) || (alert.threshold === 100 ? 100 : 80);
    const brandLabel = String(alert.brandId || 'আপনার ব্র্যান্ড').trim();
    const backupPhone = String(alert.backupPhone || '').trim();
    const hasBackup = alert.hasBackup === true && Boolean(backupPhone);

    let subject;
    let text;
    if (alert.threshold === 100 && hasBackup) {
      subject = `[Auto-Switch] ${providerLabel} (${phone}) reached 100% — switched to ${backupPhone}`;
      text = `🔄 ${brandLabel}: ${providerLabel} (${phone}) তার ${periodLabel} লিমিটের 100% পূর্ণ করেছে। `
        + `সিস্টেম স্বয়ংক্রিয়ভাবে ${providerLabel}-কে ব্যাকআপ নাম্বার (${backupPhone})-এ সুইচ করেছে। `
        + `অন্যান্য পেমেন্ট মেথড স্বাভাবিকভাবে চালু আছে।`;
    } else if (alert.threshold === 100 && !hasBackup) {
      subject = `[Auto-Hidden] ${providerLabel} (${phone}) reached 100% — no backup available`;
      text = `🛑 ${brandLabel}: ${providerLabel} (${phone}) তার ${periodLabel} লিমিটের 100% পূর্ণ করেছে এবং কোনো ব্যাকআপ ${providerLabel} নাম্বার নেই। `
        + `তাই চেকআউট থেকে শুধুমাত্র ${providerLabel} স্বয়ংক্রিয়ভাবে লুকানো হয়েছে (অন্যান্য পেমেন্ট মেথড চালু আছে)।`;
    } else if (hasBackup) {
      subject = `[Warning ${pct}%] ${providerLabel} (${phone}) ${alert.period} limit — keep backup ${backupPhone} online`;
      text = `⚠️ ${brandLabel}: ${providerLabel} (${phone}) তার ${periodLabel} লিমিটের ${pct}% পূর্ণ করেছে। `
        + `100% হলে অটো-সুইচের জন্য আপনার ব্যাকআপ ${providerLabel} নাম্বার (${backupPhone}) অনলাইনে রাখুন।`;
    } else {
      subject = `[Warning ${pct}%] ${providerLabel} (${phone}) ${alert.period} limit — add a backup number`;
      text = `⚠️ ${brandLabel}: ${providerLabel} (${phone}) তার ${periodLabel} লিমিটের ${pct}% পূর্ণ করেছে, কিন্তু কোনো ব্যাকআপ ${providerLabel} নাম্বার সেট করা নেই। `
        + `দ্রুত একটি ব্যাকআপ নাম্বার যোগ করুন — নাহলে 100% হলে চেকআউট থেকে ${providerLabel} স্বয়ংক্রিয়ভাবে লুকানো হবে।`;
    }
    return {
      subject,
      text,
      html: `<div style="font-family:sans-serif;line-height:1.5;color:#0f172a"><p>${this.escapeAlertHtml(text)}</p></div>`,
    };
  }

  async sendLimitAlerts({ clientId = '', brandId = '', alerts = [] } = {}) {
    const out = [];
    for (const alert of Array.isArray(alerts) ? alerts : []) {
      const msg = this.formatLimitAlertMessage({ ...alert, brandId: alert.brandId || brandId });
      out.push(await this.dispatchLimitAlertChannels({ clientId, ...msg }));
    }
    return out;
  }

  // Yearly Personal MFS ৳3,00,000 warning / ৳4,00,000 permanent lock alert.
  // Never throws: a failed alert must never roll back a confirmed payment.
  async sendPersonalMfsWarning({ clientId = '', brandId = '', total = 0, disabled = false } = {}) {
    const formattedTotal = Number(total || 0).toLocaleString('en-US');
    const brandLabel = brandId || 'আপনার ব্র্যান্ড';
    const subject = disabled
      ? `[Locked] ${brandLabel}: Personal MFS reached yearly ৳4,00,000 cap`
      : `[Warning] ${brandLabel}: Personal MFS reached ৳${formattedTotal} / ৳4,00,000`;
    const text = disabled
      ? `🛑 ${brandLabel}: এই বছরের Personal MFS মোট ৳${formattedTotal} (সীমা ৳৪,০০,০০০) পূর্ণ হয়েছে। `
        + 'Personal MFS স্থায়ীভাবে বন্ধ করা হয়েছে — লোকাল মার্চেন্ট গেটওয়ে ও Business Bangla QR চালু আছে।'
      : `⚠️ ${brandLabel}: এই বছরের Personal MFS মোট ৳${formattedTotal} `
        + 'ছাড়িয়েছে (সীমা ৳৪,০০,০০০)। ৳৪,০০,০০০ হলে Personal MFS স্থায়ীভাবে বন্ধ হয়ে যাবে — '
        + 'আগেই লোকাল মার্চেন্ট গেটওয়ে কানেক্ট করুন। Business Bangla QR চালু থাকবে।';
    return this.dispatchLimitAlertChannels({
      clientId,
      subject,
      text,
      html: `<div style="font-family:sans-serif;line-height:1.5;color:#0f172a"><p>${this.escapeAlertHtml(text)}</p></div>`,
    });
  }

  // Marks the invoice paid in BRAND_KV (which also syncs BrandInvoiceObject and
  // pushes the order to the customer's DO), broadcasts `Paid!` and fulfills once.
  //
  // `method_group: 'personal'` also grows the brand's yearly `yearly_personal_mfs_total`
  // inside this Durable Object (৳3,00,000 warning, ৳4,00,000 permanent lock). A
  // `business_qr` invoice never touches that counter.
  async settleMatch(match, context = {}) {
    const brandCode = String(context.brand_id || context.brand_unique_code || '').trim();
    const invoiceNo = String(match.invoice_no || '').trim();
    // The invoice carries its own `method_group`; fall back to the caller's hint.
    const existing = brandCode && invoiceNo ? await readInvoice(this.env, brandCode, invoiceNo) : null;
    const group = normalizeMethodGroup(existing?.method_group || context.method_group || '');
    const patch = {
      trx_id: match.trx_id,
      paid_via: group === 'business_qr' ? 'business_qr' : 'personal_mfs',
      paid_via_mode: match.verify_mode || '',
      paid_amount: match.amount,
      sender_number: String(context.sender_phone || '').slice(0, 32),
    };
    let invoice = null;
    if (brandCode && invoiceNo) {
      const paid = await markInvoicePaid(this.env, brandCode, invoiceNo, patch, { ctx: this.ctx });
      invoice = paid.invoice || null;
    }
    // Yearly Personal MFS ledger — only the personal method group is counted, and the
    // write is idempotent by invoice_no (a repeated SMS can never double count).
    if (group === 'personal') {
      await this.recordPersonalMfsPayment({
        clientId: context.client_id || invoice?.client_id || brandCode,
        brandId: brandCode,
        invoiceNo,
        amount: match.amount,
        methodGroup: 'personal',
      }).catch(() => ({ ok: false }));
    }
    this.broadcastInvoice(invoiceNo, {
      type: 'paid',
      invoice_no: invoiceNo,
      message: 'Paid!',
      trx_id: match.trx_id,
      verify_mode: match.verify_mode || '',
    });
    if (invoice) {
      // Live sync: the invoice store + every open dashboard/TeleSales/checkout screen.
      try {
        await pushInvoiceLive(this.env, {
          clientId: context.client_id || invoice.client_id || brandCode,
          invoice,
          type: 'paid',
        });
      } catch {
        // A store hiccup must never roll back a confirmed payment.
      }
      try {
        await runFulfillment(this.env, invoice);
      } catch {
        // Fulfillment failures must never roll back a confirmed payment.
      }
    }
    return {
      invoice_no: invoiceNo,
      amount: match.amount,
      trx_id: match.trx_id,
      verify_mode: match.verify_mode || '',
    };
  }

  broadcastInvoice(invoiceNo, payload) {
    const message = JSON.stringify(payload);
    let sent = 0;
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment?.() || null;
      if (attachment?.kind !== 'checkout') continue;
      if (attachment.invoice_no !== invoiceNo) continue;
      try {
        socket.send(message);
        sent += 1;
      } catch {
        // closed socket: hibernation cleans it up
      }
    }
    return sent;
  }

  broadcastForwarder(brandId, deviceId, payload) {
    const message = JSON.stringify(payload);
    for (const socket of this.ctx.getWebSockets()) {
      const attachment = socket.deserializeAttachment?.() || null;
      if (attachment?.kind !== 'mfs') continue;
      if (attachment.brand_id !== brandId) continue;
      if (deviceId && attachment.device_id !== deviceId) continue;
      try { socket.send(message); } catch { /* closed */ }
    }
  }

  // ---------- TeleSales call history (permanent, hibernation-safe, ZERO Neon) ----------

  async loadCallLogs() {
    const stored = await this.ctx.storage.get(TELESALES_CALLS_KEY);
    return stored && typeof stored === 'object' ? stored : {};
  }

  async addCallLog({
    brandId = '',
    invoiceNo = '',
    memberEmail = '',
    memberName = '',
    callStatus = 'called',
    calledPhone = '',
    callNote = '',
    followUpAt = '',
    calledAt = '',
  } = {}) {
    const invoice = String(invoiceNo || '').trim().slice(0, 128);
    if (!invoice) return { ok: false, error: 'missing_invoice' };
    const now = Date.now();
    const stamp = (value, fallback = '') => {
      const parsed = Date.parse(String(value || ''));
      return Number.isFinite(parsed) ? new Date(parsed).toISOString() : fallback;
    };
    const log = {
      id: crypto.randomUUID(),
      invoice_no: invoice,
      brand_id: String(brandId || '').trim().slice(0, 64),
      member_email: String(memberEmail || '').trim().toLowerCase().slice(0, 200),
      member_name: String(memberName || '').trim().slice(0, 120),
      call_status: String(callStatus || 'called').trim().slice(0, 40),
      called_phone: String(calledPhone || '').trim().slice(0, 32),
      call_note: String(callNote || '').trim().slice(0, 1000),
      follow_up_at: stamp(followUpAt),
      called_at: stamp(calledAt, new Date(now).toISOString()),
      created_at: new Date(now).toISOString(),
    };
    const all = await this.loadCallLogs();
    const list = Array.isArray(all[invoice]) ? all[invoice] : [];
    all[invoice] = [log, ...list].slice(0, TELESALES_CALL_LIMIT);
    await this.ctx.storage.put(TELESALES_CALLS_KEY, all);
    return { ok: true, log };
  }

  async listCallLogs({ invoiceNo = '', brandId = '' } = {}) {
    const invoice = String(invoiceNo || '').trim().slice(0, 128);
    if (!invoice) return { ok: false, error: 'missing_invoice', logs: [] };
    const all = await this.loadCallLogs();
    const list = Array.isArray(all[invoice]) ? all[invoice] : [];
    const brand = String(brandId || '').trim();
    return { ok: true, logs: brand ? list.filter((log) => log.brand_id === brand) : list };
  }


  // ---------- WebSocket (Hibernation API) ----------

  async fetch(request) {
    const url = new URL(request.url);
    const upgrade = (request.headers.get('upgrade') || '').toLowerCase();
    const isCheckout = url.pathname.startsWith('/ws/checkout/');
    const isMfs = url.pathname === '/ws/mfs' || url.pathname === '/api/mfs/ws';

    if (!isCheckout && !isMfs) {
      if (url.pathname.endsWith('/status')) {
        return jsonResponse(await this.status({ brandId: url.searchParams.get('brand_id') || '' }));
      }
      return jsonResponse({ ok: false, error: 'not_found' }, 404);
    }
    if (upgrade !== 'websocket') return jsonResponse({ ok: false, error: 'websocket_required' }, 400);

    if (isCheckout) {
      const invoiceNo = decodeURIComponent(url.pathname.slice('/ws/checkout/'.length));
      if (!invoiceNo) return jsonResponse({ ok: false, error: 'missing_invoice' }, 400);
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ kind: 'checkout', invoice_no: invoiceNo });
      try { server.send(JSON.stringify({ type: 'hello', ok: true, invoice_no: invoiceNo })); } catch { /* ignore */ }
      return new Response(null, { status: 101, webSocket: client });
    }

    const clientId = String(url.searchParams.get('client_id') || '').trim();
    const brandId = String(url.searchParams.get('brand_id') || '').trim();
    const deviceId = String(url.searchParams.get('device_id') || '').trim();
    const authorization = request.headers.get('authorization') || '';
    const token = String(url.searchParams.get('token') || (authorization.startsWith('Bearer ') ? authorization.slice(7) : '')).trim();
    const payload = await verifyJwt(token, this.env?.JWT_Secret);
    if (!payload) return jsonResponse({ ok: false, error: 'unauthorized' }, 401);
    const tokenClient = String(payload.client_id || '').trim();
    if (!clientId || !tokenClient || tokenClient !== clientId) {
      return jsonResponse({ ok: false, error: 'client_mismatch' }, 403);
    }
    if (!brandId || !deviceId) return jsonResponse({ ok: false, error: 'missing_brand_or_device' }, 400);
    const secret = await this.ensureHmacSecret(token, clientId);
    if (!secret) return jsonResponse({ ok: false, error: 'hmac_secret_unavailable' }, 503);

    const state = await this.loadState();
    const heartbeat = recordHeartbeat(state, { brandId, deviceId }, Date.now());
    if (!heartbeat.ok) return jsonResponse({ ok: false, error: heartbeat.error }, 409);
    await this.saveState(heartbeat.state);
    await this.rememberClient(clientId);

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ kind: 'mfs', brand_id: brandId, device_id: deviceId, client_id: clientId });
    try {
      server.send(JSON.stringify({ type: 'hello', ok: true, client_id: clientId, brand_id: brandId, device_id: deviceId }));
    } catch { /* ignore */ }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    const attachment = ws.deserializeAttachment?.() || null;
    const frame = parseFrame(message);
    if (!frame) {
      try { ws.send(JSON.stringify({ type: 'error', error: 'invalid_json' })); } catch { /* ignore */ }
      return;
    }
    if (attachment?.kind !== 'mfs') {
      try { ws.send(JSON.stringify({ type: 'error', error: 'not_a_forwarder' })); } catch { /* ignore */ }
      return;
    }

    const base = {
      clientId: String(frame.client_id || attachment.client_id || ''),
      brandId: String(frame.brand_id || attachment.brand_id || ''),
      deviceId: String(frame.device_id || attachment.device_id || ''),
      signature: String(frame.signature || ''),
      timestamp: frame.timestamp || 0,
      token: String(frame.token || ''),
    };
    const type = String(frame.type || '').toLowerCase();

    if (type === 'hello' || type === 'heartbeat' || type === 'ping') {
      const result = await this.heartbeat(base);
      try { ws.send(JSON.stringify({ type: 'ack', ...result })); } catch { /* ignore */ }
      return;
    }
    if (type === 'register' || type === 'config') {
      const result = await this.registerDevice({ ...base, numbers: frame.numbers || frame.payload?.numbers || [] });
      try { ws.send(JSON.stringify({ type: 'registered', ...result })); } catch { /* ignore */ }
      return;
    }
    if (type === 'sms') {
      const result = await this.handleSms({ ...base, sms: frame.sms || frame.payload || {} });
      try { ws.send(JSON.stringify({ type: 'sms_result', ...result })); } catch { /* ignore */ }
      return;
    }
    try { ws.send(JSON.stringify({ type: 'error', error: 'unknown_type' })); } catch { /* ignore */ }
  }

  async webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  async webSocketError(ws) {
    try { ws.close(1011, 'socket_error'); } catch { /* already closed */ }
  }
}

export default ClientMfsObject;

