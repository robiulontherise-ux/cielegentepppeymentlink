// Server-to-server push of a paid order into the customer's NoCodeAuthObject.
//
// The customer's OWN JWT is forwarded (authworker POST /api/auth/nc/orders/record),
// so no INTERNAL_AUTH_SECRET / new shared secret is introduced. Used by
// BrandInvoiceObject.markPaid() so `orders_list` / `access_list` update the moment a
// payment is verified, and by fulfillment.js as the idempotent backup.

export function buildCustomerOrderPayload(invoice) {
  const codRaw = Number(invoice.cod_due);
  return {
    brand_unique_code: invoice.brand_unique_code,
    invoice_id: invoice.invoice_no,
    order_id: invoice.order_id || invoice.invoice_no,
    item_type: invoice.item_type || (invoice.course_id ? 'course' : 'product'),
    item_id: invoice.item_id || '',
    course_id: invoice.course_id || '',
    amount: Number(invoice.paid_amount ?? invoice.payable_amount ?? 0),
    total_amount: Number(invoice.total_amount ?? invoice.payable_amount ?? 0),
    advance_amount: Number(invoice.advance_amount ?? 0),
    cod_due: Number.isFinite(codRaw) && codRaw >= 0 ? codRaw : 0,
    delivery_zone: invoice.delivery_zone || '',
    delivery_charge: Number(invoice.delivery_charge ?? invoice.delivery_fee ?? 0),
    order_items: Array.isArray(invoice.order_items) ? invoice.order_items : [],
    currency: invoice.currency || '',
    product_name: invoice.product_name || '',
    status: 'paid',
    ref: invoice.ref || '',
  };
}

export async function pushCustomerOrder(env, invoice, token = '') {
  if (invoice?.require_login !== true) return { skipped: true, reason: 'login_not_required' };
  const customerToken = String(token || invoice.customer_token || '').trim();
  if (!customerToken) return { skipped: true, reason: 'no_customer_token' };

  const path = '/api/auth/nc/orders/record';
  const body = buildCustomerOrderPayload(invoice);
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${customerToken}` };

  try {
    if (env?.AUTH_WORKER && typeof env.AUTH_WORKER.fetch === 'function') {
      const response = await env.AUTH_WORKER.fetch(new Request(`https://authworker${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      }));
      return { ok: response.ok, status: response.status };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(`https://socialagent.site${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      return { ok: response.ok, status: response.status };
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    return { ok: false, status: 0, error: String(error?.message || error) };
  }
}
