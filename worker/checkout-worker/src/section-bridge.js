// `/internal/section/*` — the bridge the eight section Workers call through the
// `CHECKOUT_WORKER` service binding.
//
// Every route re-uses the EXISTING Durable Objects (no duplicate store):
//   InvoiceStoreObject   -> the merchant invoice list (auto-sharded)
//   InventoryStoreObject -> stock
//   BrandInvoiceObject   -> per-brand invoice summary + expiry alarm
//   ClientMfsObject      -> live MFS numbers / limits / heartbeat
//   CustomerStateObject  -> one No-Code customer's orders + 15m auto-cancel alarm
//
// Auth: the caller's own HttpOnly session is forwarded and verified here with the same
// JWT_Secret the rest of checkoutworker uses. Every route is additionally scoped by that
// token's `client_id` (or, for customer routes, by the token's email / telegram chat id),
// so a section Worker can never read another tenant's data — even if it asks.

import { verifyJwt, extractToken } from './jwt.js';
import { clientIdFromPayload } from './jwt.js';
import { readShardRecords, writeShardRecord, deleteShardRecords } from './shard-registry.js';
import { syncInvoiceStatus } from './invoice-sync.js';
import { customerObjectName, isValidCustomerIdentity } from './customer-state-core.js';
import { readBrandRecord, normalizeBrandCode } from '../../shared/brandStore.js';
import { buildPayUrl, currentTimestamp } from './signature.js';
import { paylinkKey, savePaylink, validatePaylinkPayload } from './paylink.js';

export const SECTION_BRIDGE_PREFIX = '/internal/section/';

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function readBody(request) {
  try {
    const raw = await request.text();
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return null;
  }
}

function text(value, max = 160) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function shardStub(env, name, className) {
  const namespace = env?.[name];
  if (!namespace || typeof namespace.idFromName !== 'function') return null;
  try {
    return namespace.get(namespace.idFromName(className));
  } catch {
    return null;
  }
}

function customerStub(env, objectName) {
  const namespace = env?.CUSTOMER_STATE_OBJECT;
  if (!namespace || typeof namespace.idFromName !== 'function' || !objectName) return null;
  try {
    return namespace.get(namespace.idFromName(objectName));
  } catch {
    return null;
  }
}

// The token must be a real session. `client_id` is required for dashboard routes; the
// customer routes only need the email / telegram identity.
async function requireSession(request, env, { clientScoped = true } = {}) {
  const token = extractToken(request);
  const payload = token ? await verifyJwt(token, env?.JWT_Secret) : null;
  if (!payload) return { error: json({ ok: false, error: 'unauthorized', message: 'Sign in first.' }, 401) };
  const clientId = clientIdFromPayload(payload);
  const email = text(payload.sub, 200).toLowerCase();
  const telegramChatId = text(payload.telegram_chat_id, 32);
  if (clientScoped && !clientId) {
    return { error: json({ ok: false, error: 'missing_client_id', message: 'This session has no client id.' }, 400) };
  }
  return { clientId, email, telegramChatId, payload };
}

function tenantMismatch(session, body) {
  const wanted = text(body?.client_id, 120).toLowerCase();
  if (wanted && session.clientId && wanted !== session.clientId) {
    return json({ ok: false, error: 'cross_tenant_denied', message: 'This record belongs to another client.' }, 403);
  }
  return null;
}

