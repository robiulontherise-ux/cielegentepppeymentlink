// Auto-courier decision + signature shared by the No-Code Middle Worker (booking) and
// checkoutworker (hand-off after an order is created / paid).
//
// Courier switches are OFF unless the merchant explicitly turns them ON, so an existing
// product never starts booking real parcels just because a field is missing.

export const COURIER_SWITCH_BY_TYPE = Object.freeze({
  physical_cod: 'full_cod',
  just_form: 'full_cod',
  physical_advance: 'partial_cod',
  physical_full_payment: 'prepaid',
  prepaid: 'prepaid',
});

export function courierSwitchOn(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

// `product_type` decides which per-type switch applies.
export function shouldAutoBook(productType, courierAuto) {
  const key = COURIER_SWITCH_BY_TYPE[String(productType || '').trim().toLowerCase()];
  if (!key) return { auto: false, switch: '', reason: 'product_type_not_shippable' };
  const switches = courierAuto && typeof courierAuto === 'object' ? courierAuto : {};
  const on = courierSwitchOn(switches[key]);
  return { auto: on, switch: key, reason: on ? 'auto_on' : 'auto_off' };
}

export function courierAutoSignatureText({ brand = '', orderId = '', productType = '', ts = '' } = {}) {
  return `courier-auto|${String(brand || '').trim()}|${String(orderId || '').trim().slice(0, 128)}|${String(productType || '').trim().slice(0, 40)}|${String(ts || '').trim().slice(0, 20)}`;
}

export async function signCourierAuto(secret, fields) {
  const { hmacSha256Hex } = await import('./checkoutSignature.js');
  return hmacSha256Hex(secret, courierAutoSignatureText(fields));
}

export async function verifyCourierAuto(secret, fields, signature) {
  if (!secret || !signature) return false;
  const { hmacSha256Hex, timingSafeEqualHex } = await import('./checkoutSignature.js');
  const expected = await hmacSha256Hex(secret, courierAutoSignatureText(fields));
  return timingSafeEqualHex(expected, signature);
}
