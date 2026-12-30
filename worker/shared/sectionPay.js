// Pay Section (Payment Hub) routes — payment numbers / gateways (with the LIVE
// `ClientMfsObject` counters), payment links, invoices, courier settings + bookings,
// notifications, Full COD and Digital Telegram.
//
// Zero Neon / zero Supabase: KV for dashboard records + the existing checkoutworker
// Durable Objects (`InvoiceStoreObject`, `BrandInvoiceObject`, `ClientMfsObject`)
// through the CHECKOUT_WORKER service binding.

import {
  assertBrandOwned,
  callCheckout,
  jsonError,
  readKvJson,
  writeKvJson,
} from './sectionRuntime.js';
import { normalizeSuccessPage } from './successPage.js';
import {
  courierSettingsView,
  deleteDocumentRow,
  invoiceView,
  listDocumentRows,
  normalizeCourierBooking,
  normalizeCourierSettings,
  normalizeDigitalTelegram,
  normalizeFullCod,
  normalizeInvoiceRecord,
  normalizeNotificationSettings,
  normalizePaymentLink,
  normalizePaymentNumber,
  patchDocumentRow,
  patchSettings,
  paymentLinkSlug,
  readSettings,
  sectionKey,
  sortRows,
  upsertDocumentRow,
} from './sectionStore.js';
import {
  BANGLA_QR_LIMIT_FIELDS,
  normalizeBanglaQrConfig,
  normalizeLimitSource,
  normalizeQrType,
  normalizeSenderNumber,
  receivingNumberGroupConflict,
  resolveQrLimits,
} from './banglaQr.js';
import { parseImageDataUrl, siteAssetsBase } from './payMethods.js';
import {
  LOCAL_PGW_IDS,
  configuredLocalGatewayIds,
  normalizeMerchantProviderId,
  publicMerchantConfigSummary,
  sanitizeMerchantConfigWrite,
  validateRequiredMerchantFields,
} from './localGateways.js';

const PAY_KV = (env) => env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;

function key(clientId, kind, brandId = '') {
  return sectionKey('pay', clientId, kind, brandId);
}

async function requireBrand(env, auth, brandId) {
  const owned = await assertBrandOwned(env, auth, brandId);
  return owned.ok ? null : owned.response;
}

function brandOf(record, brandId) {
  return {
    id: brandId,
    name: String(record?.name || record?.brand_name || ''),
    brand_unique_code: String(record?.brand_unique_code || ''),
    currency: String(record?.currency || record?.default_currency || 'BDT').toUpperCase(),
    personal_api: record?.personal_api === true,
    merchant_api: record?.merchant_api === true,
    international_api: record?.international_api === true,
    auto_courier_on_full_cod: record?.auto_courier_on_full_cod === true,
    auto_courier_on_advance: record?.auto_courier_on_advance === true,
    whatsapp_notifications_enabled: record?.whatsapp_notifications_enabled === true,
    whatsapp_social_agent_enabled: record?.whatsapp_social_agent_enabled !== false,
    ...(record?.success_page && typeof record.success_page === 'object'
      ? { success_page: normalizeSuccessPage(record.success_page) }
      : {}),
  };
}

export const LIVE_COURIER_PROVIDERS = Object.freeze(['steadfast', 'pathao', 'redx']);

function trimStr(value, max = 500) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

/**
 * Maps a `section:pay` courier settings payload into the exact schema that
 * `middle-worker/src/courier.js` reads from `BRAND_KV` key `courier:{brand_unique_code}`.
 * Blank secret fields preserve values already stored in `existing`.
 */
export function toMiddleCourierConfig(settings = {}, existing = {}, body = {}) {
  const safeExisting = existing && typeof existing === 'object' ? existing : {};
  const cfg = settings.config && typeof settings.config === 'object' ? settings.config : {};
  const rawProvider = trimStr(settings.provider || body?.provider || safeExisting.provider || '', 24).toLowerCase();
  if (!LIVE_COURIER_PROVIDERS.includes(rawProvider)) return null;

  const incomingAccessToken = trimStr(
    body?.access_token ?? cfg.access_token ?? cfg.pathao_access_token ?? cfg.redx_access_token ?? '',
    500,
  );
  const incomingApiKey = trimStr(body?.api_key ?? settings.api_key ?? '', 200);
  const incomingSecretKey = trimStr(body?.secret_key ?? settings.secret_key ?? '', 200);
  const incomingStoreId = trimStr(
    body?.store_id ?? cfg.pathao_store_id ?? cfg.store_id ?? '',
    80,
  );
  const incomingDeliveryAreaId = trimStr(
    body?.delivery_area_id ?? cfg.delivery_area_id ?? cfg.redx_delivery_area_id ?? '',
    80,
  );

  const next = {
    provider: rawProvider,
    api_key: trimStr(safeExisting.api_key, 200),
    secret_key: trimStr(safeExisting.secret_key, 200),
    store_id: trimStr(safeExisting.store_id, 80),
    access_token: trimStr(safeExisting.access_token, 500),
    delivery_area_id: trimStr(safeExisting.delivery_area_id, 80),
    paperfly_key: trimStr(safeExisting.paperfly_key, 200),
    merchant_username: trimStr(safeExisting.merchant_username, 120),
    merchant_password: trimStr(safeExisting.merchant_password, 200),
    updated_at: trimStr(settings.updated_at, 40) || new Date().toISOString(),
  };

  if (rawProvider === 'steadfast') {
    if (incomingApiKey) next.api_key = incomingApiKey;
    if (incomingSecretKey) next.secret_key = incomingSecretKey;
  } else if (rawProvider === 'pathao') {
    const token = incomingAccessToken || incomingApiKey;
    if (token) next.access_token = token;
    if (incomingStoreId) next.store_id = incomingStoreId;
  } else if (rawProvider === 'redx') {
    const token = incomingAccessToken || incomingApiKey;
    if (token) next.access_token = token;
    if (incomingDeliveryAreaId) next.delivery_area_id = incomingDeliveryAreaId;
  }

  return next;
}

