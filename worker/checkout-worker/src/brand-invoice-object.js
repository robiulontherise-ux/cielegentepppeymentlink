// BrandInvoiceObject — one Durable Object per `brand_unique_code`.
//
// Every invoice created by /pay, /web, /social or apiworker is mirrored here as a
// secret-free summary so the merchant dashboard sees all invoices in one list
// (`GET /api/brand-invoices?brand=<code>`, JWT_Secret verified by checkoutworker).
//
// alarm():
//   - an unpaid `pending` invoice expires after 15 minutes
//   - an invoice with `verify_trx_id` expires after 24 hours
//   - expiry deletes the summary here AND flips the BRAND_KV invoice to `expired`
//
// markPaid():
//   - flips the summary to `paid` immediately (even inside the first minute)
//   - pushes the order to the customer's NoCodeAuthObject through AUTH_WORKER
//     (`orders_list` / `access_list`), forwarding the customer's own JWT.

import { DurableObject } from 'cloudflare:workers';
import {
  createBrandInvoiceState,
  expireDueBrandInvoices,
  listBrandInvoices,
  markBrandInvoicePaid,
  nextBrandInvoiceAlarmAt,
  sanitizeBrandInvoiceState,
  summarizeBrandInvoice,
  upsertBrandInvoice,
} from './brand-invoice-core.js';
import { invoiceKey } from './invoice-keys.js';
import { pushCustomerOrder } from './customer-order.js';

const STATE_KEY = 'brand_invoices';
const DEFAULT_INVOICE_TTL_SECONDS = 30 * 24 * 60 * 60;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class BrandInvoiceObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.brandCode = String(ctx?.id?.name || '');
  }

  async loadState() {
    return sanitizeBrandInvoiceState((await this.ctx.storage.get(STATE_KEY)) || createBrandInvoiceState());
  }

  async saveState(state) {
    const safe = sanitizeBrandInvoiceState(state);
    await this.ctx.storage.put(STATE_KEY, safe);
    const at = nextBrandInvoiceAlarmAt(safe);
    if (at) await this.ctx.storage.setAlarm(at);
    else await this.ctx.storage.deleteAlarm();
    return safe;
  }

  // ---------- RPC (called by checkoutworker / apiworker) ----------

  async upsertInvoice(summary) {
    const state = await this.loadState();
    const result = upsertBrandInvoice(state, summary);
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    return { ok: true, invoice: result.summary, alarm_at: nextBrandInvoiceAlarmAt(result.state) };
  }

  async markPaid({ invoice_no, patch = {}, order = null, customer_token = '' } = {}) {
    const state = await this.loadState();
    let result = markBrandInvoicePaid(state, invoice_no, patch);
    let nextState = result.state;
    if (!result.ok && order) {
      // The summary was never synced (e.g. an apiworker invoice): create it as paid.
      const created = upsertBrandInvoice(nextState, summarizeBrandInvoice({ ...order, status: 'paid', paid_at: patch.paid_at }));
      if (!created.ok) return { ok: false, error: created.error };
      nextState = created.state;
      result = markBrandInvoicePaid(nextState, invoice_no, patch);
      if (!result.ok) return { ok: false, error: result.error };
      nextState = result.state;
    }
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(nextState);

    const push = order
      ? await pushCustomerOrder(this.env, { ...order, brand_unique_code: order.brand_unique_code || this.brandCode }, customer_token)
      : { skipped: true, reason: 'no_order_payload' };
    return { ok: true, already: result.already, invoice: result.summary, customer_order: push };
  }

  async listInvoices({ status = '', limit = 100 } = {}) {
    const state = await this.loadState();
    return { ok: true, brand_unique_code: this.brandCode, invoices: listBrandInvoices(state, { status, limit }) };
  }

  // ---------- alarm: 15-minute / 24-hour expiry ----------

  async alarm() {
    const state = await this.loadState();
    const { state: next, expired } = expireDueBrandInvoices(state, Date.now());
    await this.saveState(next);
    for (const invoiceNo of expired) {
      await this.expireInKv(invoiceNo);
    }
    return { ok: true, expired: expired.length };
  }

  async expireInKv(invoiceNo) {
    const kv = this.env?.BRAND_KV;
    if (!kv || !this.brandCode || !invoiceNo) return false;
    const key = invoiceKey(this.brandCode, invoiceNo);
    try {
      const raw = await kv.get(key);
      if (!raw) return false;
      const invoice = JSON.parse(raw);
      if (!invoice || typeof invoice !== 'object' || invoice.status !== 'pending') return false;
      invoice.status = 'expired';
      invoice.updated_at = new Date().toISOString();
      await kv.put(key, JSON.stringify(invoice), { expirationTtl: DEFAULT_INVOICE_TTL_SECONDS });
      return true;
    } catch {
      return false;
    }
  }

  // ---------- HTTP (service binding / internal) ----------

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET') return jsonResponse({ ok: false, error: 'method_not_allowed' }, 405);
    if (url.pathname.endsWith('/status')) {
      const state = await this.loadState();
      const invoices = Object.values(state.invoices);
      return jsonResponse({
        ok: true,
        brand_unique_code: this.brandCode,
        pending: invoices.filter((invoice) => invoice.status === 'pending').length,
        paid: invoices.filter((invoice) => invoice.status === 'paid').length,
        alarm_at: nextBrandInvoiceAlarmAt(state),
      });
    }
    if (url.pathname.endsWith('/invoices')) {
      return jsonResponse(await this.listInvoices({
        status: url.searchParams.get('status') || '',
        limit: Number(url.searchParams.get('limit') || 100),
      }));
    }
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
}

export default BrandInvoiceObject;

