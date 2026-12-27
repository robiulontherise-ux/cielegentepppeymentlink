// Dispute-proof validation + private R2 keys for support-report-worker.
//
// Only image/jpeg, image/png, image/webp and application/pdf are accepted, the file
// must be <= 5 MB, and the declared Content-Type must match the real magic bytes.
// Anything else (HTML, SVG, ZIP, executables, ...) is rejected, so a stored proof can
// never be served as an unsafe content type.

export const MAX_PROOF_BYTES = 5 * 1024 * 1024;
export const ALLOWED_PROOF_TYPES = Object.freeze({
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
});
export const PROOF_KEY_PREFIX = 'dispute-proofs/';

function toBytes(binary) {
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function startsWith(bytes, signature) {
  if (!bytes || bytes.length < signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[index] !== signature[index]) return false;
  }
  return true;
}

// Real file type from magic bytes (never from the client-provided name).
export function detectContentType(bytes) {
  if (!bytes || !bytes.length) return '';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return 'application/pdf';
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && bytes.length > 11) {
    const webp = [0x57, 0x45, 0x42, 0x50];
    for (let index = 0; index < 4; index += 1) {
      if (bytes[8 + index] !== webp[index]) return '';
    }
    return 'image/webp';
  }
  return '';
}

export function isAllowedContentType(contentType) {
  return Boolean(ALLOWED_PROOF_TYPES[String(contentType || '').toLowerCase()]);
}

export function safeProofName(value, max = 160) {
  const raw = typeof value === 'string' ? value : '';
  const base = raw.split(/[\\/]/).pop() || '';
  return base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, max);
}

// `data:image/png;base64,...` / `data:application/pdf;base64,...`
export function parseProofDataUrl(dataUrl, { maxBytes = MAX_PROOF_BYTES } = {}) {
  const raw = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  const match = raw.match(/^data:([a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) return { ok: false, error: 'invalid_proof' };
  const declared = match[1].toLowerCase().replace('image/jpg', 'image/jpeg');
  if (!isAllowedContentType(declared)) return { ok: false, error: 'unsafe_content_type' };
  let binary = '';
  try {
    binary = atob(match[2].replace(/\s+/g, ''));
  } catch {
    return { ok: false, error: 'invalid_proof' };
  }
  if (!binary.length) return { ok: false, error: 'empty_proof' };
  if (binary.length > maxBytes) return { ok: false, error: 'proof_too_large' };
  const bytes = toBytes(binary);
  const detected = detectContentType(bytes);
  if (!detected) return { ok: false, error: 'invalid_proof' };
  if (detected !== declared) return { ok: false, error: 'content_type_mismatch' };
  return {
    ok: true,
    error: '',
    bytes,
    contentType: detected,
    extension: ALLOWED_PROOF_TYPES[detected],
    size: bytes.length,
  };
}

function safeSegment(value, fallback, max) {
  const cleaned = String(value || '')
    .replace(/\.\.+/g, '')
    .replace(/[^A-Za-z0-9_.:-]/g, '')
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .slice(0, max);
  return cleaned || fallback;
}

export function proofKey({ brandUniqueCode = '', invoiceId = '', reportId = '', extension = 'png' } = {}) {
  const brand = safeSegment(brandUniqueCode, 'unknown', 64);
  const invoice = safeSegment(invoiceId, 'invoice', 128);
  const report = safeSegment(reportId, 'report', 80);
  const ext = ALLOWED_PROOF_TYPES[`image/${extension}`] || (ALLOWED_PROOF_TYPES[`application/${extension}`] || '') || 'png';
  return `${PROOF_KEY_PREFIX}${brand}/${invoice}/${report}.${ext}`;
}

export function proofErrorMessage(error) {
  switch (String(error || '')) {
    case 'proof_too_large':
      return 'Proof file must be 5 MB or smaller.';
    case 'unsafe_content_type':
    case 'content_type_mismatch':
      return 'Only JPG, PNG, WebP or PDF proofs are accepted.';
    case 'empty_proof':
      return 'The proof file is empty.';
    default:
      return 'The proof file is not a valid image or PDF.';
  }
}

export default {
  MAX_PROOF_BYTES,
  ALLOWED_PROOF_TYPES,
  PROOF_KEY_PREFIX,
  detectContentType,
  isAllowedContentType,
  safeProofName,
  parseProofDataUrl,
  proofKey,
  proofErrorMessage,
};