function safeCourierSettingsView(settings) {
  const safeView = courierSettingsView(settings);
  if (safeView.config && typeof safeView.config === 'object') {
    const hasAccessToken = Boolean(trimStr(
      safeView.config.access_token || safeView.config.pathao_access_token || safeView.config.redx_access_token,
    ));
    const {
      access_token: _omit,
      pathao_access_token: _omitP,
      redx_access_token: _omitR,
      ...publicConfig
    } = safeView.config;
    safeView.config = publicConfig;
    safeView.has_access_token = hasAccessToken;
  }
  return safeView;
}

// Every gateway the checkout can actually offer for this brand (BRAND_KV canonical
// record + the authworker brand record), never a browser-supplied list.
export function gatewayList(record = {}) {
  const out = [];
  const push = (category, id) => {
    const safe = String(id || '').trim().toLowerCase();
    if (!safe) return;
    if (out.some((entry) => entry.category === category && entry.id === safe)) return;
    out.push({ id: safe, category });
  };
  const raw = record.active_gateways ?? record.gateways;
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry === 'string') {
        push(entry.includes('merchant') ? 'local_merchant' : 'personal_mfs', entry);
      } else if (entry && typeof entry === 'object') {
        push(String(entry.category || 'personal_mfs'), entry.id);
      }
    }
  }
  if (record.personal_api === true) push('personal_mfs', 'bkash');
  if (record.merchant_api === true) {
    const rawMerchant = String(record.merchant_provider || '').trim().toLowerCase();
    if (LOCAL_PGW_IDS.includes(rawMerchant)) {
      if (configuredLocalGatewayIds(record.merchant_config).includes(rawMerchant)) {
        push('local_merchant', rawMerchant);
      }
    } else {
      const merchantGatewayId = rawMerchant === 'nagad' || rawMerchant === 'nagad_merchant'
        ? 'nagad_merchant'
        : 'bkash_merchant';
      push('local_merchant', merchantGatewayId);
    }
  }
  for (const pgwId of configuredLocalGatewayIds(record.merchant_config)) {
    push('local_merchant', pgwId);
  }
  if (record.international_api === true) push('international', 'stripe');
  return out;
}

