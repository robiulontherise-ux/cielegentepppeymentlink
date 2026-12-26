// Per-client `hmac_secret` for the mother site (socialagent.site).
//
// Shape: `whsec_<64 lowercase hex chars>` (32 random bytes from Web Crypto).
// The value is generated inside the Worker, stored in the client's Durable
// Object and mirrored to `public.profiles.hmac_secret` on the FIRST login only.
// It is a per-client signing key for the Android app / SMS forwarder, so it is
// never derived from `JWT_Secret` and never replaces the global `HMAC_SECRET`.

const HMAC_SECRET_PREFIX = 'whsec_';
const HMAC_SECRET_BYTES = 32;
const HMAC_SECRET_RE = /^whsec_[0-9a-f]{64}$/;

export function isHmacSecret(value) {
  return typeof value === 'string' && HMAC_SECRET_RE.test(value);
}

export async function generateHmacSecret() {
  const bytes = new Uint8Array(HMAC_SECRET_BYTES);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');
  return `${HMAC_SECRET_PREFIX}${hex}`;
}
