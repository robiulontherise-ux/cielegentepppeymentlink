// Shared payment-method configuration (`platform:pay-methods` KV).
//
// - bangla_qr / nagad : QR image + Download QR (NO address copy button).
// - rizon             : QR image + Address/ID copy + Copy Amount (NO Download QR button).
// - redotpay          : QR image + Download QR + Address/ID copy + Copy Amount.
//
// Used by accessmaintainworker (admin upload/config) and billingworker (invoice
// page rendering). The QR binary lives in R2 `SITE_ASSETS`; only its public URL
// is stored in KV. No secret is ever stored or returned here.

import { buildPaymentGuides, normalizeBanglaQrGuide } from './supportGuides.js';

export const PAY_METHODS_KV_KEY = 'platform:pay-methods';
export const PAY_METHOD_KEYS = Object.freeze(['bangla_qr', 'nagad', 'rizon', 'redotpay']);
export const QR_ONLY_METHODS = Object.freeze(['bangla_qr', 'nagad']);
export const ADDRESS_METHODS = Object.freeze(['rizon', 'redotpay']);
export const DEFAULT_QR_MAX_BYTES = 300 * 1024;
export const DEFAULT_SITE_ASSETS_BASE = 'https://brand-assets.socialagent.site';

const DEFAULT_LABELS = Object.freeze({
  bangla_qr: 'Bangla QR',
  nagad: 'Nagad',
  rizon: 'Rizon',
  redotpay: 'RedotPay',
});

function text(value, max = 300) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizePayMethodKey(value) {
  const key = text(value, 32).toLowerCase();
  return PAY_METHOD_KEYS.includes(key) ? key : '';
}

export function siteAssetsBase(env) {
  return text(env?.PAY_METHODS_PUBLIC_BASE_URL || env?.SITE_ASSETS_PUBLIC_BASE_URL, 200).replace(/\/+$/, '') || DEFAULT_SITE_ASSETS_BASE;
}

export function qrAssetKey(method, extension = 'png') {
  const key = normalizePayMethodKey(method) || 'nagad';
  return `pay-methods/${key}/qr.${text(extension, 8) || 'png'}`;
}

export function qrPublicUrl(env, method) {
  const key = normalizePayMethodKey(method) || 'nagad';
  return `${siteAssetsBase(env)}/${qrAssetKey(key)}`;
}

function normalizeMethodEntry(entry, method) {
  const source = entry && typeof entry === 'object' ? entry : {};
  return {
    method,
    label: text(source.label, 60) || DEFAULT_LABELS[method],
    enabled: source.enabled === false ? false : true,
    qr_image_url: text(source.qr_image_url || source.qr_url, 500),
    address: text(source.address, 200),
    account_id: text(source.account_id || source.id_value, 200),
    updated_at: text(source.updated_at, 40),
  };
}

export function normalizePayMethods(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const input = source.methods && typeof source.methods === 'object' ? source.methods : source;
  const methods = {};
  for (const method of PAY_METHOD_KEYS) {
    methods[method] = normalizeMethodEntry(input?.[method], method);
  }
  return {
    methods,
    // The Super Admin's own `Social Agent Billing` brand. An SMS for this brand is
    // routed to billingworker, never to a client's Personal MFS matcher.
    platform_billing_brand_id: text(source.platform_billing_brand_id, 80),
    // Editable Bangla QR guide shown by the payment page Guide button. Rizon and
    // RedotPay guides are hardcoded in shared/supportGuides.js.
    bangla_qr_guide_text: normalizeBanglaQrGuide(source.bangla_qr_guide_text),
    updated_at: text(source.updated_at, 40),
  };
}

// Public view consumed by billingworker's payment page. `copy_address` is FALSE
// for the QR-only methods (Bangla QR / Nagad) — the page never renders an address
// copy button there.
export function publicPayMethods(raw) {
  const config = normalizePayMethods(raw);
  const guides = buildPaymentGuides(config);
  return PAY_METHOD_KEYS.map((method) => {
    const entry = config.methods[method];
    return {
      method,
      label: entry.label,
      enabled: entry.enabled,
      qr_image_url: entry.qr_image_url,
      address: ADDRESS_METHODS.includes(method) ? entry.address : '',
      account_id: ADDRESS_METHODS.includes(method) ? entry.account_id : '',
      copy_address: ADDRESS_METHODS.includes(method) && Boolean(entry.address || entry.account_id),
      copy_amount: true,
      download_qr: method !== 'rizon',
      // Guide copy for the payment page (Bangla QR editable, Rizon/RedotPay hardcoded).
      guide: guides[method] || null,
    };
  });
}

export function mergePayMethod(raw, method, patch = {}) {
  const key = normalizePayMethodKey(method);
  if (!key) return { ok: false, error: 'invalid_method', config: normalizePayMethods(raw) };
  const config = normalizePayMethods(raw);
  const current = config.methods[key];
  const next = {
    ...current,
    label: text(patch.label, 60) || current.label,
    enabled: patch.enabled === undefined ? current.enabled : patch.enabled !== false,
    qr_image_url: patch.qr_image_url === undefined ? current.qr_image_url : text(patch.qr_image_url, 500),
    address: patch.address === undefined ? current.address : text(patch.address, 200),
    account_id: patch.account_id === undefined ? current.account_id : text(patch.account_id, 200),
    updated_at: new Date().toISOString(),
  };
  config.methods[key] = next;
  return {
    ok: true,
    error: '',
    config: {
      methods: config.methods,
      platform_billing_brand_id: patch.platform_billing_brand_id === undefined
        ? config.platform_billing_brand_id
        : text(patch.platform_billing_brand_id, 80),
      bangla_qr_guide_text: patch.bangla_qr_guide_text === undefined
        ? config.bangla_qr_guide_text
        : normalizeBanglaQrGuide(patch.bangla_qr_guide_text),
      updated_at: next.updated_at,
    },
  };
}

// Accepts `data:image/png;base64,...` (png / jpeg / webp) and enforces a size cap.
export function parseImageDataUrl(dataUrl, { maxBytes = DEFAULT_QR_MAX_BYTES } = {}) {
  const raw = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  const match = raw.match(/^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return { ok: false, error: 'invalid_image' };
  const contentType = match[1].toLowerCase().replace('image/jpg', 'image/jpeg');
  const binary = atob(match[2].replace(/\s+/g, ''));
  if (!binary.length) return { ok: false, error: 'empty_image' };
  if (binary.length > maxBytes) return { ok: false, error: 'image_too_large' };
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  const extension = contentType === 'image/jpeg' ? 'jpg' : contentType.split('/').pop();
  return { ok: true, error: '', contentType, bytes, extension };
}

export default {
  PAY_METHODS_KV_KEY,
  PAY_METHOD_KEYS,
  ADDRESS_METHODS,
  normalizePayMethods,
  publicPayMethods,
  mergePayMethod,
  parseImageDataUrl,
  qrAssetKey,
  qrPublicUrl,
  siteAssetsBase,
};