export const PAY_READ_ROUTES = [
  {
    method: 'GET',
    path: '/payment-numbers',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      // No brand_id = "every brand of this client" (the Gateway table lists all of them).
      if (brandId) {
        const denied = await requireBrand(env, auth, brandId);
        if (denied) return denied;
      }
      const document = await listDocumentRows(PAY_KV(env), key(clientId, 'payment_numbers'));
      const rows = document.rows.filter((row) => !brandId || String(row.brand_id || '') === brandId);
      return { ok: true, rows, updated_at: document.updated_at };
    },
  },
  {
    method: 'GET',
    path: '/gateways',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const brand = brandOf(owned.brand, brandId);
      const live = await callCheckout(env, '/internal/section/mfs/status', {
        body: { client_id: clientId, brand_id: brandId },
      });
      const document = await listDocumentRows(PAY_KV(env), key(clientId, 'payment_numbers'));
      return {
        ok: true,
        brand,
        gateways: gatewayList(owned.brand),
        merchant_summary: publicMerchantConfigSummary(owned.brand?.merchant_config),
        numbers: document.rows.filter((row) => String(row.brand_id || '') === brandId),
        live: live.ok ? live.data.brand || null : null,
      };
    },
  },
  {
    method: 'GET',
    path: '/payment-links',
    handler: async ({ env, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const document = await listDocumentRows(PAY_KV(env), key(clientId, 'payment_links'));
      const rows = document.rows.filter((row) => !brandId || String(row.brand_id || '') === brandId);
      return { ok: true, rows, updated_at: document.updated_at };
    },
  },
  {
    method: 'GET',
    path: '/invoices',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      if (brandId) {
        const denied = await requireBrand(env, auth, brandId);
        if (denied) return denied;
      }
      const limit = Math.min(Math.max(Number(query.limit) || 200, 1), 500);
      const status = String(query.status || '').trim().toLowerCase();
      const result = await callCheckout(env, '/internal/section/invoices/list', {
        body: { client_id: clientId, brand_id: brandId, limit },
      });
      if (!result.ok) return jsonError(result.status || 502, result.error || 'invoice_read_failed', 'Invoices could not be read.');
      const rows = (Array.isArray(result.data?.rows) ? result.data.rows : [])
        .map(invoiceView)
        .filter((row) => !status || row.status === status);
      return { ok: true, rows, manifest: result.data?.manifest || null };
    },
  },
  {
    method: 'GET',
    path: '/courier-settings',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const settings = await readSettings(PAY_KV(env), key(clientId, 'courier_settings', brandId), {});
      return { ok: true, settings: safeCourierSettingsView(settings) };
    },
  },
  {
    method: 'GET',
    path: '/courier-bookings',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const document = await listDocumentRows(PAY_KV(env), key(clientId, 'courier_bookings'));
      const rows = document.rows.filter((row) => String(row.brand_id || '') === brandId);
      const invoices = await callCheckout(env, '/internal/section/invoices/list', {
        body: { client_id: clientId, brand_id: brandId, limit: 200 },
      });
      const invoiceRows = invoices.ok ? (invoices.data?.rows || []).map(invoiceView) : [];
      return {
        ok: true,
        rows,
        invoices: invoiceRows.filter((row) => row.consignment_id || row.product_type === 'physical'),
      };
    },
  },
  {
    method: 'GET',
    path: '/notifications',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const settings = await readSettings(PAY_KV(env), key(clientId, 'notifications', brandId), {});
      const merged = {
        ...settings,
        whatsapp_notifications_enabled: settings.whatsapp_notifications_enabled ?? owned.brand?.whatsapp_notifications_enabled ?? false,
        whatsapp_social_agent_enabled: owned.brand?.whatsapp_social_agent_enabled !== undefined
          ? owned.brand.whatsapp_social_agent_enabled
          : (settings.whatsapp_social_agent_enabled !== undefined ? settings.whatsapp_social_agent_enabled : true),
      };
      return { ok: true, settings: normalizeNotificationSettings(merged) };
    },
  },
  {
    method: 'GET',
    path: '/full-cod',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const settings = await readSettings(PAY_KV(env), key(clientId, 'full_cod', brandId), {});
      const brand = brandOf(owned.brand, brandId);
      return {
        ok: true,
        full_cod: {
          ...normalizeFullCod({ ...brand, ...settings, brand_id: brandId }),
          included_free: brand.personal_api || brand.merchant_api || brand.international_api
            || brand.auto_courier_on_full_cod || brand.auto_courier_on_advance,
        },
      };
    },
  },
  {
    method: 'GET',
    path: '/digital-telegram',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const settings = await readSettings(PAY_KV(env), key(clientId, 'digital_telegram', brandId), {});
      return { ok: true, digital: normalizeDigitalTelegram({ ...settings, brand_id: brandId }) };
    },
  },
  {
    // Personal / Business Bangla QR config (KV `bangla_qr:{brand_unique_code}` in BRAND_KV).
    method: 'GET',
    path: '/bangla-qr',
    handler: async ({ env, auth, clientId, query }) => {
      const brandId = String(query.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const brandCode = String(owned.brand?.brand_unique_code || '').trim();
      const raw = brandCode ? await readKvJson(env?.BRAND_KV, `bangla_qr:${brandCode}`, null) : null;
      return {
        ok: true,
        brand_id: brandId,
        brand_unique_code: brandCode,
        config: normalizeBanglaQrConfig(raw),
        limit_fields: BANGLA_QR_LIMIT_FIELDS,
      };
    },
  },
];


