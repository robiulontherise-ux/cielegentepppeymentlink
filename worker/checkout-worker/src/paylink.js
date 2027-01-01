// Payment-link (paylink) validation + BRAND_KV storage for checkoutworker.
//
//   paylink:{brand_unique_code}:{link_id} -> paylink JSON (TTL)
//
// A paylink is created by a signed-in brand owner through POST /api/paylinks/create
// (JWT_Secret verified). `publicPaylink()` never exposes webhook URLs or secrets.

import { sanitizeText } from './html.js';
import { safeUrl } from './http.js';
import {
  PRODUCT_TYPES,
  ECOMMERCE_PAYMENT_MODES,
  isDigitalOrCourseItem,
  normalizePaymentModes,
  resolveAdvanceAmount,
  normalizeDeliveryFees,
  normalizeDeliveryZone,
  normalizeProductCategory,
} from './product.js';
import { paylinkTtlSeconds } from './invoice.js';
import {
  DEFAULT_VARIANT_DELIVERY_ZONES,
  normalizeVariantConfig,
} from '../../shared/productVariants.js';
import { normalizeSuccessPage } from '../../shared/successPage.js';

const LINK_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const FIELD_NAME_RE = /^[a-z0-9_]{1,40}$/;
const CURRENCY_RE = /^[A-Z]{3,5}$/;
const TELEGRAM_CHAT_RE = /^@?[A-Za-z0-9_-]{4,64}$|^-?[0-9]{4,20}$/;
const PROVIDER_RE = /^[a-z0-9_]{2,32}$/;
const FIELD_TYPES = Object.freeze(['text', 'email', 'tel', 'number', 'textarea', 'select']);
const MAX_FIELDS = 20;

export const DEFAULT_FIELDS = Object.freeze([
  { name: 'customer_name', label: 'Your name', type: 'text', required: false, placeholder: '', options: [] },
  { name: 'customer_phone', label: 'Phone number', type: 'tel', required: false, placeholder: '', options: [] },
  { name: 'customer_email', label: 'Email', type: 'email', required: false, placeholder: '', options: [] },
]);

export function paylinkKey(brandCode, linkId) {
  return `paylink:${brandCode}:${linkId}`;
}

export function normalizeRequireLogin(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

export function normalizeFields(rawFields) {
  if (!Array.isArray(rawFields)) return [...DEFAULT_FIELDS];
  const out = [];
  const seen = new Set();
  for (const entry of rawFields.slice(0, MAX_FIELDS)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawKey = sanitizeText(entry.key || entry.field_key || entry.name, 40).toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (!FIELD_NAME_RE.test(rawKey) || seen.has(rawKey)) continue;
    const type = sanitizeText(entry.type, 12).toLowerCase();
    const options = Array.isArray(entry.options)
      ? entry.options.map((option) => sanitizeText(option, 60)).filter(Boolean).slice(0, 20)
      : [];
    seen.add(rawKey);
    out.push({
      key: rawKey,
      name: rawKey,
      label: sanitizeText(entry.label || entry.display_label, 60) || rawKey,
      type: FIELD_TYPES.includes(type) ? type : 'text',
      required: entry.required === true || entry.required === 'true',
      placeholder: sanitizeText(entry.placeholder, 60),
      options: type === 'select' ? options : [],
    });
  }
  return out.length ? out : [...DEFAULT_FIELDS];
}

function randomLinkId() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return `pl_${out}`;
}

