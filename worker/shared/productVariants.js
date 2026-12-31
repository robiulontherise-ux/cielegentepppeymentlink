// Shared multi-variant product configuration, delivery-zone defaults, and
// server-authoritative order-item validation (zero runtime/CF dependencies).
//
// Used by:
//   - nocode-middle-worker (post normalization, paylink sync, courier handoff)
//   - checkoutworker       (paylink validation, server-side invoice pricing, courier slip)
//
// Security rules:
//   - Only https:// URLs are accepted for variant images and order videos.
//   - Client-submitted unit_price/totals are never trusted: validateOrderItems()
//     always recomputes prices from the stored variant/size config and rejects
//     tampered unit_price values when explicitly provided.

export const VARIANT_SLIDER_INTERVALS = Object.freeze([0, 1000, 2000, 3000, 5000]);
export const VARIANT_STOCK_STATUSES = Object.freeze(['in_stock', 'low_stock', 'out_of_stock']);

// Default BD delivery charges for multi-variant storefront products.
export const DEFAULT_VARIANT_DELIVERY_ZONES = Object.freeze({
  inside_dhaka: 70,
  sub_dhaka: 100,
  outside_dhaka: 120,
});

export const DEFAULT_CUSTOMER_FIELDS = Object.freeze([
  { name: 'customer_name', label: 'Your name', type: 'text', required: true, placeholder: 'Full name', options: [] },
  { name: 'customer_phone', label: 'Phone number', type: 'tel', required: true, placeholder: '01XXXXXXXXX', options: [] },
  { name: 'customer_address', label: 'Delivery address', type: 'textarea', required: true, placeholder: 'House, road, area, district', options: [] },
]);

const FIELD_TYPES = Object.freeze(['text', 'email', 'tel', 'number', 'textarea', 'select']);
const MAX_VARIANTS = 30;
const MAX_SIZES_PER_VARIANT = 20;
const MAX_TRUST_POINTS = 12;
const MAX_CUSTOMER_FIELDS = 16;

export function roundVariantMoney(value) {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? Math.round(num * 100) / 100 : 0;
}

export function cleanVariantText(value, max = 160) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max);
}

export function cleanVariantMultiline(value, max = 4000) {
  return String(value ?? '').replace(/\r\n/g, '\n').trim().slice(0, max);
}

export function safeVariantHttpsUrl(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

export function normalizeVariantId(value, fallbackIndex = 0) {
  const clean = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return clean || `v-${fallbackIndex + 1}`;
}

export function normalizeSliderIntervalMs(value) {
  const num = Math.round(Number(value));
  if (!Number.isFinite(num) || num <= 0) return 0;
  return VARIANT_SLIDER_INTERVALS.includes(num) ? num : 3000;
}

export function normalizeVariantStockStatus(value) {
  const raw = String(value ?? '').trim().toLowerCase();
  return VARIANT_STOCK_STATUSES.includes(raw) ? raw : 'in_stock';
}

const BUILTIN_ZONE_KEYS = new Set(['inside_dhaka', 'sub_dhaka', 'outside_dhaka', 'free']);
const MAX_CUSTOM_ZONES = 20;

export function normalizeCustomDeliveryZones(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const entry of input.slice(0, MAX_CUSTOM_ZONES)) {
    if (!entry || typeof entry !== 'object') continue;
    const label = cleanVariantText(entry.label ?? entry.name, 60);
    if (!label) continue;
    const rawKey = String(entry.key ?? label)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
    if (!rawKey || BUILTIN_ZONE_KEYS.has(rawKey) || seen.has(rawKey)) continue;
    seen.add(rawKey);
    out.push({
      key: rawKey,
      label,
      fee: roundVariantMoney(entry.fee ?? entry.charge ?? entry.amount ?? 0),
    });
  }
  return out;
}