export const PAY_WRITE_ROUTES = [
  {
    method: 'POST',
    path: '/payment-numbers',
    handler: async ({ env, auth, clientId, body }) => {
      const op = String(body?.op || 'upsert').toLowerCase();
      const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const documentKey = key(clientId, 'payment_numbers');
      if (op === 'delete') {
        const id = String(body?.id || '').trim();
        if (!id) return jsonError(400, 'missing_id', 'A payment number id is required.');
        const result = await deleteDocumentRow(PAY_KV(env), documentKey, id);
        if (!result.removed) return jsonError(404, 'row_not_found', 'This payment number does not exist.');
        return { ok: true, deleted: id };
      }
      const row = normalizePaymentNumber({ ...(body?.row || body), brand_id: brandId, client_id: clientId });
      if (!row.number) return jsonError(400, 'missing_number', 'A payment number is required.');
      if (!row.provider) return jsonError(400, 'invalid_provider', 'This MFS provider is not supported.');
      const saved = await upsertDocumentRow(PAY_KV(env), documentKey, row);
      return { ok: true, row: saved };
    },
  },
  {
    method: 'POST',
    path: '/payment-links',
    handler: async ({ env, auth, clientId, body, request }) => {
      const op = String(body?.op || 'upsert').toLowerCase();
      const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const brandCode = trimStr(owned.brand?.brand_unique_code || body?.brand_unique_code || '', 40);
      const documentKey = key(clientId, 'payment_links');
      if (op === 'delete') {
        const id = String(body?.id || '').trim();
        if (!id) return jsonError(400, 'missing_id', 'A payment link id is required.');
        const existingDoc = await listDocumentRows(PAY_KV(env), documentKey);
        const existingRow = existingDoc.rows.find((item) => String(item.id || '') === id);
        const result = await deleteDocumentRow(PAY_KV(env), documentKey, id);
        if (!result.removed) return jsonError(404, 'row_not_found', 'This payment link does not exist.');
        const linkId = trimStr(existingRow?.link_id || id, 64);
        const targetBrandCode = trimStr(existingRow?.brand_unique_code || brandCode, 40);
        if (targetBrandCode && linkId) {
          await callCheckout(env, '/internal/section/paylinks/delete', {
            request,
            body: { client_id: clientId, brand_unique_code: targetBrandCode, link_id: linkId },
          });
        }
        // Past invoices keep their history; only the link reference is cleared.
        await callCheckout(env, '/internal/section/invoices/unlink', {
          request,
          body: { client_id: clientId, brand_id: brandId, payment_link_id: id },
        });
        return { ok: true, deleted: id };
      }
      const source = { ...(body?.row || body), brand_id: brandId, client_id: clientId, brand_unique_code: brandCode };
      const normalized = normalizePaymentLink({
        ...source,
        currency: source.currency || owned.brand?.currency || 'BDT',
        product_category: source.product_category || (owned.brand?.site_type === 'edtech' ? 'edtech' : 'ecommerce'),
        slug: source.slug || paymentLinkSlug(source.product_name || source.title),
      });
      if (!normalized.product_name) return jsonError(400, 'missing_product_name', 'A product name is required.');
      if (normalized.product_type !== 'physical_cod' && !normalized.price) {
        return jsonError(400, 'invalid_price', 'A price greater than zero is required.');
      }

      const checkoutFields = normalized.custom_fields.map((field) => {
        const cleanName = field.name.toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'field';
        return {
          name: cleanName,
          label: field.name,
          type: field.type,
          required: field.required === true,
          placeholder: '',
          options: [],
        };
      });

      const paylinkPayload = {
        link_id: normalized.link_id || normalized.id,
        title: normalized.product_name,
        description: normalized.description || normalized.payment_note || '',
        image_url: normalized.product_image || '',
        payable_amount: normalized.price,
        currency: normalized.currency,
        product_category: normalized.product_category,
        product_type: normalized.product_type,
        delivery_zone: normalized.delivery_zone || '',
        delivery_fees: normalized.delivery_fees || owned.brand?.delivery_fees,
        coupon_enabled: normalized.coupon_enabled !== false,
        fields: checkoutFields.length ? checkoutFields : undefined,
        require_login: normalized.require_login === true,
        verify_phone: normalized.verify_phone === true,
        verify_trx_id: normalized.verify_trx_id === true,
        course_id: normalized.course_id || '',
        success_url: normalized.success_url || normalized.redirect_link || '',
        ...(normalized.success_page ? { success_page: normalized.success_page } : {}),
      };

      let rowToSave = normalized;
      if (brandCode) {
        const synced = await callCheckout(env, '/internal/section/paylinks/upsert', {
          request,
          body: {
            client_id: clientId,
            brand_unique_code: brandCode,
            paylink: paylinkPayload,
          },
        });
        if (!synced.ok) {
          return jsonError(
            synced.status || 502,
            synced.error || 'paylink_sync_failed',
            synced.data?.message || 'Could not sync and sign this payment link for checkout.',
          );
        }
        rowToSave = normalizePaymentLink({
          ...normalized,
          link_id: synced.data.link_id || normalized.link_id,
          brand_unique_code: synced.data.brand_unique_code || brandCode,
          pay_url: synced.data.pay_url || '',
          sig: synced.data.sig || '',
          ts: String(synced.data.ts || ''),
        });
      }

      const saved = await upsertDocumentRow(PAY_KV(env), documentKey, rowToSave);
      return { ok: true, row: saved, pay_url: saved.pay_url || '', link_id: saved.link_id || '' };
    },
  },
  {
    method: 'POST',
    path: '/invoices',
    handler: async ({ env, auth, clientId, body }) => {
      const op = String(body?.op || 'upsert').toLowerCase();
      const brandId = String(body?.brand_id || body?.row?.brand_id || body?.invoice?.brand_id || '').trim();
      if (brandId) {
        const denied = await requireBrand(env, auth, brandId);
        if (denied) return denied;
      }
      if (op === 'delete') {
        const ids = Array.isArray(body?.ids) ? body.ids : [body?.id].filter(Boolean);
        if (!ids.length) return jsonError(400, 'missing_ids', 'At least one invoice id is required.');
        const result = await callCheckout(env, '/internal/section/invoices/delete', {
          body: { client_id: clientId, brand_id: brandId, ids },
        });
        if (!result.ok) return jsonError(result.status || 502, result.error || 'invoice_delete_failed', 'Invoices could not be deleted.');
        return { ok: true, deleted: result.data?.removed || 0 };
      }
      if (op === 'status' || op === 'cancel' || op === 'verify') {
        const status = op === 'cancel'
          ? 'cancelled'
          : op === 'verify' ? 'verified' : String(body?.status || '').trim().toLowerCase();
        if (!status) return jsonError(400, 'missing_status', 'A status is required.');
        const result = await callCheckout(env, '/internal/section/invoices/status', {
          body: {
            client_id: clientId,
            brand_id: brandId,
            id: body?.id || '',
            invoice_no: body?.invoice_no || '',
            status,
            patch: body?.patch && typeof body.patch === 'object' ? body.patch : {},
            cancel_reason: String(body?.cancel_reason || 'merchant_cancelled'),
          },
        });
        if (!result.ok) return jsonError(result.status || 502, result.error || 'invoice_status_failed', 'The invoice status could not be updated.');
        return { ok: true, invoice: result.data?.invoice || null, status };
      }
      const record = normalizeInvoiceRecord({ ...(body?.row || body), brand_id: brandId, client_id: clientId });
      if (!record.invoice_no) return jsonError(400, 'missing_invoice_no', 'An invoice number is required.');
      const result = await callCheckout(env, '/internal/section/invoices/put', {
        body: { client_id: clientId, brand_id: brandId, record },
      });
      if (!result.ok) return jsonError(result.status || 502, result.error || 'invoice_write_failed', 'The invoice could not be saved.');
      return { ok: true, invoice: result.data?.invoice || record };
    },
  },
];


