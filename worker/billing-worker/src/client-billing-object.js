// ClientBillingObject — one Durable Object per `client_id`.
//
// Keeps every service subscription invoice (pending / paid / cancelled / expired,
// retained 30 days) and each purchased service's own `expires_at`.
//
// alarm():
//   - a pending invoice expires 15 minutes after creation
//   - a service whose 30 days elapsed is switched OFF by calling billingworker
//     (`/internal/services/expire`), so ONLY that service is disabled in the KV
//     service map — every other active service stays untouched.

import { DurableObject } from 'cloudflare:workers';
import {
  applyManualServiceAction,
  applyServiceStateToKvs,
  cancelBillingInvoice,
  createBillingState,
  dueServiceReminders,
  expireDueServices,
  expirePendingInvoices,
  listBillingInvoices,
  markBillingInvoicePaid,
  nextBillingAlarmAt,
  removeRevokedServicesFromKvs,
  revokeBillingInvoice,
  sanitizeBillingState,
  upsertBillingInvoice,
} from './pricing-core.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';
import { withSecretCompat } from '../../shared/secretCompat.js';
import {
  normalizeAlertEmail,
  resolveAlertTarget,
  sendTelegramAlert,
} from '../../shared/alertTarget.js';

const STATE_KEY = 'billing_state';

// The alert fallback is only used when ALERT_WEBHOOK_URL is a real http(s) URL.
// A placeholder value (e.g. `??`) must be skipped instead of failing the fetch.
function validHttpUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? raw : '';
  } catch {
    return '';
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}