export function normalizeVariantDeliveryZones(input, fallback = DEFAULT_VARIANT_DELIVERY_ZONES) {
  const src = input && typeof input === 'object' ? input : {};
  const fb = fallback && typeof fallback === 'object' ? fallback : DEFAULT_VARIANT_DELIVERY_ZONES;
  const pick = (key) => {
    const raw = src[key];
    if (raw === undefined || raw === null || raw === '') {
      const fbNum = Number(fb[key]);
      return Number.isFinite(fbNum) && fbNum >= 0 ? roundVariantMoney(fbNum) : DEFAULT_VARIANT_DELIVERY_ZONES[key];
    }
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? roundVariantMoney(num) : DEFAULT_VARIANT_DELIVERY_ZONES[key];
  };
  const customZones = normalizeCustomDeliveryZones(
    src.custom_zones !== undefined ? src.custom_zones : fb.custom_zones,
  );
  return {
    inside_dhaka: pick('inside_dhaka'),
    sub_dhaka: pick('sub_dhaka'),
    outside_dhaka: pick('outside_dhaka'),
    ...(customZones.length > 0 ? { custom_zones: customZones } : {}),
  };
}

export function normalizeCustomerFields(rawFields, { useDefaults = false } = {}) {
  if (!Array.isArray(rawFields)) {
    return useDefaults ? DEFAULT_CUSTOMER_FIELDS.map((f) => ({ ...f, options: [] })) : [];
  }
  const out = [];
  const seen = new Set();
  for (const entry of rawFields.slice(0, MAX_CUSTOMER_FIELDS)) {
    if (!entry || typeof entry !== 'object') continue;
    const rawName = String(entry.name || entry.label || '').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    const name = rawName.slice(0, 40);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const typeRaw = String(entry.type || 'text').trim().toLowerCase();
    const type = FIELD_TYPES.includes(typeRaw) ? typeRaw : 'text';
    const options = Array.isArray(entry.options)
      ? entry.options.map((opt) => cleanVariantText(opt, 60)).filter(Boolean).slice(0, 20)
      : [];
    out.push({
      name,
      label: cleanVariantText(entry.label || name, 60) || name,
      type,
      required: entry.required === true || entry.required === 'true',
      placeholder: cleanVariantText(entry.placeholder, 80),
      options: type === 'select' ? options : [],
    });
  }
  if (!out.length && useDefaults) {
    return DEFAULT_CUSTOMER_FIELDS.map((f) => ({ ...f, options: [] }));
  }
  return out;
}

export function normalizeProductVariants(rawVariants, basePrice = 0) {
  if (!Array.isArray(rawVariants)) return [];
  const base = roundVariantMoney(basePrice);
  const out = [];
  const seenIds = new Set();
  for (let i = 0; i < Math.min(rawVariants.length, MAX_VARIANTS); i += 1) {
    const item = rawVariants[i];
    if (!item || typeof item !== 'object') continue;
    const label = cleanVariantText(item.label || item.name || '', 80);
    if (!label) continue;
    let id = normalizeVariantId(item.id || label, i);
    while (seenIds.has(id)) id = `${id.slice(0, 42)}-${i + 1}`;
    seenIds.add(id);

    const hasPrice = item.price !== undefined && item.price !== null && item.price !== '';
    const parsedPrice = hasPrice ? Number(item.price) : NaN;
    const price = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? roundVariantMoney(parsedPrice) : base;

    const sizes = [];
    const seenSizes = new Set();
    if (Array.isArray(item.sizes)) {
      for (const s of item.sizes.slice(0, MAX_SIZES_PER_VARIANT)) {
        const sizeLabel = typeof s === 'string'
          ? cleanVariantText(s, 24)
          : cleanVariantText(s?.size || s?.label || '', 24);
        if (!sizeLabel) continue;
        const sizeKey = sizeLabel.toLowerCase();
        if (seenSizes.has(sizeKey)) continue;
        seenSizes.add(sizeKey);

        const row = { size: sizeLabel };
        if (s && typeof s === 'object') {
          if (s.price_override !== undefined && s.price_override !== null && s.price_override !== '') {
            const po = Number(s.price_override);
            if (Number.isFinite(po) && po >= 0) row.price_override = roundVariantMoney(po);
          }
          if (s.stock !== undefined && s.stock !== null && s.stock !== '') {
            const st = Math.trunc(Number(s.stock));
            if (Number.isFinite(st) && st >= -1) row.stock = st;
          }
        }
        sizes.push(row);
      }
    }

    out.push({
      id,
      label,
      image_url: safeVariantHttpsUrl(item.image_url || item.image || ''),
      price,
      sizes,
    });
  }
  return out;
}