PAY_WRITE_ROUTES.push(
  {
    method: 'POST',
    path: '/courier-settings',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const current = await readSettings(PAY_KV(env), key(clientId, 'courier_settings', brandId), {});
      const incomingConfig = body?.config && typeof body.config === 'object' ? body.config : {};
      const currentConfig = current?.config && typeof current.config === 'object' ? current.config : {};
      const mergedConfig = { ...currentConfig, ...incomingConfig };
      // Preserve stored access_token when the client leaves the field blank.
      const accessToken = trimStr(
        body?.access_token ?? incomingConfig.access_token ?? incomingConfig.pathao_access_token ?? incomingConfig.redx_access_token ?? '',
        500,
      ) || trimStr(currentConfig.access_token, 500);
      if (accessToken) mergedConfig.access_token = accessToken;

      const settings = normalizeCourierSettings({
        ...current,
        ...body,
        config: mergedConfig,
        // An empty key field keeps the stored credential (never overwrite with "").
        api_key: String(body?.api_key || '').trim() || current.api_key || '',
        secret_key: String(body?.secret_key || '').trim() || current.secret_key || '',
        updated_at: new Date().toISOString(),
      });
      const ok = await writeKvJson(PAY_KV(env), key(clientId, 'courier_settings', brandId), settings);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The courier settings could not be saved.');

      // Sync active live provider config to BRAND_KV `courier:{brand_unique_code}` so
      // middle-worker auto-booking and 1-click "Send to Courier" read the exact same config.
      const brandCode = String(owned.brand?.brand_unique_code || '').trim();
      if (brandCode && env?.BRAND_KV) {
        const existingMiddle = await readKvJson(env.BRAND_KV, `courier:${brandCode}`, {});
        const middleConfig = toMiddleCourierConfig(settings, existingMiddle, body);
        if (middleConfig) {
          await writeKvJson(env.BRAND_KV, `courier:${brandCode}`, middleConfig);
        }
      }

      return { ok: true, settings: safeCourierSettingsView(settings) };
    },
  },
  {
    method: 'POST',
    path: '/courier-bookings',
    handler: async ({ env, auth, clientId, body }) => {
      const op = String(body?.op || 'upsert').toLowerCase();
      const brandId = String(body?.brand_id || body?.row?.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const documentKey = key(clientId, 'courier_bookings');
      if (op === 'delete') {
        const id = String(body?.id || '').trim();
        if (!id) return jsonError(400, 'missing_id', 'A booking id is required.');
        const result = await deleteDocumentRow(PAY_KV(env), documentKey, id);
        if (!result.removed) return jsonError(404, 'row_not_found', 'This booking does not exist.');
        return { ok: true, deleted: id };
      }
      const row = normalizeCourierBooking({ ...(body?.row || body), brand_id: brandId });
      if (!row.recipient_name || !row.recipient_phone) {
        return jsonError(400, 'incomplete_parcel', 'A recipient name and phone are required.');
      }
      const saved = await upsertDocumentRow(PAY_KV(env), documentKey, row);
      return { ok: true, row: saved };
    },
  },
  {
    method: 'POST',
    path: '/notifications',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const settings = normalizeNotificationSettings({
        ...(body?.settings || body),
        brand_id: brandId,
        updated_at: new Date().toISOString(),
      });
      const ok = await writeKvJson(PAY_KV(env), key(clientId, 'notifications', brandId), settings);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The notification settings could not be saved.');
      // Mirror notification switches & routing onto the canonical brand record so
      // checkoutworker (which only knows `brand_unique_code`) reads them at fulfillment.
      const mirrorPatch = {
        order_notification_email: settings.order_notification_email,
        order_notification_telegram: settings.order_notification_telegram,
        whatsapp_notifications_enabled: settings.whatsapp_notifications_enabled,
        routing_strategy: settings.routing_strategy,
        channel_priority: settings.channel_priority,
        email_subject: settings.email_subject,
        email_html_body: settings.email_html_body,
        templates: settings.templates,
        ...(body?.whatsapp_social_agent_enabled !== undefined
          ? { whatsapp_social_agent_enabled: settings.whatsapp_social_agent_enabled }
          : {}),
        updated_at: new Date().toISOString(),
      };
      const brandCode = String(owned.brand?.brand_unique_code || '').trim();
      if (brandCode) {
        const canonical = await readKvJson(env?.BRAND_KV, `brand:${brandCode}`, null);
        if (canonical && typeof canonical === 'object') {
          await writeKvJson(env?.BRAND_KV, `brand:${brandCode}`, { ...canonical, ...mirrorPatch });
        }
      }
      if (body?.whatsapp_social_agent_enabled !== undefined || body?.whatsapp_notifications_enabled !== undefined) {
        await writeKvJson(env?.BRAND_KV, `brand:${clientId}:${brandId}`, {
          ...owned.brand,
          whatsapp_notifications_enabled: settings.whatsapp_notifications_enabled,
          ...(body?.whatsapp_social_agent_enabled !== undefined
            ? { whatsapp_social_agent_enabled: settings.whatsapp_social_agent_enabled }
            : {}),
          updated_at: mirrorPatch.updated_at,
        });
      }
      return { ok: true, settings };
    },
  },
  {
    method: 'POST',
    path: '/full-cod',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const owned = await assertBrandOwned(env, auth, brandId);
      if (!owned.ok) return owned.response;
      const current = await readSettings(PAY_KV(env), key(clientId, 'full_cod', brandId), {});
      const active = body?.full_cod_active === undefined
        ? !Boolean(current.full_cod_active)
        : body.full_cod_active === true || body.full_cod_active === 'true';
      const next = normalizeFullCod({
        ...current,
        brand_id: brandId,
        full_cod_active: active,
        full_cod_expires_at: body?.full_cod_expires_at || current.full_cod_expires_at || null,
        updated_at: new Date().toISOString(),
      });
      const ok = await writeKvJson(PAY_KV(env), key(clientId, 'full_cod', brandId), next);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The Full COD state could not be saved.');
      const brand = brandOf(owned.brand, brandId);
      return {
        ok: true,
        full_cod: {
          ...next,
          included_free: brand.personal_api || brand.merchant_api || brand.international_api
            || brand.auto_courier_on_full_cod || brand.auto_courier_on_advance,
        },
      };
    },
  },
  {
    method: 'POST',
    path: '/digital-telegram',
    handler: async ({ env, auth, clientId, body }) => {
      const brandId = String(body?.brand_id || '').trim();
      const denied = await requireBrand(env, auth, brandId);
      if (denied) return denied;
      const current = await readSettings(PAY_KV(env), key(clientId, 'digital_telegram', brandId), {});
      const active = body?.telegram_active === undefined
        ? !Boolean(current.telegram_active)
        : body.telegram_active === true || body.telegram_active === 'true';
      const next = normalizeDigitalTelegram({
        ...current,
        brand_id: brandId,
        telegram_active: active,
        telegram_group_id: body?.telegram_group_id === undefined
          ? current.telegram_group_id
          : String(body.telegram_group_id || '').trim(),
        updated_at: new Date().toISOString(),
      });
      const ok = await writeKvJson(PAY_KV(env), key(clientId, 'digital_telegram', brandId), next);
      if (!ok) return jsonError(503, 'kv_write_failed', 'The Digital Telegram state could not be saved.');
      return { ok: true, digital: next };
    },
  },
);


