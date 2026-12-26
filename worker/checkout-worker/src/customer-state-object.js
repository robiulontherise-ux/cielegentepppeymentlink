// CustomerStateObject — one Durable Object per `${brand_id}:${identity}`.
//
// Owns one No-Code customer's orders for one brand and the 15-minute auto-cancel alarm.
// A pending order is written to BOTH this object and `InvoiceStoreObject` (the merchant
// invoice list), and `ctx.storage.setAlarm(Date.now() + 15 * 60 * 1000)` is scheduled.
//
//   manual Cancel  -> Customer DO + InvoiceStoreObject + BrandInvoiceObject + BRAND_KV
//                     all become `cancelled`, the alarm is cleared and the reserved
//                     stock (when the invoice reserved any) is released.
//   alarm()        -> the same cancel path with `cancel_reason: 'auto_15m_timeout'`.
//
// A verified / paid / permanent order is never auto-cancelled.

import { DurableObject } from 'cloudflare:workers';
import {
  AUTO_CANCEL_REASON,
  CUSTOMER_PENDING_TTL_MS,
  cancelCustomerOrder,
  createCustomerState,
  customerObjectName,
  expireDueCustomerOrders,
  grantCourseAccess,
  listCustomerAccess,
  listCustomerOrders,
  markCustomerOrderPaid,
  nextCustomerAlarmAt,
  sanitizeCustomerState,
  upsertCustomerOrder,
} from './customer-state-core.js';
import { releaseInvoiceStock } from './inventory-release.js';
import { syncInvoiceStatus } from './invoice-sync.js';

