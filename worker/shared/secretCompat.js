// Shared secret-name compatibility shim.
//
// The shared signing key is documented as `HMAC_SECRET`, but a deployment may have
// stored it as `hmac_secret` (lowercase). Worker secret names are case-sensitive, so
// both spellings are accepted everywhere — a case difference must never turn into a
// 503 `hmac_secret_not_configured` on live traffic.
//
// Same rule as checkoutworker / apiworker (`if (!env.HMAC_SECRET && env.hmac_secret)`),
// kept in one place so billingworker, rizon-email-worker and nocode-middle-worker
// behave identically. It never logs, copies or returns the secret value.

export function withSecretCompat(env) {
  if (!env) return {};
  if (!env.HMAC_SECRET && env.hmac_secret) return { ...env, HMAC_SECRET: env.hmac_secret };
  return env;
}

export default withSecretCompat;