// Toggling a service ON/OFF from the Payment Hub is also a Pay write: it never calls Neon.
export const PAY_SERVICE_ROUTE = {
  method: 'POST',
  path: '/services',
  handler: async ({ env, clientId, body }) => {
    const serviceId = String(body?.service_id || body?.id || '').trim().toLowerCase();
    if (!serviceId) return jsonError(400, 'missing_service_id', 'A service id is required.');
    const status = String(body?.status || '').toLowerCase() === 'off' ? 'off' : 'on';
    const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
    const keyName = `client:${clientId}:services`;
    const current = (await readKvJson(kv, keyName, {})) || {};
    const services = { ...(current.services || {}) };
    services[serviceId] = {
      ...(services[serviceId] || {}),
      status,
      updated_at: new Date().toISOString(),
    };
    const ok = await writeKvJson(kv, keyName, { ...current, services, updated_at: new Date().toISOString() });
    if (!ok) return jsonError(503, 'kv_write_failed', 'The service state could not be saved.');
    return { ok: true, service_id: serviceId, service: services[serviceId] };
  },
};

PAY_WRITE_ROUTES.push(PAY_SERVICE_ROUTE);

// Couriers + invoices helpers used by the frontend adapters.
export function courierParcelRows(bookings = [], invoices = []) {
  const combined = new Map();
  for (const booking of Array.isArray(bookings) ? bookings : []) {
    combined.set(String(booking.consignment_id || booking.id), booking);
  }
  for (const invoice of Array.isArray(invoices) ? invoices : []) {
    const key2 = String(invoice.consignment_id || invoice.id);
    if (combined.has(key2)) continue;
    combined.set(key2, {
      id: invoice.id,
      consignment_id: invoice.consignment_id || `COD-${String(invoice.id).slice(0, 8)}`,
      courier: invoice.courier_name || 'Pending Booking',
      recipient_name: invoice.customer_name || 'Customer',
      recipient_phone: invoice.customer_phone || invoice.sender_number || '',
      recipient_address: invoice.customer_address || 'Address in Invoice',
      cod_amount: invoice.amount || 0,
      advance_paid: invoice.advance_amount || 0,
      status: invoice.consignment_id ? invoice.courier_status || 'in_transit' : 'pending_call',
      tracking_url: invoice.tracking_url || '#',
      is_invoice_order: true,
    });
  }
  return sortRows([...combined.values()]);
}