export function normalizeTrustPoints(input) {
  if (Array.isArray(input)) {
    return input.map((p) => cleanVariantText(p, 160)).filter(Boolean).slice(0, MAX_TRUST_POINTS);
  }
  if (typeof input === 'string') {
    return input.split(/\r?\n/).map((p) => cleanVariantText(p, 160)).filter(Boolean).slice(0, MAX_TRUST_POINTS);
  }
  return [];
}

export function normalizeVariantConfig(input = {}, basePrice = 0) {
  const src = input && typeof input === 'object' ? input : {};
  const variants = normalizeProductVariants(src.variants, basePrice);
  const deliveryZones = normalizeVariantDeliveryZones(src.delivery_zones || src.delivery_fees);
  return {
    slider_interval_ms: normalizeSliderIntervalMs(src.slider_interval_ms),
    sold_badge: cleanVariantText(src.sold_badge, 40),
    stock_status: normalizeVariantStockStatus(src.stock_status),
    show_trust_accordion: src.show_trust_accordion !== false && src.show_trust_accordion !== 'false',
    product_details: cleanVariantMultiline(src.product_details, 4000),
    trust_points: normalizeTrustPoints(src.trust_points),
    order_instructions: cleanVariantMultiline(src.order_instructions, 3000),
    order_video_url: safeVariantHttpsUrl(src.order_video_url),
    delivery_zones: deliveryZones,
    variants,
    customer_fields: normalizeCustomerFields(src.customer_fields, { useDefaults: variants.length > 0 }),
  };
}

export function resolveVariantUnitPrice(variant, sizeLabel = '', fallbackPrice = 0) {
  const base = roundVariantMoney(variant?.price ?? fallbackPrice);
  const wantedSize = String(sizeLabel || '').trim().toLowerCase();
  if (wantedSize && Array.isArray(variant?.sizes)) {
    const matched = variant.sizes.find((s) => String(s?.size || '').trim().toLowerCase() === wantedSize);
    if (matched && matched.price_override !== undefined && matched.price_override !== null && Number.isFinite(Number(matched.price_override))) {
      return roundVariantMoney(matched.price_override);
    }
  }
  return base;
}

const MAX_ORDER_ITEMS = 30;
const MAX_ITEM_QTY = 99;

