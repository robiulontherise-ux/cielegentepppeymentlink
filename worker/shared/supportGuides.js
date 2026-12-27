// Payment-page guide copy.
//
// - Bangla QR: the text is editable by a Super Admin and stored in
//   `platform:pay-methods` (`bangla_qr_guide_text`).
// - Rizon / RedotPay: hardcoded Bangla guide lines (never editable).
//
// This module is dependency free so checkoutworker, billingworker,
// accessmaintainworker and the unit tests all read the exact same strings.

export const DEFAULT_BANGLA_QR_GUIDE = 'QR স্ক্যান করুন অথবা ডাউনলোড করে আপনার অ্যাপে আপলোড করুন';

export const HARDCODED_METHOD_GUIDES = Object.freeze({
  rizon: Object.freeze([
    'QR স্ক্যান করুন অথবা ডাউনলোড করে আপনার অ্যাপে আপলোড করুন',
    'ইউনিক পেমেন্ট অ্যামাউন্ট ১০ মিনিটের মধ্যে পাঠান — Rizon ও RedotPay internal transfer-এ কোনো ট্রান্সফার ফি লাগে না',
  ]),
  redotpay: Object.freeze([
    'QR স্ক্যান করুন অথবা ডাউনলোড করে আপনার অ্যাপে আপলোড করুন',
    'ইউনিক পেমেন্ট অ্যামাউন্ট ১০ মিনিটের মধ্যে পাঠান — Rizon ও RedotPay internal transfer-এ কোনো ট্রান্সফার ফি লাগে না',
  ]),
});

export const GUIDE_METHODS = Object.freeze(['bangla_qr', 'rizon', 'redotpay']);

export function normalizeBanglaQrGuide(value, max = 600) {
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() : '';
  return text.slice(0, max) || DEFAULT_BANGLA_QR_GUIDE;
}

// Public shape embedded into the checkout page and returned by
// `/api/access/pay-methods` so the dashboard preview matches the live page.
export function buildPaymentGuides(config = {}) {
  const banglaQr = normalizeBanglaQrGuide(config?.bangla_qr_guide_text);
  return {
    bangla_qr: {
      method: 'bangla_qr',
      label: 'Bangla QR',
      editable: true,
      lines: [banglaQr],
    },
    rizon: {
      method: 'rizon',
      label: 'Rizon',
      editable: false,
      lines: [...HARDCODED_METHOD_GUIDES.rizon],
    },
    redotpay: {
      method: 'redotpay',
      label: 'RedotPay',
      editable: false,
      lines: [...HARDCODED_METHOD_GUIDES.redotpay],
    },
  };
}

export default {
  DEFAULT_BANGLA_QR_GUIDE,
  HARDCODED_METHOD_GUIDES,
  GUIDE_METHODS,
  normalizeBanglaQrGuide,
  buildPaymentGuides,
};
