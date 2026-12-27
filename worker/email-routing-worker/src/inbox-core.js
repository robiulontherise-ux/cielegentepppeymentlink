// Pure helpers for `email-routing-worker` (no `cloudflare:workers` import, so the
// whole inbox router + MIME parser can be tested with plain `node --test`).
//
// Security notes:
//   * the inbox is keyed by the SMTP envelope recipient (report@ / info@ / support@),
//     never by a header the sender controls;
//   * only a fixed three-address allowlist creates a folder;
//   * bodies/attachments are never echoed back without an RBAC check (the router owns
//     that gate) and are stored in a private R2 bucket.

export const INBOX_DOMAIN = 'socialagent.site';
export const FOLDER_KEYS = Object.freeze(['report', 'info', 'support']);
export const FOLDER_ADDRESSES = Object.freeze({
  report: `report@${INBOX_DOMAIN}`,
  info: `info@${INBOX_DOMAIN}`,
  support: `support@${INBOX_DOMAIN}`,
});
// Addresses the legacy mailbox still accepts (the Worker used to route billing@ too).
export const LEGACY_RECIPIENTS = Object.freeze([`billing@${INBOX_DOMAIN}`]);

export const MAX_RAW_BYTES = 25 * 1024 * 1024;
export const MAX_TEXT_CHARS = 512 * 1024;
export const MAX_ATTACHMENTS = 20;
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_LIST_LIMIT = 200;
export const MAX_REPLY_CHARS = 100 * 1024;

const EMAIL_RE = /^[a-z0-9.!#$%&'*+\-/=?^_`{|}~]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/;

export function normalizeMailbox(value) {
  const address = String(value === null || value === undefined ? '' : value)
    .trim()
    .replace(/^<|>$/g, '')
    .toLowerCase();
  if (!address || address.length > 254 || /[\s,<>]/.test(address)) return '';
  return EMAIL_RE.test(address) ? address : '';
}

export function folderForRecipient(value) {
  const address = normalizeMailbox(value);
  if (!address) return '';
  const at = address.lastIndexOf('@');
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (domain !== INBOX_DOMAIN) return '';
  // Plus-addressing (`report+invoice@`) still belongs to the report@ folder.
  const base = local.split('+')[0];
  return FOLDER_KEYS.includes(base) ? base : '';
}

export function isLegacyRecipient(value) {
  return LEGACY_RECIPIENTS.includes(normalizeMailbox(value));
}

export function isRoutedRecipient(value) {
  return Boolean(folderForRecipient(value)) || isLegacyRecipient(value);
}

export function normalizeFolder(value) {
  const folder = String(value === null || value === undefined ? '' : value).trim().toLowerCase();
  return FOLDER_KEYS.includes(folder) ? folder : '';
}

// ---------- byte helpers (true 1:1 byte <-> char, unlike TextDecoder('latin1')) ----------

export function toUint8Array(value) {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (typeof value === 'string') return new TextEncoder().encode(value);
  return new Uint8Array(0);
}

export function bytesToBinaryString(bytes) {
  const input = toUint8Array(bytes);
  let out = '';
  const chunk = 0x8000;
  for (let index = 0; index < input.length; index += chunk) {
    out += String.fromCharCode.apply(null, input.subarray(index, index + chunk));
  }
  return out;
}

export function binaryStringToBytes(value) {
  const str = String(value === null || value === undefined ? '' : value);
  const out = new Uint8Array(str.length);
  for (let index = 0; index < str.length; index += 1) out[index] = str.charCodeAt(index) & 0xff;
  return out;
}

export function indexOfBytes(haystack, needle, from = 0) {
  const hay = toUint8Array(haystack);
  const pin = toUint8Array(needle);
  if (!pin.length) return -1;
  const first = pin[0];
  const limit = hay.length - pin.length;
  for (let index = Math.max(0, from); index <= limit; index += 1) {
    if (hay[index] !== first) continue;
    let offset = 1;
    while (offset < pin.length && hay[index + offset] === pin[offset]) offset += 1;
    if (offset === pin.length) return index;
  }
  return -1;
}

export function splitHeaderBodyBytes(bytes) {
  const input = toUint8Array(bytes);
  for (let index = 0; index < input.length; index += 1) {
    if (
      input[index] === 0x0d && input[index + 1] === 0x0a
      && input[index + 2] === 0x0d && input[index + 3] === 0x0a
    ) {
      return { headerBytes: input.subarray(0, index), bodyBytes: input.subarray(index + 4) };
    }
    if (input[index] === 0x0a && input[index + 1] === 0x0a) {
      return { headerBytes: input.subarray(0, index), bodyBytes: input.subarray(index + 2) };
    }
  }
  return { headerBytes: input, bodyBytes: new Uint8Array(0) };
}

// ---------- headers ----------

export function parseHeaders(headerText) {
  const lines = [];
  for (const line of String(headerText === null || headerText === undefined ? '' : headerText).split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && lines.length) lines[lines.length - 1] += ` ${line.trim()}`;
    else lines.push(line);
  }
  const headers = [];
  for (const line of lines) {
    if (!line) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    headers.push({ name: line.slice(0, colon).trim().toLowerCase(), value: line.slice(colon + 1).trim() });
  }
  return headers;
}