function identityMismatch(session, body) {
  const identity = text(body?.identity, 220);
  if (!isValidCustomerIdentity(identity)) {
    return json({ ok: false, error: 'invalid_identity', message: 'The customer identity is not valid.' }, 400);
  }
  const wantedEmail = text(body?.email, 200).toLowerCase();
  if (wantedEmail && wantedEmail !== session.email) {
    return json({ ok: false, error: 'cross_customer_denied', message: 'This customer record belongs to another account.' }, 403);
  }
  if (session.telegramChatId && !identity.endsWith(`tg:${session.telegramChatId}`) && identity.startsWith('tg:')) {
    return json({ ok: false, error: 'cross_customer_denied', message: 'This Telegram account belongs to another customer.' }, 403);
  }
  if (identity.startsWith('email:') && identity.slice(6) !== session.email) {
    return json({ ok: false, error: 'cross_customer_denied', message: 'This customer record belongs to another account.' }, 403);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Dashboard invoice / inventory routes
// ---------------------------------------------------------------------------

async function handleInvoiceList(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const result = await readShardRecords(env, {
    kind: 'invoice',
    clientId: session.clientId,
    brandId: text(body.brand_id, 120),
    limit: Number(body.limit) || 200,
  });
  return json({ ok: true, rows: result.rows || [], manifest: result.manifest || null });
}

async function handleInvoicePut(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const record = body.record && typeof body.record === 'object' ? body.record : null;
  if (!record?.id && !record?.invoice_no) {
    return json({ ok: false, error: 'missing_record', message: 'An invoice record is required.' }, 400);
  }
  const id = text(record.id || record.invoice_no, 128);
  const write = await writeShardRecord(env, {
    kind: 'invoice',
    clientId: session.clientId,
    record: {
      ...record,
      id,
      invoice_no: text(record.invoice_no || id, 128),
      client_id: session.clientId,
      brand_id: text(body.brand_id || record.brand_id, 120),
      updated_at: new Date().toISOString(),
    },
  });
  if (!write.ok) return json({ ok: false, error: write.error || 'write_failed' }, 502);
  return json({ ok: true, invoice: { ...record, id }, shard_index: write.shard_index, rolled: write.rolled });
}

async function handleInvoiceStatus(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const status = text(body.status, 20).toLowerCase();
  if (!status) return json({ ok: false, error: 'missing_status' }, 400);
  const invoiceNo = text(body.invoice_no || body.id, 128);
  if (!invoiceNo) return json({ ok: false, error: 'missing_invoice_no' }, 400);

  const existing = await readShardRecords(env, {
    kind: 'invoice',
    clientId: session.clientId,
    brandId: text(body.brand_id, 120),
    limit: 500,
  });
  const record = (existing.rows || []).find((row) => (
    String(row.id || '') === invoiceNo
    || String(row.invoice_no || '') === invoiceNo
    || String(row.order_id || '') === invoiceNo
  ));
  if (!record) return json({ ok: false, error: 'invoice_not_found' }, 404);

  const PAID_TARGET = new Set(['paid', 'verified', 'completed']);
  const ALREADY_VERIFIED = new Set(['paid', 'verified', 'completed', 'free_grant']);
  const currentStatus = text(record.status, 24).toLowerCase();
  if (PAID_TARGET.has(status) && !ALREADY_VERIFIED.has(currentStatus)) {
    const candidateTrx = text(body.trx_id || body.patch?.trx_id || record.trx_id || '', 64);
    const brandCode = text(record.brand_unique_code || body.brand_id || record.brand_id, 80);
    const namespace = env?.CLIENT_MFS_OBJECT;
    if (!candidateTrx || !namespace || typeof namespace.idFromName !== 'function') {
      return json({
        ok: false,
        error: 'verification_required',
        message: 'Cannot mark an invoice paid without real server-side payment verification.',
      }, 403);
    }
    const stub = namespace.get(namespace.idFromName(session.clientId));
    if (typeof stub?.submitTrxId !== 'function') {
      return json({
        ok: false,
        error: 'verification_required',
        message: 'Payment verification service is unavailable.',
      }, 403);
    }
    const verifyRes = await stub.submitTrxId({
      clientId: session.clientId,
      brandId: brandCode,
      invoiceNo: text(record.invoice_no || record.id, 128),
      trxId: candidateTrx,
      payableAmount: Number(record.payable_amount ?? record.amount ?? 0),
      methodGroup: record.method_group || 'personal',
    });
    if (!verifyRes?.ok || !verifyRes?.verified) {
      return json({
        ok: false,
        error: verifyRes?.error || 'verification_failed',
        message: 'Payment TrxID could not be verified against received payment records.',
      }, 403);
    }
    return json({
      ok: true,
      invoice: {
        ...record,
        status: 'paid',
        trx_id: verifyRes.trx_id || candidateTrx,
        updated_at: new Date().toISOString(),
      },
      verified: true,
    });
  }

  const sync = await syncInvoiceStatus(env, {
    clientId: session.clientId,
    brandId: text(body.brand_id || record.brand_id, 120),
    brandCode: text(record.brand_unique_code, 80),
    invoiceNo: text(record.invoice_no || record.id, 128),
    order: record,
    status,
    patch: {
      ...(body.patch && typeof body.patch === 'object' ? body.patch : {}),
      cancel_reason: text(body.cancel_reason, 80),
    },
  });
  const invoice = {
    ...record,
    status,
    cancel_reason: text(body.cancel_reason, 80),
    updated_at: new Date().toISOString(),
  };
  return json({ ok: true, invoice, sync: sync.results || {} });
}

async function handleInvoiceDelete(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const ids = Array.isArray(body.ids) ? body.ids : [body.id].filter(Boolean);
  const result = await deleteShardRecords(env, { kind: 'invoice', clientId: session.clientId, ids });
  if (!result.ok) return json({ ok: false, error: result.error || 'delete_failed' }, 400);
  return json({ ok: true, removed: result.removed });
}

async function handleInvoiceUnlink(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const linkId = text(body.payment_link_id, 128);
  if (!linkId) return json({ ok: false, error: 'missing_payment_link_id' }, 400);
  const existing = await readShardRecords(env, {
    kind: 'invoice',
    clientId: session.clientId,
    brandId: text(body.brand_id, 120),
    limit: 500,
  });
  let updated = 0;
  for (const record of existing.rows || []) {
    if (String(record.payment_link_id || '') !== linkId) continue;
    const write = await writeShardRecord(env, {
      kind: 'invoice',
      clientId: session.clientId,
      record: { ...record, payment_link_id: '', updated_at: new Date().toISOString() },
    });
    if (write.ok) updated += 1;
  }
  return json({ ok: true, updated });
}


async function handleInventoryList(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const result = await readShardRecords(env, {
    kind: 'inventory',
    clientId: session.clientId,
    brandId: text(body.brand_id, 120),
    limit: Number(body.limit) || 200,
  });
  return json({ ok: true, rows: result.rows || [], manifest: result.manifest || null });
}

async function handleInventoryPut(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const record = body.record && typeof body.record === 'object' ? body.record : null;
  const id = text(record?.id || record?.slug, 128);
  if (!record || !id) return json({ ok: false, error: 'missing_record' }, 400);
  const write = await writeShardRecord(env, {
    kind: 'inventory',
    clientId: session.clientId,
    record: { ...record, id, client_id: session.clientId, brand_id: text(body.brand_id || record.brand_id, 120) },
  });
  if (!write.ok) return json({ ok: false, error: write.error || 'write_failed' }, 502);
  return json({ ok: true, record: { ...record, id }, shard_index: write.shard_index });
}

async function handleMfsStatus(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const namespace = env?.CLIENT_MFS_OBJECT;
  if (!namespace || typeof namespace.idFromName !== 'function') {
    return json({ ok: false, error: 'mfs_object_unavailable' }, 503);
  }
  const stub = namespace.get(namespace.idFromName(session.clientId));
  const brand = await stub.status({ brandId: text(body.brand_id, 120) });
  return json({ ok: true, brand });
}

async function handleBrandInvoices(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const brandCode = text(body.brand_unique_code, 80);
  if (!brandCode) return json({ ok: false, error: 'missing_brand_unique_code' }, 400);
  const stub = shardStub(env, 'BRAND_INVOICE_OBJECT', brandCode);
  if (!stub) return json({ ok: false, error: 'brand_invoice_unavailable' }, 503);
  const result = await stub.listInvoices({ status: text(body.status, 20), limit: Number(body.limit) || 100 });
  return json({ ok: true, invoices: result?.invoices || [], brand_unique_code: brandCode });
}


// ---------------------------------------------------------------------------
// Customer portal routes (CustomerStateObject)
// ---------------------------------------------------------------------------

async function handleCustomerOrders(env, session, body) {
  const mismatch = identityMismatch(session, body);
  if (mismatch) return mismatch;
  const objectName = customerObjectName(text(body.brand_id, 120), text(body.identity, 220));
  const stub = customerStub(env, objectName);
  if (!stub) return json({ ok: false, error: 'customer_object_unavailable' }, 503);
  const result = await stub.listOrders({ status: text(body.status, 20), limit: Number(body.limit) || 200 });
  return json({
    ok: true,
    orders: result?.orders || [],
    access: result?.access || [],
    alarm_at: result?.alarm_at || 0,
  });
}

async function handleCustomerOrderCreate(env, session, body) {
  const mismatch = identityMismatch(session, body);
  if (mismatch) return mismatch;
  const order = body.order && typeof body.order === 'object' ? body.order : null;
  if (!order) return json({ ok: false, error: 'missing_order' }, 400);
  const brandId = text(body.brand_id, 120);
  const identity = text(body.identity, 220);
  const objectName = customerObjectName(brandId, identity);
  const stub = customerStub(env, objectName);
  if (!stub) return json({ ok: false, error: 'customer_object_unavailable' }, 503);

  const result = await stub.upsertOrder({
    order,
    identity,
    email: text(body.email, 200).toLowerCase(),
    telegram_chat_id: text(body.telegram_chat_id, 32),
    brand: {
      brand_id: brandId,
      brand_unique_code: text(body.brand_unique_code, 80),
      client_id: text(body.client_id, 120).toLowerCase(),
    },
  });
  if (!result?.ok) return json({ ok: false, error: result?.error || 'order_create_failed' }, 400);
  return json({
    ok: true,
    order: result.order,
    auto_cancel_at: result.auto_cancel_at || '',
    alarm_at: result.alarm_at || 0,
    invoice_synced: result.invoice_synced === true,
  });
}

async function handleCustomerCancel(env, session, body) {
  const mismatch = identityMismatch(session, body);
  if (mismatch) return mismatch;
  const objectName = customerObjectName(text(body.brand_id, 120), text(body.identity, 220));
  const stub = customerStub(env, objectName);
  if (!stub) return json({ ok: false, error: 'customer_object_unavailable' }, 503);
  const result = await stub.cancelOrder({
    order_id: text(body.order_id, 128),
    reason: text(body.reason, 80) || 'customer_cancelled',
  });
  if (!result?.ok) {
    return json({
      ok: false,
      error: result?.error || 'order_cancel_failed',
      message: result?.error === 'order_not_cancellable'
        ? 'A verified or paid order can no longer be cancelled.'
        : 'The order could not be cancelled.',
    }, 400);
  }
  return json({
    ok: true,
    order: result.order,
    already: result.already === true,
    invoice_synced: result.invoice_synced === true,
    stock_released: result.stock_released === true,
    alarm_at: result.alarm_at || 0,
  });
}

async function handleCustomerClaim(env, session, body) {
  const mismatch = identityMismatch(session, body);
  if (mismatch) return mismatch;
  const objectName = customerObjectName(text(body.brand_id, 120), text(body.identity, 220));
  const stub = customerStub(env, objectName);
  if (!stub) return json({ ok: false, error: 'customer_object_unavailable' }, 503);
  const result = await stub.claimCourse({
    course_id: text(body.course_id, 120),
    order_id: text(body.order_id, 128),
  });
  if (!result?.ok) return json({ ok: false, error: result?.error || 'access_claim_failed' }, 400);
  return json({ ok: true, access: result.access });
}


// ---------------------------------------------------------------------------
// Payment Link sync (canonical BRAND_KV `paylink:{brand_unique_code}:{link_id}`)
// ---------------------------------------------------------------------------

async function resolveOwnedBrand(env, session, body) {
  const brandCode = normalizeBrandCode(body?.brand_unique_code || '');
  if (!brandCode) return { error: json({ ok: false, error: 'missing_brand_unique_code', message: 'brand_unique_code is required.' }, 400) };
  const brand = await readBrandRecord(env, brandCode);
  if (!brand.registered) return { error: json({ ok: false, error: 'unknown_brand', message: 'This brand is not registered.' }, 404) };
  if (brand.clientId && String(brand.clientId).toLowerCase() !== session.clientId.toLowerCase()) {
    return { error: json({ ok: false, error: 'cross_tenant_denied', message: 'This brand belongs to another client.' }, 403) };
  }
  return { brandCode, brand };
}

async function handlePaylinkUpsert(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const resolved = await resolveOwnedBrand(env, session, body);
  if (resolved.error) return resolved.error;
  if (!env?.HMAC_SECRET) {
    return json({ ok: false, error: 'hmac_secret_not_configured', message: 'HMAC_SECRET is not configured.' }, 503);
  }

  const input = body?.paylink && typeof body.paylink === 'object' ? body.paylink : body;
  const validated = validatePaylinkPayload(input, resolved.brand, env);
  if (!validated.ok) {
    return json({ ok: false, error: validated.error.code, message: validated.error.message }, validated.error.status);
  }
  const saved = await savePaylink(env, validated.paylink);
  if (!saved.ok) {
    return json({ ok: false, error: saved.error, message: 'Paylink storage is not configured.' }, 503);
  }
  const signed = await buildPayUrl(env, env.HMAC_SECRET, {
    brandUniqueCode: resolved.brandCode,
    linkId: validated.paylink.link_id,
    payableAmount: validated.paylink.payable_amount,
    ts: currentTimestamp(),
  });
  return json({
    ok: true,
    link_id: validated.paylink.link_id,
    brand_unique_code: resolved.brandCode,
    pay_url: signed.url,
    sig: signed.sig,
    ts: signed.ts,
    paylink: validated.paylink,
  });
}

async function handlePaylinkDelete(env, session, body) {
  const mismatch = tenantMismatch(session, body);
  if (mismatch) return mismatch;
  const resolved = await resolveOwnedBrand(env, session, body);
  if (resolved.error) return resolved.error;
  const linkId = text(body?.link_id, 64);
  if (!linkId) return json({ ok: false, error: 'missing_link_id', message: 'link_id is required.' }, 400);
  if (!env?.BRAND_KV) return json({ ok: false, error: 'brand_kv_not_configured' }, 503);
  await env.BRAND_KV.delete(paylinkKey(resolved.brandCode, linkId));
  return json({ ok: true, deleted: linkId, brand_unique_code: resolved.brandCode });
}

// ---------------------------------------------------------------------------
// Router
// ---------------------------------------------------------------------------

const ROUTES = Object.freeze({
  '/internal/section/invoices/list': { handler: handleInvoiceList, clientScoped: true },
  '/internal/section/invoices/put': { handler: handleInvoicePut, clientScoped: true },
  '/internal/section/invoices/status': { handler: handleInvoiceStatus, clientScoped: true },
  '/internal/section/invoices/delete': { handler: handleInvoiceDelete, clientScoped: true },
  '/internal/section/invoices/unlink': { handler: handleInvoiceUnlink, clientScoped: true },
  '/internal/section/inventory/list': { handler: handleInventoryList, clientScoped: true },
  '/internal/section/inventory/put': { handler: handleInventoryPut, clientScoped: true },
  '/internal/section/mfs/status': { handler: handleMfsStatus, clientScoped: true },
  '/internal/section/brand-invoices/list': { handler: handleBrandInvoices, clientScoped: true },
  '/internal/section/paylinks/upsert': { handler: handlePaylinkUpsert, clientScoped: true },
  '/internal/section/paylinks/delete': { handler: handlePaylinkDelete, clientScoped: true },
  '/internal/section/customer/orders': { handler: handleCustomerOrders, clientScoped: false },
  '/internal/section/customer/order': { handler: handleCustomerOrderCreate, clientScoped: false },
  '/internal/section/customer/cancel': { handler: handleCustomerCancel, clientScoped: false },
  '/internal/section/customer/claim': { handler: handleCustomerClaim, clientScoped: false },
});

export function isSectionBridgePath(pathname) {
  return typeof pathname === 'string' && pathname.startsWith(SECTION_BRIDGE_PREFIX);
}

export async function handleSectionBridge(request, env) {
  const url = new URL(request.url);
  const route = ROUTES[url.pathname];
  if (!route) return json({ ok: false, error: 'not_found' }, 404);
  if (request.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const body = await readBody(request);
  if (body === null) return json({ ok: false, error: 'invalid_json' }, 400);

  const session = await requireSession(request, env, { clientScoped: route.clientScoped });
  if (session.error) return session.error;

  try {
    return await route.handler(env, session, body);
  } catch (error) {
    return json({ ok: false, error: 'internal_error', message: String(error?.message || error).slice(0, 180) }, 500);
  }
}

export default { SECTION_BRIDGE_PREFIX, isSectionBridgePath, handleSectionBridge };

