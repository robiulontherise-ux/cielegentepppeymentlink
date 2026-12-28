// HTML/JSON escaping helpers shared by the gateway Worker and the server-side CAPI
// fan-out. Every value that reaches markup MUST go through one of these helpers.

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

// Escape a value for text nodes and quoted attribute values.
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

// Escape a JSON string so it can be embedded inside <script type="application/json">.
// `<` must never survive: a payload such as "</script><script>alert(1)</script>"
// would otherwise close the script element.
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

// Remove control characters and clamp length before a value is stored/rendered.
export function sanitizeText(value, maxLength = 512) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLength);
}

// Only absolute http(s) URLs survive; javascript:/data: payloads are dropped.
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

// HTMLRewriter handler that deletes an element entirely.
export function removeElementHandler() {
  return {
    element(element) {
      element.remove();
    },
  };
}

export default {
  escapeHtml,
  escapeJsonForScript,
  serializeJsonLd,
  sanitizeText,
  normalizeUrl,
  removeElementHandler,
};