export function validatePaylinkPayload(body, brand = {}, env = {}) {
  const title = sanitizeText(body.title, 120);
  if (!title) return { ok: false, error: { status: 400, code: 'missing_title', message: 'title is required.' } };

  const amountRaw = body.payable_amount ?? body.amount;
  const amount = Number(amountRaw);
  if (!Number.isFinite(amount) || amount < 0) {
    return {
      ok: false,
      error: { status: 400, code: 'invalid_payable_amount', message: 'payable_amount must be zero or a positive number.' },
    };
  }

  const currencyInput = sanitizeText(body.currency, 8).toUpperCase();
  const currency = CURRENCY_RE.test(currencyInput)
    ? currencyInput
    : (CURRENCY_RE.test(brand.currency || '') ? brand.currency : String(env.DEFAULT_CURRENCY || 'BDT').toUpperCase());

  const productType = sanitizeText(body.product_type, 32).toLowerCase() || 'digital';
  if (!PRODUCT_TYPES.includes(productType)) {
    return {
      ok: false,
      error: {
        status: 400,
        code: 'invalid_product_type',
        message: `product_type must be one of ${PRODUCT_TYPES.join(', ')}.`,
      },
    };
  }

  const linkIdInput = sanitizeText(body.link_id, 64);
  if (linkIdInput && !LINK_ID_RE.test(linkIdInput)) {
    return {
      ok: false,
      error: { status: 400, code: 'invalid_link_id', message: 'link_id may only contain letters, numbers, _ and -.' },
    };
  }

  const telegramChatId = sanitizeText(body.telegram_chat_id ?? body.telegramChatId, 64);
  if (telegramChatId && !TELEGRAM_CHAT_RE.test(telegramChatId)) {
    return {
      ok: false,
      error: { status: 400, code: 'invalid_telegram_chat_id', message: 'telegram_chat_id is not valid.' },
    };
  }

  const provider = sanitizeText(body.provider ?? body.mfs_provider, 32).toLowerCase();
  if (provider && !PROVIDER_RE.test(provider)) {
    return { ok: false, error: { status: 400, code: 'invalid_provider', message: 'provider is not a valid MFS provider id.' } };
  }
  const senderPhone = sanitizeText(body.sender_phone ?? body.senderPhone, 20).replace(/\D/g, '');
  if (senderPhone && !/^[0-9]{6,20}$/.test(senderPhone)) {
    return { ok: false, error: { status: 400, code: 'invalid_sender_phone', message: 'sender_phone must be 6-20 digits.' } };
  }

  const now = new Date().toISOString();
  // A No-Code EdTech site may still sell ecommerce products (books / merch), so the
  // category is stored explicitly per link instead of being inferred later.
  const brandSiteType = sanitizeText(brand?.raw?.site_type ?? brand?.siteType, 16).toLowerCase();
  const productCategory = normalizeProductCategory(
    body.product_category ?? body.productCategory ?? body.category,
    brandSiteType === 'edtech' ? 'edtech' : 'ecommerce',
  );
  const hasVariantsInput = Array.isArray(body.variants) && body.variants.length > 0;
  const rawDeliveryZones = body.delivery_zones || (hasVariantsInput ? DEFAULT_VARIANT_DELIVERY_ZONES : body.delivery_fees);
  const customZonesSource = Array.isArray(rawDeliveryZones?.custom_zones)
    ? rawDeliveryZones.custom_zones
    : (Array.isArray(body.delivery_fees?.custom_zones) ? body.delivery_fees.custom_zones : []);
  const deliveryZone = normalizeDeliveryZone(body.delivery_zone ?? body.deliveryZone, customZonesSource);
  const baseAmount = Math.round(amount * 100) / 100;
  const variantCfg = normalizeVariantConfig({
    slider_interval_ms: body.slider_interval_ms,
    sold_badge: body.sold_badge,
    stock_status: body.stock_status,
    show_trust_accordion: body.show_trust_accordion,
    product_details: body.product_details,
    trust_points: body.trust_points,
    order_instructions: body.order_instructions,
    order_video_url: body.order_video_url,
    delivery_zones: rawDeliveryZones,
    variants: body.variants,
    customer_fields: body.customer_fields || body.fields,
  }, baseAmount);
  const rawDeliveryFees = body.delivery_fees ?? body.deliveryFees ?? (
    hasVariantsInput ? { ...variantCfg.delivery_zones, free: 0 } : brand?.raw?.delivery_fees
  );
  const deliveryFees = normalizeDeliveryFees(
    variantCfg.delivery_zones.custom_zones && !rawDeliveryFees?.custom_zones
      ? { ...rawDeliveryFees, custom_zones: variantCfg.delivery_zones.custom_zones }
      : rawDeliveryFees,
  );
  const itemTypeNorm = sanitizeText(body.item_type, 16).toLowerCase();
  const courseIdNorm = sanitizeText(body.course_id, 60).toLowerCase();
  const isDigitalItem = isDigitalOrCourseItem({
    productType,
    productCategory,
    courseId: courseIdNorm,
    itemType: itemTypeNorm,
  });
  const requestedRawModes = Array.isArray(body.payment_modes) ? body.payment_modes : null;
  if (isDigitalItem && (productType === 'physical_cod' || productType === 'physical_advance')) {
    return {
      ok: false,
      error: {
        status: 400,
        code: 'cod_not_allowed_for_digital',
        message: 'Cash on Delivery and Advance COD are never allowed for digital or course products.',
      },
    };
  }
  if (isDigitalItem && requestedRawModes && requestedRawModes.some((m) => ['advance_cod', 'full_cod', 'partial_advance'].includes(String(m || '').trim().toLowerCase()))) {
    return {
      ok: false,
      error: {
        status: 400,
        code: 'cod_not_allowed_for_digital',
        message: 'Cash on Delivery and Advance COD are never allowed for digital or course products.',
      },
    };
  }
  const paymentModes = normalizePaymentModes(requestedRawModes, {
    productType,
    productCategory,
    courseId: courseIdNorm,
    itemType: itemTypeNorm,
  }).filter((m) => ECOMMERCE_PAYMENT_MODES.includes(m));
  const advanceTypeRaw = sanitizeText(body.advance_type ?? body.advanceType, 16).toLowerCase();
  const advanceType = advanceTypeRaw === 'percent' ? 'percent' : 'fixed';
  const advanceAmountRaw = Number(body.advance_amount ?? body.advanceAmount ?? 0);
  const advanceAmount = Number.isFinite(advanceAmountRaw) && advanceAmountRaw >= 0
    ? Math.round(advanceAmountRaw * 100) / 100
    : 0;
  const advanceValueRaw = Number(body.advance_value ?? body.advanceValue ?? 0);
  const advanceValue = Number.isFinite(advanceValueRaw) && advanceValueRaw >= 0
    ? Math.round(advanceValueRaw * 100) / 100
    : 0;
  if (!isDigitalItem && paymentModes.includes('advance_cod') && (advanceValue > 0 || advanceAmount > 0)) {
    const checkTotal = baseAmount > 0 ? baseAmount : 0;
    const advCheck = resolveAdvanceAmount({
      total: checkTotal,
      advanceType,
      advanceValue: advanceValue > 0 ? advanceValue : advanceAmount,
      advanceAmount,
    });
    if (!advCheck.ok) {
      return {
        ok: false,
        error: {
          status: 400,
          code: advCheck.error,
          message: advanceType === 'percent'
            ? 'Advance percentage must be greater than 0 and less than 100.'
            : 'Advance amount must be greater than 0 and less than total.',
        },
      };
    }
  }
  return {
    ok: true,
    paylink: {
      link_id: linkIdInput || randomLinkId(),
      brand_unique_code: brand.brandUniqueCode,
      title,
      description: sanitizeText(body.description, 1000),
      image_url: safeUrl(body.image_url ?? body.imageUrl),
      payable_amount: baseAmount,
      advance_amount: advanceAmount,
      advance_type: advanceType,
      advance_value: advanceValue > 0 ? advanceValue : (advanceType === 'fixed' && advanceAmount > 0 ? advanceAmount : 0),
      payment_modes: paymentModes,
      currency,
      product_category: productCategory,
      product_type: isDigitalItem ? 'digital' : productType,
      delivery_zone: deliveryZone,
      delivery_fees: deliveryFees,
      ...(hasVariantsInput ? {
        delivery_zones: variantCfg.delivery_zones,
        variants: variantCfg.variants,
        slider_interval_ms: variantCfg.slider_interval_ms,
        sold_badge: variantCfg.sold_badge,
        stock_status: variantCfg.stock_status,
        show_trust_accordion: variantCfg.show_trust_accordion,
        product_details: variantCfg.product_details,
        trust_points: variantCfg.trust_points,
        order_instructions: variantCfg.order_instructions,
        order_video_url: variantCfg.order_video_url,
      } : {}),
      // Coupons are enabled for BOTH ecommerce and edtech checkouts.
      coupon_enabled: body.coupon_enabled === false ? false : true,
      fields: normalizeFields(body.fields ?? (hasVariantsInput ? variantCfg.customer_fields : undefined)),
      require_login: normalizeRequireLogin(body.require_login ?? body.requireLogin),
      // Personal MFS verification modes (brand defaults apply when omitted).
      verify_phone: normalizeRequireLogin(body.verify_phone ?? body.verifyPhone),
      verify_trx_id: normalizeRequireLogin(body.verify_trx_id ?? body.verifyTrxId),
      provider,
      sender_phone: senderPhone,
      // EdTech fulfilment metadata (course access + Telegram group delivery).
      item_type: sanitizeText(body.item_type, 16).toLowerCase(),
      item_id: sanitizeText(body.item_id, 128),
      course_id: sanitizeText(body.course_id, 60).toLowerCase(),
      webhook_url: safeUrl(body.webhook_url ?? body.webhookUrl),
      success_url: safeUrl(body.success_url ?? body.successUrl),
      telegram_chat_id: telegramChatId,
      drive_url: safeUrl(body.drive_url ?? body.driveUrl),
      ...(body.success_page && typeof body.success_page === 'object'
        ? { success_page: normalizeSuccessPage(body.success_page) }
        : {}),
      status: 'active',
      created_at: now,
      updated_at: now,
    },
  };
}