export function headerValue(headers, name) {
  const key = String(name || '').toLowerCase();
  const found = (Array.isArray(headers) ? headers : []).find((entry) => entry?.name === key);
  return found ? String(found.value || '') : '';
}

export function parseContentType(value) {
  const [type, ...rest] = String(value === null || value === undefined ? '' : value).split(';');
  const params = {};
  for (const piece of rest) {
    const eq = piece.indexOf('=');
    if (eq <= 0) continue;
    const key = piece.slice(0, eq).trim().toLowerCase();
    let param = piece.slice(eq + 1).trim();
    if (param.startsWith('"') && param.endsWith('"')) param = param.slice(1, -1).replace(/\\(.)/g, '$1');
    if (key) params[key] = param;
  }
  return { type: (type || 'text/plain').trim().toLowerCase(), params };
}

// ---------- transfer / charset decoding ----------

export function base64ToBytes(value) {
  const clean = String(value === null || value === undefined ? '' : value)
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .replace(/[^A-Za-z0-9+/=]/g, '');
  if (!clean) return new Uint8Array(0);
  try {
    const binary = atob(clean);
    const out = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
    return out;
  } catch {
    return new Uint8Array(0);
  }
}

export function quotedPrintableToBytes(value) {
  const str = String(value === null || value === undefined ? '' : value).replace(/=\r?\n/g, '');
  const out = [];
  for (let index = 0; index < str.length; index += 1) {
    const char = str[index];
    if (char === '=' && /^[0-9A-Fa-f]{2}$/.test(str.slice(index + 1, index + 3))) {
      out.push(parseInt(str.slice(index + 1, index + 3), 16));
      index += 2;
    } else {
      out.push(str.charCodeAt(index) & 0xff);
    }
  }
  return new Uint8Array(out);
}

function normalizeCharset(value) {
  const charset = String(value || '').trim().toLowerCase();
  if (!charset || charset === 'utf8') return 'utf-8';
  if (charset === 'ascii' || charset === 'us-ascii') return 'utf-8';
  if (charset === 'latin1') return 'windows-1252';
  return charset;
}

export function decodeText(bytes, charset = 'utf-8') {
  const input = toUint8Array(bytes);
  try {
    return new TextDecoder(normalizeCharset(charset)).decode(input);
  } catch {
    try {
      return new TextDecoder('utf-8').decode(input);
    } catch {
      return bytesToBinaryString(input);
    }
  }
}

// Headers are read as 1:1 bytes; when a sender wrote raw UTF-8 (instead of RFC 2047)
// this turns the mojibake back into real text without touching genuine Latin-1.
export function fixMojibake(value) {
  const str = String(value === null || value === undefined ? '' : value);
  if (!/[\u0080-\u00ff]/.test(str)) return str;
  const bytes = new Uint8Array(str.length);
  for (let index = 0; index < str.length; index += 1) {
    const code = str.charCodeAt(index);
    if (code > 0xff) return str;
    bytes[index] = code;
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return str;
  }
}

export function decodeMimeWords(value) {
  return fixMojibake(value).replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (match, charset, encoding, data) => {
    try {
      if (String(encoding).toUpperCase() === 'B') {
        return decodeText(base64ToBytes(data), charset);
      }
      return decodeText(quotedPrintableToBytes(String(data).replace(/_/g, ' ')), charset);
    } catch {
      return match;
    }
  });
}

export function decodeHeaderValue(value) {
  return decodeMimeWords(value).trim();
}