// Brand-level settings the Payment Hub owns (merchant credentials, gateway flags,
// courier automation, verification modes). Written to BRAND_KV only — never Neon.
const BRAND_SETTING_KEYS = Object.freeze([
  'merchant_api',
  'merchant_provider',
  'merchant_config',
  'personal_api',
  'international_api',
  'auto_courier_on_full_cod',
  'auto_courier_on_advance',
  'whatsapp_notifications_enabled',
  'whatsapp_social_agent_enabled',
  'verify_phone',
  'verify_trx_id',
  'site_mode',
  'site_type',
  'success_page',
]);

export const PAY_BRAND_SETTINGS_ROUTE = {
  method: 'POST',
  path: '/brand-settings',
  handler: async ({ env, auth, clientId, body }) => {
    const brandId = String(body?.brand_id || '').trim();
    const owned = await assertBrandOwned(env, auth, brandId);
    if (!owned.ok) return owned.response;
    const removeProvider = normalizeMerchantProviderId(body?.remove_merchant_provider || '');
    const patch = {};
    for (const key of BRAND_SETTING_KEYS) {
      if (body?.[key] === undefined) continue;
      if (key === 'merchant_config') {
        const incoming = body[key] && typeof body[key] === 'object' ? body[key] : {};
        const existingCfg = owned.brand?.merchant_config && typeof owned.brand.merchant_config === 'object'
          ? owned.brand.merchant_config
          : {};
        const targetProvider = normalizeMerchantProviderId(body?.merchant_provider || '');
        if (targetProvider && incoming[targetProvider] && !removeProvider) {
          const check = validateRequiredMerchantFields(
            targetProvider,
            incoming[targetProvider],
            existingCfg[targetProvider],
          );
          if (!check.ok) return jsonError(400, 'invalid_merchant_credentials', check.message);
        }
        patch[key] = sanitizeMerchantConfigWrite(incoming, existingCfg, { removeProvider });
      } else if (key === 'merchant_provider') {
        patch[key] = String(body[key] || '').trim().toLowerCase().slice(0, 32);
      } else if (key === 'success_page') {
        patch[key] = normalizeSuccessPage(body[key]);
      } else {
        patch[key] = body[key] === true || body[key] === 'true';
      }
    }
    if (removeProvider && patch.merchant_config === undefined) {
      const existingCfg = owned.brand?.merchant_config && typeof owned.brand.merchant_config === 'object'
        ? owned.brand.merchant_config
        : {};
      patch.merchant_config = sanitizeMerchantConfigWrite({}, existingCfg, { removeProvider });
    }
    if (!Object.keys(patch).length) return jsonError(400, 'no_settings', 'No supported brand setting was sent.');
    if (patch.merchant_config && patch.merchant_api === undefined) {
      patch.merchant_api = Object.keys(patch.merchant_config).some((id) => patch.merchant_config[id]?.active !== false);
    }
    const stamp = new Date().toISOString();
    const next = { ...owned.brand, ...patch, updated_at: stamp };
    const ok = await writeKvJson(env?.BRAND_KV, `brand:${clientId}:${brandId}`, next);
    if (!ok) return jsonError(503, 'kv_write_failed', 'The brand settings could not be saved.');
    // The canonical `brand:{brand_unique_code}` record is what checkoutworker reads.
    const code = String(next.brand_unique_code || '').trim();
    if (code) {
      const canonical = await readKvJson(env?.BRAND_KV, `brand:${code}`, null);
      if (canonical) {
        await writeKvJson(env?.BRAND_KV, `brand:${code}`, { ...canonical, ...patch, updated_at: stamp });
      }
    }
    return {
      ok: true,
      brand: brandOf(next, brandId),
      merchant_summary: publicMerchantConfigSummary(next.merchant_config),
      gateways: gatewayList(next),
    };
  },
};

PAY_WRITE_ROUTES.push(PAY_BRAND_SETTINGS_ROUTE);