const STATE_KEY = 'customer_state';

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export class CustomerStateObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
    this.env = env;
    this.objectName = String(ctx?.id?.name || '');
  }

  // `${brand_id}:${identity}` — the seed keeps the object self-describing even before
  // the first order is written.
  seedFromName() {
    const raw = this.objectName;
    const index = raw.indexOf(':email:') >= 0 ? raw.indexOf(':email:') : raw.indexOf(':tg:');
    if (index < 0) return { brand_id: '', identity: '' };
    return { brand_id: raw.slice(0, index), identity: raw.slice(index + 1) };
  }

  async loadState() {
    const stored = await this.ctx.storage.get(STATE_KEY);
    return sanitizeCustomerState(stored || createCustomerState(this.seedFromName()), this.seedFromName());
  }

  async saveState(state) {
    const safe = sanitizeCustomerState(state, this.seedFromName());
    await this.ctx.storage.put(STATE_KEY, safe);
    const at = nextCustomerAlarmAt(safe);
    if (at) await this.ctx.storage.setAlarm(at);
    else await this.ctx.storage.deleteAlarm();
    return safe;
  }

  // ---------- RPC ----------

  async upsertOrder({ order = {}, brand = {}, identity = '', email = '', telegram_chat_id = '' } = {}) {
    const seed = {
      ...this.seedFromName(),
      ...brand,
      identity: identity || this.seedFromName().identity,
      email,
      telegram_chat_id,
    };
    const state = sanitizeCustomerState(await this.ctx.storage.get(STATE_KEY), seed);
    const result = upsertCustomerOrder(state, order, Date.now());
    if (!result.ok) return { ok: false, error: result.error };
    const saved = await this.saveState(result.state);
    const autoCancelAt = Date.parse(result.order.auto_cancel_at || '');
    if (Number.isFinite(autoCancelAt)) {
      // Explicit alarm on top of the state-derived schedule (same 15-minute window).
      await this.ctx.storage.setAlarm(Math.min(autoCancelAt, Date.now() + CUSTOMER_PENDING_TTL_MS));
    }
    const invoiceSync = await this.syncInvoice(saved, result.order, 'pending');
    return {
      ok: true,
      order: result.order,
      created: result.created,
      auto_cancel_at: result.order.auto_cancel_at,
      invoice_synced: invoiceSync.ok === true,
      alarm_at: nextCustomerAlarmAt(saved),
    };
  }

  async cancelOrder({ order_id = '', reason = 'customer_cancelled' } = {}) {
    const state = await this.loadState();
    const result = cancelCustomerOrder(state, order_id, { reason });
    if (!result.ok) return { ok: false, error: result.error, order: result.order };
    const saved = result.already ? state : await this.saveState(result.state);
    const invoiceSync = result.already
      ? { ok: true, skipped: true }
      : await this.syncInvoice(saved, result.order, 'cancelled');
    const stock = result.already
      ? { released: false }
      : await releaseInvoiceStock(this.env, {
        clientId: saved.client_id,
        brandId: saved.brand_id,
        invoice: result.order,
      });
    return {
      ok: true,
      order: result.order,
      already: result.already === true,
      invoice_synced: invoiceSync.ok === true,
      stock_released: stock.released === true,
      alarm_at: nextCustomerAlarmAt(saved),
    };
  }

  async markPaid({ order_id = '', patch = {} } = {}) {
    const state = await this.loadState();
    const result = markCustomerOrderPaid(state, order_id, patch);
    if (!result.ok) return { ok: false, error: result.error };
    const saved = await this.saveState(result.state);
    const invoiceSync = await this.syncInvoice(saved, result.order, 'paid');
    return { ok: true, order: result.order, invoice_synced: invoiceSync.ok === true };
  }

  async claimCourse({ course_id = '', order_id = '' } = {}) {
    const state = await this.loadState();
    const result = grantCourseAccess(state, { courseId: course_id, orderId: order_id });
    if (!result.ok) return { ok: false, error: result.error };
    await this.saveState(result.state);
    return { ok: true, access: result.access };
  }

  async listOrders({ status = '', limit = 200 } = {}) {
    const state = await this.loadState();
    return {
      ok: true,
      orders: listCustomerOrders(state, { status, limit }),
      access: listCustomerAccess(state),
      alarm_at: nextCustomerAlarmAt(state),
    };
  }


  async alarm() {
    const state = await this.loadState();
    const { state: next, cancelled } = expireDueCustomerOrders(state, Date.now());
    if (!cancelled.length) {
      await this.saveState(next);
      return { ok: true, cancelled: 0 };
    }
    const saved = await this.saveState(next);
    const results = [];
    for (const order of cancelled) {
      const invoiceSync = await this.syncInvoice(saved, order, 'cancelled');
      const stock = await releaseInvoiceStock(this.env, {
        clientId: saved.client_id,
        brandId: saved.brand_id,
        invoice: order,
      });
      results.push({
        order_id: order.order_id,
        invoice_synced: invoiceSync.ok === true,
        stock_released: stock.released === true,
      });
    }
    return { ok: true, cancelled: cancelled.length, reason: AUTO_CANCEL_REASON, results };
  }

  // ---------- invoice sync (InvoiceStoreObject + BrandInvoiceObject + BRAND_KV) ----------

  async syncInvoice(state, order, status) {
    return syncInvoiceStatus(this.env, {
      clientId: String(state?.client_id || '').trim(),
      brandId: String(state?.brand_id || '').trim(),
      brandCode: String(state?.brand_unique_code || '').trim(),
      invoiceNo: String(order?.invoice_no || order?.order_id || '').trim(),
      order,
      status,
    });
  }


  // ---------- HTTP ----------

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/orders')) {
      return jsonResponse(await this.listOrders({
        status: url.searchParams.get('status') || '',
        limit: Number(url.searchParams.get('limit') || 200),
      }));
    }
    if (url.pathname.endsWith('/alarm-now')) {
      return jsonResponse(await this.alarm());
    }
    if (url.pathname.endsWith('/status')) {
      const state = await this.loadState();
      return jsonResponse({
        ok: true,
        object: customerObjectName(state.brand_id, state.identity),
        orders: Object.keys(state.orders).length,
        pending: Object.values(state.orders).filter((order) => order.status === 'pending').length,
        access: Object.keys(state.access).length,
        alarm_at: nextCustomerAlarmAt(state),
      });
    }
    return jsonResponse({ ok: false, error: 'not_found' }, 404);
  }
}

export default CustomerStateObject;

