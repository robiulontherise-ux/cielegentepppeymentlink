// Shared validator + helper for customizable Payment Success Page settings
// and safe public /report?invoice=... URLs (zero external dependencies).

export const SUCCESS_ANIMATIONS = Object.freeze(['none', 'fade', 'slide', 'celebrate']);
export const DEFAULT_REPORT_ORIGIN = 'https://socialagent.site';

export const DEFAULT_SUCCESS_PAGE = Object.freeze({
  show_brand_info: true,
  heading: 'Payment successful!',
  message: 'Thank you for your order. Your invoice is ready to download below.',
  accent_color: '#10b981',
  text_color: '#e2e8f0',
  bold: false,
  animation: 'fade',
});

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const INVOICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{2,127}$/;

function cleanText(value, max = 300) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanHex(value, fallback) {
  const raw = typeof value === 'string' ? value.trim() : '';
  return HEX_COLOR_RE.test(raw) ? raw.toLowerCase() : fallback;
}

function cleanBool(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 1 || value === '1') return true;
  if (value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

export function normalizeSuccessPage(raw, fallback = DEFAULT_SUCCESS_PAGE) {
  const base = fallback && typeof fallback === 'object' ? fallback : DEFAULT_SUCCESS_PAGE;
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};

  const heading = source.heading !== undefined
    ? cleanText(source.heading, 120)
    : cleanText(base.heading, 120);
  const message = source.message !== undefined
    ? cleanText(source.message, 500)
    : cleanText(base.message, 500);

  const rawAnim = typeof source.animation === 'string' ? source.animation.trim().toLowerCase() : '';
  const fallbackAnim = SUCCESS_ANIMATIONS.includes(base.animation) ? base.animation : 'none';
  const animation = SUCCESS_ANIMATIONS.includes(rawAnim) ? rawAnim : fallbackAnim;

  return {
    show_brand_info: cleanBool(source.show_brand_info, cleanBool(base.show_brand_info, true)),
    heading: heading || DEFAULT_SUCCESS_PAGE.heading,
    message: message || DEFAULT_SUCCESS_PAGE.message,
    accent_color: cleanHex(source.accent_color, cleanHex(base.accent_color, DEFAULT_SUCCESS_PAGE.accent_color)),
    text_color: cleanHex(source.text_color, cleanHex(base.text_color, DEFAULT_SUCCESS_PAGE.text_color)),
    bold: cleanBool(source.bold, cleanBool(base.bold, false)),
    animation,
  };
}

export function sanitizeReportOrigin(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return DEFAULT_REPORT_ORIGIN;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
    if (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
    }
  } catch {
    // fallback below
  }
  return DEFAULT_REPORT_ORIGIN;
}

export function safeInvoiceParam(invoiceNo) {
  const raw = cleanText(String(invoiceNo || ''), 128);
  return INVOICE_ID_RE.test(raw) ? raw : '';
}

export function buildReportUrl(invoiceNo = '', baseUrl = DEFAULT_REPORT_ORIGIN) {
  const origin = sanitizeReportOrigin(baseUrl);
  const safeId = safeInvoiceParam(invoiceNo);
  return safeId
    ? `${origin}/report?invoice=${encodeURIComponent(safeId)}`
    : `${origin}/report`;
}

export function sanitizeSupportContact(raw = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const rawPhone = cleanText(String(source.support_phone || source.phone || ''), 24).replace(/[^\d+]/g, '');
  const phone = /^\+?\d{6,18}$/.test(rawPhone) ? rawPhone : '';

  const rawWa = cleanText(String(source.support_whatsapp || source.whatsapp || ''), 24).replace(/[^\d]/g, '');
  const whatsapp = /^\d{6,18}$/.test(rawWa) ? `https://wa.me/${rawWa}` : '';

  let liveCallUrl = '';
  const candidateUrl = cleanText(String(source.live_call_url || ''), 400);
  if (candidateUrl) {
    try {
      const parsed = new URL(candidateUrl);
      if (parsed.protocol === 'https:') liveCallUrl = parsed.toString();
    } catch {
      liveCallUrl = '';
    }
  }

  return { phone, whatsapp, live_call_url: liveCallUrl };
}

export default {
  SUCCESS_ANIMATIONS,
  DEFAULT_REPORT_ORIGIN,
  DEFAULT_SUCCESS_PAGE,
  normalizeSuccessPage,
  sanitizeReportOrigin,
  safeInvoiceParam,
  buildReportUrl,
  sanitizeSupportContact,
};
