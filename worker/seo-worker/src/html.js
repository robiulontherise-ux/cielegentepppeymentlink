// HTML/JSON escaping helpers. Every SEO value MUST pass through these before it is
// injected into the mother site's <head>.

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

// `<` is always escaped: "</script><script>alert(1)</script>" inside JSON-LD would
// otherwise break out of the script element.
export function escapeJsonForScript(json) {
  return String(json)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function serializeJsonLd(value) {
  return escapeJsonForScript(JSON.stringify(value));
}

export function sanitizeText(value, maxLength = 512) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

export function normalizeUrl(value, maxLength = 2048) {
  const raw = sanitizeText(value, maxLength);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function normalizeHostname(value) {
  if (typeof value !== 'string') return '';
  let host = value.trim().toLowerCase();
  if (!host) return '';
  host = host.replace(/^https?:\/\//i, '').split('/')[0].split('?')[0];
  host = host.replace(/:\d+$/, '').replace(/\.$/, '');
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) ? host : '';
}

// A single HTMLRewriter element handler that deletes the matched element.
export const removeElement = {
  element(element) {
    element.remove();
  },
};