export function cleanMessageId(value) {
  const decoded = decodeHeaderValue(value);
  const bracketed = decoded.match(/<[^<>]{1,300}>/);
  return (bracketed ? bracketed[0] : decoded).slice(0, 300);
}

// ---------- MIME parsing ----------

function splitMultipartBytes(bodyBytes, boundary) {
  const marker = binaryStringToBytes(`--${boundary}`);
  const parts = [];
  let index = indexOfBytes(bodyBytes, marker, 0);
  while (index >= 0) {
    let start = index + marker.length;
    if (bodyBytes[start] === 0x2d && bodyBytes[start + 1] === 0x2d) break;
    if (bodyBytes[start] === 0x0d && bodyBytes[start + 1] === 0x0a) start += 2;
    else if (bodyBytes[start] === 0x0a) start += 1;
    const next = indexOfBytes(bodyBytes, marker, start);
    if (next < 0) break;
    let end = next;
    if (bodyBytes[end - 2] === 0x0d && bodyBytes[end - 1] === 0x0a) end -= 2;
    else if (bodyBytes[end - 1] === 0x0a) end -= 1;
    const split = splitHeaderBodyBytes(bodyBytes.subarray(start, end));
    parts.push({
      headers: parseHeaders(bytesToBinaryString(split.headerBytes)),
      bodyBytes: split.bodyBytes,
    });
    index = next;
  }
  return parts;
}

function decodeLeafBytes(bodyBytes, encoding) {
  const value = String(encoding || '').trim().toLowerCase();
  if (value === 'base64') return base64ToBytes(bytesToBinaryString(bodyBytes));
  if (value === 'quoted-printable') return quotedPrintableToBytes(bytesToBinaryString(bodyBytes));
  return toUint8Array(bodyBytes);
}

export function safeFilename(value) {
  const name = String(value === null || value === undefined ? '' : value)
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f"<>]/g, ' ')
    .trim()
    .slice(0, 120);
  return name || 'attachment';
}

function collectParts(part, out, depth) {
  if (depth > 8 || out.truncated) return;
  const contentType = parseContentType(headerValue(part.headers, 'content-type') || 'text/plain');
  if (contentType.type.startsWith('multipart/') && contentType.params.boundary) {
    for (const child of splitMultipartBytes(part.bodyBytes, contentType.params.boundary)) {
      collectParts(child, out, depth + 1);
    }
    return;
  }
  const disposition = parseContentType(headerValue(part.headers, 'content-disposition') || '');
  const filename = decodeHeaderValue(disposition.params.filename || contentType.params.name || '');
  const contentId = headerValue(part.headers, 'content-id').replace(/^<|>$/g, '').trim().slice(0, 300);
  const transfer = headerValue(part.headers, 'content-transfer-encoding');
  const isAttachment = disposition.type === 'attachment' || Boolean(filename);
  const charset = contentType.params.charset || 'utf-8';

  if (!isAttachment && contentType.type === 'text/plain') {
    const text = decodeText(decodeLeafBytes(part.bodyBytes, transfer), charset);
    out.text = `${out.text}${out.text ? '\n' : ''}${text}`;
    if (out.text.length > MAX_TEXT_CHARS) {
      out.text = out.text.slice(0, MAX_TEXT_CHARS);
      out.truncated = true;
    }
    return;
  }
  if (!isAttachment && contentType.type === 'text/html') {
    const html = decodeText(decodeLeafBytes(part.bodyBytes, transfer), charset);
    out.html = `${out.html}${out.html ? '\n' : ''}${html}`;
    if (out.html.length > MAX_TEXT_CHARS) {
      out.html = out.html.slice(0, MAX_TEXT_CHARS);
      out.truncated = true;
    }
    return;
  }
  if (out.attachments.length >= MAX_ATTACHMENTS) {
    out.truncated = true;
    return;
  }
  const bytes = decodeLeafBytes(part.bodyBytes, transfer);
  if (bytes.byteLength > MAX_ATTACHMENT_BYTES) {
    out.truncated = true;
    return;
  }
  out.attachments.push({
    filename: safeFilename(filename || `attachment-${out.attachments.length + 1}`),
    content_type: contentType.type || 'application/octet-stream',
    content_id: contentId,
    bytes,
  });
}

