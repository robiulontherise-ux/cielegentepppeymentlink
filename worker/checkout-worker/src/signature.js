// Checkout URL signing for checkoutworker.
// Re-exports the single shared canonical helper so apiworker and checkoutworker can
// never drift apart.

import {
  buildSignaturePayload,
  createSignedQuery,
  currentTimestamp,
  normalizeAmount,
  normalizeTimestamp,
  signCheckoutSignature,
  timingSafeEqualHex,
  verifyCheckoutSignature,
} from '../../shared/checkoutSignature.js';

export {
  buildSignaturePayload,
  createSignedQuery,
  currentTimestamp,
  normalizeAmount,
  normalizeTimestamp,
  signCheckoutSignature,
  timingSafeEqualHex,
  verifyCheckoutSignature,
};

export const PAYLINK_MAX_AGE_SECONDS = 0; // paylinks are permanent
export const INVOICE_LINK_MAX_AGE_SECONDS = 0; // invoice links live as long as the KV record
export const SHORT_LINK_MAX_AGE_SECONDS = 15 * 60;

export function checkoutOrigin(env) {
  const host = String(env?.CHECKOUT_HOST || 'checkout.socialagent.site')
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  return `https://${host}`;
}

// Signed `/pay/{brand}/{link_id}?sig=&ts=` URL for a payment link.
export async function buildPayUrl(env, secret, { brandUniqueCode, linkId, payableAmount, ts }) {
  const stamp = ts || currentTimestamp();
  const sig = await signCheckoutSignature(
    { channel: 'pay', brandUniqueCode, recordId: linkId, payableAmount, ts: stamp },
    secret,
  );
  const url = `${checkoutOrigin(env)}/pay/${encodeURIComponent(brandUniqueCode)}/${encodeURIComponent(linkId)}?sig=${sig}&ts=${stamp}`;
  return { url, sig, ts: stamp };
}

// Signed `/web/{brand}/{invoice_no}?sig=&ts=` URL.
export async function buildWebUrl(env, secret, { brandUniqueCode, invoiceNo, payableAmount, ts }) {
  const stamp = ts || currentTimestamp();
  const sig = await signCheckoutSignature(
    { channel: 'web', brandUniqueCode, recordId: invoiceNo, payableAmount, ts: stamp },
    secret,
  );
  const url = `${checkoutOrigin(env)}/web/${encodeURIComponent(brandUniqueCode)}/${encodeURIComponent(invoiceNo)}?sig=${sig}&ts=${stamp}`;
  return { url, sig, ts: stamp };
}

// Signed `/social/{brand}/{order_id}?sig=&ts=` URL.
export async function buildSocialUrl(env, secret, { brandUniqueCode, orderId, payableAmount, ts }) {
  const stamp = ts || currentTimestamp();
  const sig = await signCheckoutSignature(
    { channel: 'social', brandUniqueCode, recordId: orderId, payableAmount, ts: stamp },
    secret,
  );
  const url = `${checkoutOrigin(env)}/social/${encodeURIComponent(brandUniqueCode)}/${encodeURIComponent(orderId)}?sig=${sig}&ts=${stamp}`;
  return { url, sig, ts: stamp };
}

// A signature is checked with expiry disabled for permanent links, and with a
// 15-minute window for short-lived API calls (invoice creation from the pay page).
export async function verifySignedLink(secret, { channel, brandUniqueCode, recordId, payableAmount, sig, ts, maxAgeSeconds }) {
  return verifyCheckoutSignature(
    { channel, brandUniqueCode, recordId, payableAmount, ts },
    sig,
    secret,
    { maxAgeSeconds: maxAgeSeconds === undefined ? INVOICE_LINK_MAX_AGE_SECONDS : maxAgeSeconds },
  );
}