export async function savePaylink(env, paylink) {
  const kv = env?.BRAND_KV;
  if (!kv) return { ok: false, error: 'brand_kv_not_configured' };
  await kv.put(paylinkKey(paylink.brand_unique_code, paylink.link_id), JSON.stringify(paylink), {
    expirationTtl: paylinkTtlSeconds(env),
  });
  return { ok: true };
}

export async function readPaylink(env, brandCode, linkId) {
  const kv = env?.BRAND_KV;
  if (!kv || !brandCode || !linkId) return null;
  try {
    const raw = await kv.get(paylinkKey(brandCode, linkId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.status && parsed.status !== 'active') return null;
    return parsed;
  } catch {
    return null;
  }
}

export function publicPaylink(paylink) {
  if (!paylink) return null;
  return {
    link_id: paylink.link_id,
    brand_unique_code: paylink.brand_unique_code,
    title: paylink.title,
    description: paylink.description || '',
    image_url: paylink.image_url || '',
    payable_amount: paylink.payable_amount,
    currency: paylink.currency,
    product_category: paylink.product_category || 'ecommerce',
    product_type: paylink.product_type,
    delivery_zone: paylink.delivery_zone || '',
    delivery_fees: normalizeDeliveryFees(paylink.delivery_fees),
    coupon_enabled: paylink.coupon_enabled !== false,
    fields: Array.isArray(paylink.fields) ? paylink.fields : [...DEFAULT_FIELDS],
    require_login: paylink.require_login === true,
    verify_phone: paylink.verify_phone === true,
    verify_trx_id: paylink.verify_trx_id === true,
    provider: paylink.provider || '',
    sender_phone: paylink.sender_phone || '',
    course_id: paylink.course_id || '',
    success_url: paylink.success_url || '',
    ...(Number(paylink.advance_amount) > 0 ? { advance_amount: Number(paylink.advance_amount) } : {}),
    ...(paylink.advance_type ? { advance_type: paylink.advance_type === 'percent' ? 'percent' : 'fixed' } : {}),
    ...(Number(paylink.advance_value) > 0 ? { advance_value: Number(paylink.advance_value) } : {}),
    payment_modes: normalizePaymentModes(paylink.payment_modes, {
      productType: paylink.product_type,
      productCategory: paylink.product_category,
      courseId: paylink.course_id || '',
      itemType: paylink.item_type || '',
    }),
    ...(Array.isArray(paylink.variants) && paylink.variants.length > 0 ? {
      variants: paylink.variants,
      delivery_zones: paylink.delivery_zones || DEFAULT_VARIANT_DELIVERY_ZONES,
      slider_interval_ms: Number(paylink.slider_interval_ms) || 0,
      sold_badge: paylink.sold_badge || '',
      stock_status: paylink.stock_status || 'in_stock',
      show_trust_accordion: paylink.show_trust_accordion !== false,
      product_details: paylink.product_details || '',
      trust_points: Array.isArray(paylink.trust_points) ? paylink.trust_points : [],
      order_instructions: paylink.order_instructions || '',
      order_video_url: paylink.order_video_url || '',
    } : {}),
    ...(paylink.success_page && typeof paylink.success_page === 'object'
      ? { success_page: normalizeSuccessPage(paylink.success_page) }
      : {}),
  };
}

