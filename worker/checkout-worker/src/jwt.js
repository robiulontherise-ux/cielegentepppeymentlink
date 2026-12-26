// HS256 JWT verification for checkoutworker.
// Byte-for-byte compatible with authworker / gatewayworker (same issuer, same
// base64url segments, same HMAC-SHA256 signing input). This Worker only *verifies*
// customer and owner tokens; it never issues them.

export const JWT_ISSUER = 'social-agent';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b) return false;
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  return diff === 0;
}

export async function importJwtKey(secret) {
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new Error('JWT_Secret must be configured with at least 32 characters.');
  }
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

export async function verifyJwt(token, secret) {
  if (typeof token !== 'string' || typeof secret !== 'string' || secret.length < 32) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [headerSegment, payloadSegment, sigSegment] = parts;
  const headerBytes = base64UrlDecodeToBytes(headerSegment);
  const payloadBytes = base64UrlDecodeToBytes(payloadSegment);
  const sigBytes = base64UrlDecodeToBytes(sigSegment);
  if (!headerBytes || !payloadBytes || !sigBytes) return null;

  let header;
  let payload;
  try {
    header = JSON.parse(new TextDecoder().decode(headerBytes));
    payload = JSON.parse(new TextDecoder().decode(payloadBytes));
  } catch {
    return null;
  }

  if (header?.alg !== 'HS256' || header?.typ !== 'JWT') return null;

  let key;
  try {
    key = await importJwtKey(secret);
  } catch {
    return null;
  }

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(signingInput));
  if (!timingSafeEqualBytes(sigBytes, new Uint8Array(expectedSig))) return null;

  const nowSec = Math.floor(Date.now() / 1000);
  if (
    payload?.iss !== JWT_ISSUER ||
    typeof payload?.sub !== 'string' ||
    !EMAIL_RE.test(payload.sub) ||
    typeof payload?.jti !== 'string' ||
    typeof payload?.exp !== 'number' ||
    payload.exp <= nowSec
  ) {
    return null;
  }
  return payload;
}

// Bearer token first, then the `nc_session` cookie (No-Code client Worker) and the
// `session` cookie (mother site).
export function extractToken(request) {
  const authHeader = request.headers.get('authorization') || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    for (const name of ['nc_session=', 'session=', 'sa_nc_session=']) {
      if (trimmed.startsWith(name)) {
        const value = trimmed.slice(name.length).trim();
        if (value) return decodeURIComponent(value);
      }
    }
  }
  return '';
}

// The Durable Object key is the mother-client profile id; older sessions fall back to
// the email, exactly like billingworker.
export function clientIdFromPayload(payload) {
  if (!payload) return '';
  const id = String(payload.client_id || payload.profile_id || payload.sub || '').trim().toLowerCase();
  return id.slice(0, 120);
}