export class ClientBillingObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    // Secret-name compatibility (`hmac_secret` -> `HMAC_SECRET`), same as the Worker.
    this.env = withSecretCompat(env);
    this.clientId = String(ctx?.id?.name || '');
  }

  async loadState() {
    const raw = await this.ctx.storage.get(STATE_KEY);
    const state = sanitizeBillingState(raw || createBillingState());
    if (!state.client_id && this.clientId) state.client_id = this.clientId;
    return state;
  }

  async saveState(state) {
    const safe = sanitizeBillingState({ ...state, client_id: state.client_id || this.clientId });
    await this.ctx.storage.put(STATE_KEY, safe);
    const at = nextBillingAlarmAt(safe);
    if (at) await this.ctx.storage.setAlarm(at);
    else await this.ctx.storage.deleteAlarm();
    return safe;
  }

  // ---------- RPC ----------

  async createInvoice(invoice) {
    const state = await this.loadState();
    const result = upsertBillingInvoice(state, { ...invoice, client_id: invoice?.client_id || this.clientId });
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    return { ok: true, invoice: result.invoice };
  }

  async markPaid({ invoice_no, patch = {} } = {}) {
    const state = await this.loadState();
    const result = markBillingInvoicePaid(state, invoice_no, { patch });
    if (!result.ok) return { ok: false, error: result.error };
    const saved = await this.saveState(result.state);
    let kv = { ok: false };
    if (result.enabled.length) {
      // Paid -> switch purchased services ON (and auto-resume any paused Extra Channels).
      kv = await applyServiceStateToKvs(this.env, this.clientId, result.enabled.map((entry) => ({
        ...entry,
        status: 'on',
        invoice_no: entry.invoice_no || invoice_no,
      }))).catch(() => ({ ok: false }));
    }
    return {
      ok: true,
      already: result.already === true,
      invoice: result.invoice,
      enabled: result.enabled,
      services: saved.services,
      kv,
    };
  }

  async cancelInvoice({ invoice_no } = {}) {
    const state = await this.loadState();
    const result = cancelBillingInvoice(state, invoice_no);
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    return { ok: true, already: result.already === true, invoice: result.invoice };
  }

  async listInvoices({ status = '', limit = 100 } = {}) {
    const state = await this.loadState();
    return { ok: true, client_id: this.clientId, invoices: listBillingInvoices(state, { status, limit }) };
  }

  async getInvoice({ invoice_no } = {}) {
    const state = await this.loadState();
    const invoice = state.invoices[String(invoice_no || '').trim()] || null;
    return invoice ? { ok: true, invoice } : { ok: false, error: 'invoice_not_found', invoice: null };
  }

  async updateInvoice({ invoice_no, patch = {} } = {}) {
    const state = await this.loadState();
    const key = String(invoice_no || '').trim();
    const existing = state.invoices[key] || null;
    if (!existing) return { ok: false, error: 'invoice_not_found', invoice: null };
    if (existing.status !== 'pending') return { ok: false, error: 'invoice_closed', invoice: existing };
    const mergedMeta = {
      ...(existing.meta && typeof existing.meta === 'object' ? existing.meta : {}),
      ...(patch?.meta && typeof patch.meta === 'object' ? patch.meta : {}),
    };
    const nextInvoice = {
      ...existing,
      ...(Object.prototype.hasOwnProperty.call(patch || {}, 'amount') ? { amount: Number(patch.amount) } : {}),
      meta: mergedMeta,
      status: 'pending',
    };
    const result = upsertBillingInvoice(state, nextInvoice);
    if (!result.ok) return { ok: false, error: result.error, invoice: null };
    await this.saveState(result.state);
    return { ok: true, invoice: result.invoice };
  }

  async getServices() {
    const state = await this.loadState();
    return { ok: true, client_id: this.clientId, services: state.services };
  }

  async overrideService({ service_id, action = 'extend', days = 30 } = {}) {
    const state = await this.loadState();
    const applied = applyManualServiceAction(state, { serviceId: service_id, action, days });
    if (!applied.ok) return { ok: false, error: applied.error };
    const saved = await this.saveState(applied.state);
    const syncEntries = [applied.entry, ...(Array.isArray(applied.extra_updates) ? applied.extra_updates : [])];
    const kv = await applyServiceStateToKvs(this.env, this.clientId, syncEntries).catch(() => ({ ok: false }));
    return { ok: true, entry: applied.entry, extra_updates: applied.extra_updates || [], services: saved.services, kv };
  }

  async revokeInvoice({ invoice_no, brand_code = '' } = {}) {
    const state = await this.loadState();
    const result = revokeBillingInvoice(state, invoice_no, { brandCode: brand_code });
    if (!result.ok) return { ok: false, error: result.error };
    const saved = await this.saveState(result.state);
    const kv = await removeRevokedServicesFromKvs(
      this.env,
      this.clientId,
      result.revoked_services,
      invoice_no,
    ).catch(() => ({ ok: false, removed: [] }));
    return {
      ok: true,
      already: result.already === true,
      invoice: result.invoice,
      revoked_services: result.revoked_services,
      services: saved.services,
      kv,
    };
  }

  // ---------- alarm: pending expiry + per-service 30-day expiry ----------

  async alarm() {
    const now = Date.now();
    const state = await this.loadState();
    const pending = expirePendingInvoices(state, now);
    const reminders = dueServiceReminders(pending.state, now);
    const due = expireDueServices(reminders.state, now);
    await this.saveState(due.state);
    if (Array.isArray(due.paused) && due.paused.length) {
      await applyServiceStateToKvs(this.env, this.clientId, due.paused).catch(() => ({ ok: false }));
    }
    const reminderResults = [];
    for (const entry of reminders.due) {
      reminderResults.push(await this.notifyReminder(entry, now));
    }
    const results = [];
    for (const entry of due.expired) {
      results.push(await this.notifyServiceExpired(entry, now));
    }
    return {
      ok: true,
      expired_invoices: pending.expired.length,
      reminders: reminders.due.length,
      reminder_results: reminderResults,
      expired_services: due.expired.length,
      paused_services: Array.isArray(due.paused) ? due.paused.length : 0,
      results,
    };
  }

  // Strict 3-tier alert priority (see worker/shared/alertTarget.js):
  //   1. `alert_telegram_chat_id` — the Telegram account the client connected from
  //      Profile -> Brand (the one that always stays with them).
  //   2. the client's LOGIN `telegram_chat_id` (Telegram sign-in only).
  //   3. the client's account email.
  // `ALERT_TELEGRAM_CHAT_ID` is ONLY the optional platform-owner fallback (used when
  // all three tiers above are absent). The dashboard warning is always available.
  async notifyReminder(entry, now = Date.now()) {
    const contact = await this.readClientContact();
    const label = `${entry.service_id} expires in ${entry.days_left} day(s)`;
    const text = `Social Agent billing: ${label} (${entry.expires_at || ''}). Renew to keep it ON.`;
    const target = resolveAlertTarget(contact, this.env);

    if (target.channel === 'telegram') {
      const sent = await sendTelegramAlert(this.env, { chatId: target.chat_id, text });
      if (sent.ok) {
        return { ok: true, via: 'telegram', tier: target.tier, service_id: entry.service_id, stage: entry.stage };
      }
      // A failed Telegram send falls through to email / webhook below.
    }

    const email = target.email || normalizeAlertEmail(contact.email);
    if (email && this.env?.EMAIL && typeof this.env.EMAIL.send === 'function') {
      try {
        await this.env.EMAIL.send({
          from: { email: String(this.env?.ALERT_EMAIL_FROM || 'billing@socialagent.site'), name: 'Social Agent Billing' },
          to: email,
          subject: `Service renewal reminder: ${entry.service_id} (${entry.days_left} day left)`,
          text,
        });
        return { ok: true, via: 'email', tier: 'email', service_id: entry.service_id, stage: entry.stage };
      } catch (error) {
        return { ok: false, via: 'email', tier: 'email', error: String(error?.message || error) };
      }
    }
    const hook = validHttpUrl(this.env?.ALERT_WEBHOOK_URL);
    if (hook) {
      try {
        const response = await fetch(hook, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type: 'billing_reminder', client_id: this.clientId, tier: target.tier, ...entry, text, ts: now }),
        });
        return { ok: response.ok, via: 'webhook', tier: target.tier, service_id: entry.service_id, stage: entry.stage };
      } catch (error) {
        return { ok: false, via: 'webhook', tier: target.tier, error: String(error?.message || error) };
      }
    }
    // No channel configured: the dashboard warning banner is the fallback.
    return { ok: true, via: 'dashboard', tier: target.tier, service_id: entry.service_id, stage: entry.stage };
  }

  async readClientContact() {
    const kv = this.env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
    if (!kv) return {};
    try {
      const raw = await kv.get(`client:${this.clientId}:contact`);
      const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  // The DO calls billingworker (service binding first, then the public host) and only
  // falls back to a direct KV write when the Worker is unreachable.
  async notifyServiceExpired(entry, now = Date.now()) {
    const payload = {
      client_id: this.clientId,
      service_id: entry.service_id,
      expires_at: entry.expires_at || '',
      invoice_no: entry.invoice_no || '',
      ts: String(Math.floor(now / 1000)),
    };
    const secret = String(this.env?.HMAC_SECRET || '');
    let signature = '';
    if (secret) {
      signature = await hmacSha256Hex(
        secret,
        `service-expire|${payload.client_id}|${payload.service_id}|${payload.ts}`,
      );
    }
    const body = JSON.stringify({ ...payload, signature });

    const targets = [];
    if (this.env?.BILLING_WORKER && typeof this.env.BILLING_WORKER.fetch === 'function') {
      targets.push(() => this.env.BILLING_WORKER.fetch(new Request('https://billingworker/internal/services/expire', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      })));
    }
    const host = String(this.env?.BILLING_HOST || 'billing.socialagent.site')
      .replace(/^https?:\/\//, '')
      .replace(/\/+$/, '');
    if (host) {
      targets.push(() => fetch(`https://${host}/internal/services/expire`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      }));
    }
    for (const call of targets) {
      try {
        const response = await call();
        if (response && response.ok) {
          const json = await response.json().catch(() => ({}));
          return { ok: true, service_id: entry.service_id, via: 'billingworker', result: json };
        }
      } catch {
        // try the next target
      }
    }
    // Last resort: flip just this service OFF in BOTH KVs.
    const fallback = await applyServiceStateToKvs(this.env, this.clientId, [{
      service_id: entry.service_id,
      status: 'off',
    }]).catch(() => ({ ok: false }));
    return { ok: fallback.ok === true, service_id: entry.service_id, via: 'kv_fallback', result: fallback };
  }

  // ---------- HTTP (internal) ----------

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname.endsWith('/services')) {
      return jsonResponse(await this.getServices());
    }
    if (request.method === 'GET' && url.pathname.endsWith('/invoices')) {
      return jsonResponse(await this.listInvoices({
        status: url.searchParams.get('status') || '',
        limit: Number(url.searchParams.get('limit') || 100),
      }));
    }
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
}

export default ClientBillingObject;