export function parseMime(rawBytes) {
  const bytes = toUint8Array(rawBytes);
  const split = splitHeaderBodyBytes(bytes);
  const headers = parseHeaders(bytesToBinaryString(split.headerBytes));
  const result = {
    headers,
    subject: decodeHeaderValue(headerValue(headers, 'subject')).slice(0, 500),
    message_id: cleanMessageId(headerValue(headers, 'message-id')),
    in_reply_to: cleanMessageId(headerValue(headers, 'in-reply-to')),
    references: decodeHeaderValue(headerValue(headers, 'references')).slice(0, 2000),
    text: '',
    html: '',
    attachments: [],
    truncated: false,
  };
  try {
    collectParts({ headers, bodyBytes: split.bodyBytes }, result, 0);
  } catch {
    // A malformed MIME body must never lose the mail: fall back to raw text.
    if (!result.text && !result.html) result.text = bytesToBinaryString(split.bodyBytes).slice(0, MAX_TEXT_CHARS);
  }
  if (!result.text && result.html) result.text = htmlToText(result.html);
  result.text = String(result.text || '').slice(0, MAX_TEXT_CHARS);
  result.html = String(result.html || '').slice(0, MAX_TEXT_CHARS);
  return result;
}

export function htmlToText(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function previewText(parsed) {
  const text = parsed?.text || htmlToText(parsed?.html || '');
  return String(text).replace(/\s+/g, ' ').trim().slice(0, 280);
}

// ---------- reply helpers ----------

export function replySubject(subject) {
  const value = String(subject === null || subject === undefined ? '' : subject).trim().slice(0, 300);
  if (!value) return 'Re: your message';
  return /^re\s*:/i.test(value) ? value : `Re: ${value}`;
}

export function threadReferences(references, messageId) {
  const list = String(references === null || references === undefined ? '' : references).match(/<[^<>]{1,300}>/g) || [];
  const cleaned = [...new Set(list.map((entry) => entry.trim()))].slice(-10);
  const target = String(messageId || '').trim().slice(0, 300);
  if (target && !cleaned.includes(target)) cleaned.push(target);
  return cleaned.join(' ').slice(0, 2000);
}

export function replyHeaders({ messageId = '', references = '' } = {}) {
  const headers = {};
  const target = String(messageId || '').trim().slice(0, 300);
  if (target) headers['In-Reply-To'] = target;
  const refs = threadReferences(references, target);
  if (refs) headers.References = refs;
  return headers;
}

export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function textToHtml(value) {
  return `<div>${escapeHtml(value).replace(/\r?\n/g, '<br>')}</div>`;
}

export function normalizeReply({ text = '', html = '' } = {}) {
  const plain = typeof text === 'string' ? text.slice(0, MAX_REPLY_CHARS) : '';
  const rich = typeof html === 'string' ? html.slice(0, MAX_REPLY_CHARS) : '';
  if (!plain.trim() && !rich.trim()) return { ok: false, error: 'reply_required' };
  return { ok: true, text: plain, html: rich || textToHtml(plain) };
}

// ---------- private R2 keys ----------

function safeSegment(value, fallback = 'unknown') {
  const clean = String(value === null || value === undefined ? '' : value)
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '')
    .slice(0, 80);
  return clean || fallback;
}

export function inboxKeys({ folder, id, receivedAt } = {}) {
  const date = new Date(receivedAt);
  const valid = Number.isFinite(date.getTime());
  const year = String(valid ? date.getUTCFullYear() : 1970);
  const month = String(valid ? date.getUTCMonth() + 1 : 1).padStart(2, '0');
  const prefix = `inbox/${safeSegment(folder)}/${year}/${month}/${safeSegment(id)}`;
  return {
    raw: `${prefix}.eml`,
    body: `${prefix}.json`,
    attachment: (index, name) => `${prefix}/att-${Number(index) || 0}-${safeFilename(name)}`,
  };
}

export default {
  INBOX_DOMAIN,
  FOLDER_KEYS,
  FOLDER_ADDRESSES,
  MAX_RAW_BYTES,
  normalizeMailbox,
  folderForRecipient,
  isLegacyRecipient,
  isRoutedRecipient,
  normalizeFolder,
  parseHeaders,
  headerValue,
  parseContentType,
  parseMime,
  htmlToText,
  previewText,
  replySubject,
  threadReferences,
  replyHeaders,
  normalizeReply,
  inboxKeys,
};