// Validates client-submitted cart items strictly against server-stored `variants`.
// Always computes `unit_price` and `line_total` server-side. If the client sends
// a `unit_price` that disagrees with the server price, returns `price_mismatch`.
export function validateOrderItems(rawItems, variants, basePrice = 0) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, error: 'missing_order_items', message: 'Please select at least one product item.' };
  }
  const catalog = normalizeProductVariants(variants, basePrice);
  if (!catalog.length) {
    return { ok: false, error: 'variants_not_configured', message: 'This product does not have variants configured.' };
  }
  if (rawItems.length > MAX_ORDER_ITEMS) {
    return { ok: false, error: 'too_many_items', message: `At most ${MAX_ORDER_ITEMS} line items are allowed per order.` };
  }

  const byId = new Map(catalog.map((v) => [v.id, v]));
  const items = [];
  let itemsTotal = 0;

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') {
      return { ok: false, error: 'invalid_order_item', message: 'Each order item must be an object.' };
    }
    const variantId = normalizeVariantId(entry.variant_id || entry.id || '', -1);
    const variant = byId.get(variantId);
    if (!variant) {
      return { ok: false, error: 'invalid_variant', message: `Unknown product variant: ${cleanVariantText(entry.variant_id || entry.id || '', 48)}` };
    }

    const qty = Math.trunc(Number(entry.qty ?? entry.quantity ?? 1));
    if (!Number.isFinite(qty) || qty < 1 || qty > MAX_ITEM_QTY) {
      return { ok: false, error: 'invalid_qty', message: `Item quantity must be between 1 and ${MAX_ITEM_QTY}.` };
    }

    const requestedSize = cleanVariantText(entry.size || '', 24);
    let matchedSize = null;
    if (Array.isArray(variant.sizes) && variant.sizes.length > 0) {
      if (!requestedSize) {
        return { ok: false, error: 'missing_size', message: `Please select a size for ${variant.label}.` };
      }
      matchedSize = variant.sizes.find((s) => s.size.toLowerCase() === requestedSize.toLowerCase()) || null;
      if (!matchedSize) {
        return { ok: false, error: 'invalid_size', message: `Invalid size "${requestedSize}" for ${variant.label}.` };
      }
      if (matchedSize.stock !== undefined && matchedSize.stock === 0) {
        return { ok: false, error: 'variant_out_of_stock', message: `${variant.label} (${matchedSize.size}) is out of stock.` };
      }
      if (matchedSize.stock !== undefined && matchedSize.stock > 0 && qty > matchedSize.stock) {
        return { ok: false, error: 'insufficient_stock', message: `Only ${matchedSize.stock} left for ${variant.label} (${matchedSize.size}).` };
      }
    }

    const canonicalSize = matchedSize ? matchedSize.size : requestedSize;
    const serverUnitPrice = resolveVariantUnitPrice(variant, canonicalSize, basePrice);

    // Reject explicit price tampering instead of silently accepting a forged amount.
    if (entry.unit_price !== undefined && entry.unit_price !== null && entry.unit_price !== '') {
      const clientUnitPrice = Number(entry.unit_price);
      if (!Number.isFinite(clientUnitPrice) || Math.abs(clientUnitPrice - serverUnitPrice) > 0.01) {
        return {
          ok: false,
          error: 'price_mismatch',
          message: `Price mismatch for ${variant.label}${canonicalSize ? ` (${canonicalSize})` : ''}. Please refresh and try again.`,
        };
      }
    }

    const lineTotal = roundVariantMoney(serverUnitPrice * qty);
    itemsTotal = roundVariantMoney(itemsTotal + lineTotal);
    items.push({
      variant_id: variant.id,
      variant_label: variant.label,
      image_url: safeVariantHttpsUrl(variant.image_url),
      size: canonicalSize,
      qty,
      unit_price: serverUnitPrice,
      line_total: lineTotal,
    });
  }

  return { ok: true, items, items_total: itemsTotal };
}

export function sanitizeStoredOrderItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems.slice(0, MAX_ORDER_ITEMS)
    .filter((entry) => entry && typeof entry === 'object')
    .map((entry) => {
      const qty = Math.max(1, Math.min(MAX_ITEM_QTY, Math.trunc(Number(entry.qty ?? entry.quantity ?? 1) || 1)));
      const unitPrice = roundVariantMoney(entry.unit_price ?? entry.price ?? 0);
      return {
        variant_id: cleanVariantText(entry.variant_id || entry.id || '', 48),
        variant_label: cleanVariantText(entry.variant_label || entry.label || '', 80),
        image_url: safeVariantHttpsUrl(entry.image_url || ''),
        size: cleanVariantText(entry.size || '', 24),
        qty,
        unit_price: unitPrice,
        line_total: roundVariantMoney(entry.line_total ?? unitPrice * qty),
      };
    })
    .filter((entry) => entry.variant_label || entry.variant_id);
}

export function formatOrderItemsNote(items, maxLen = 200) {
  const list = sanitizeStoredOrderItems(items);
  if (!list.length) return '';
  return list
    .map((item) => {
      const sizePart = item.size ? ` (${item.size})` : '';
      return `${item.variant_label || item.variant_id}${sizePart} x${item.qty}`;
    })
    .join(', ')
    .slice(0, maxLen);
}
