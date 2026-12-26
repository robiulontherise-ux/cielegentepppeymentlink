// HS256 JWT verification.
// This MUST stay byte-for-byte compatible with authworker (worker/src/index.js):
// same issuer, same base64url segments, same HMAC-SHA256 signing input.
// The gateway only *verifies* tokens; it never issues them.

export const JWT_ISSUER = 'social-agent';
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function base64UrlDecodeToBytes(input) {
  if (typeof input !== 'string' || !/^[A-Za-z0-9_-]+$/.test(input)) return null;
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function timingSafeEqualBytes(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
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

// Bearer token first (server-to-server sync), then authworker's `session` cookie.
export function extractToken(request) {
  const authHeader = request.headers.get('authorization');
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return { token: bearer, fromCookie: false };
  }
  const cookieHeader = request.headers.get('cookie') || '';
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith('session=')) {
      const value = trimmed.slice('session='.length).trim();
      if (value) return { token: value, fromCookie: true };
    }
  }
  return { token: null, fromCookie: false };
}