// Personal / Business Bangla QR: R2 QR upload + the 4 limits. Both types have a
// Download button and NEVER a Copy Address. Business is always Unlimited.
PAY_WRITE_ROUTES.push({
  method: 'POST',
  path: '/bangla-qr',
  handler: async ({ env, auth, clientId, body }) => {
    const brandId = String(body?.brand_id || '').trim();
    const owned = await assertBrandOwned(env, auth, brandId);
    if (!owned.ok) return owned.response;
    const brandCode = String(owned.brand?.brand_unique_code || '').trim();
    const qrType = normalizeQrType(body?.qr_type || body?.type || '');
    if (!brandCode || !qrType) {
      return jsonError(400, 'missing_fields', 'brand_id and qr_type are required.');
    }
    const kvKey = `bangla_qr:${brandCode}`;
    const raw = await readKvJson(env?.BRAND_KV, kvKey, null);
    const config = normalizeBanglaQrConfig(raw);
    const entry = config[qrType];
    // The merchant's own receiving number can never be stored in BOTH `personal` and
    // `business_qr` at once. `config` still holds the OTHER group's saved number here.
    if (body?.receiving_number !== undefined) {
      const number = normalizeSenderNumber(body.receiving_number);
      if (number) {
        const conflict = receivingNumberGroupConflict(config, { qrType, receivingNumber: number });
        if (conflict.conflict) {
          return jsonError(409, 'number_in_other_group', 'এই রিসিভিং নম্বরটি ইতিমধ্যেই অন্য QR গ্রুপে (personal / business_qr) সেভ করা আছে। একই নম্বর দুটোতে সেভ করা যাবে না।');
        }
      }
      entry.receiving_number = number;
    }
    if (body?.enabled !== undefined) entry.enabled = body.enabled === true || body.enabled === 'true';

    if (qrType === 'business_bangla_qr') {
      // NO Trade License is ever asked for. Enabling Business Bangla QR requires the
      // mandatory disclaimer: the merchant takes full responsibility for over-limit,
      // tax and blocked-MFS-account consequences — Social Agent takes none.
      const accepted = body?.disclaimer_accepted === true || body?.disclaimer_accepted === 'true';
      if (accepted) {
        entry.disclaimer_accepted = true;
        entry.disclaimer_accepted_at = new Date().toISOString();
      }
      if (entry.enabled === true && entry.disclaimer_accepted !== true) {
        return jsonError(400, 'disclaimer_required', 'Business Bangla QR চালু করতে বাধ্যতামূলক ডিসক্লেইমার চেকবক্সে টিক দিতে হবে (কোনো Trade License লাগবে না)।');
      }
      entry.limits = resolveQrLimits({ qrType: 'business_bangla_qr' });
    }

    if (qrType === 'personal_bangla_qr') {
      const source = normalizeLimitSource(body?.limit_source || entry.limit_source);
      const custom = {};
      for (const field of BANGLA_QR_LIMIT_FIELDS) {
        const value = Number(body?.custom_limits?.[field] ?? body?.[field]);
        custom[field] = Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0;
      }
      entry.limit_source = source;
      entry.custom_limits = custom;
      entry.limits = resolveQrLimits({ qrType, limitSource: source, custom });
    } else {
      entry.limits = resolveQrLimits({ qrType: 'business_bangla_qr' });
    }

    if (body?.image_base64 || body?.image_data_url || body?.image) {
      const bucket = env?.SITE_ASSETS;
      if (!bucket || typeof bucket.put !== 'function') {
        return jsonError(503, 'r2_not_configured', 'The SITE_ASSETS R2 binding is not configured.');
      }
      const parsed = parseImageDataUrl(body.image_base64 || body.image_data_url || body.image);
      if (!parsed.ok) return jsonError(400, parsed.error, 'Upload a PNG, JPEG or WebP QR image under 300 KB.');
      const assetKey = `bangla-qr/${brandCode}/${qrType}.${parsed.extension}`;
      try {
        await bucket.put(assetKey, parsed.bytes, {
          httpMetadata: { contentType: parsed.contentType, cacheControl: 'public, max-age=300' },
        });
      } catch {
        return jsonError(503, 'r2_upload_failed', 'The QR image could not be stored.');
      }
      entry.qr_image_url = `${siteAssetsBase(env)}/${assetKey}?v=${Date.now()}`;
    }
    entry.updated_at = new Date().toISOString();
    config[qrType] = entry;
    config.updated_at = entry.updated_at;
    const ok = await writeKvJson(env?.BRAND_KV, kvKey, config);
    if (!ok) return jsonError(503, 'kv_write_failed', 'The Bangla QR config could not be saved.');
    return { ok: true, brand_unique_code: brandCode, qr_type: qrType, config: normalizeBanglaQrConfig(config) };
  },
});

export default {
  PAY_READ_ROUTES,
  PAY_WRITE_ROUTES,
  PAY_SERVICE_ROUTE,
  PAY_BRAND_SETTINGS_ROUTE,
  gatewayList,
  courierParcelRows,
};

