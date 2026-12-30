// Shared configuration, credential masking, URL allowlists, and endpoint
// definitions for Bangladesh local payment gateways (SSLCommerz, ShurjoPay,
// AamarPay) alongside existing bKash Merchant and Nagad Merchant.
//
// Security rules:
//   - Raw secrets (store_passwd, password, signature_key, app_secret,
//     private_key) are write-only and NEVER returned in GET responses or
//     embedded into browser HTML/JSON.
//   - Only official HTTPS endpoints are used for initiation & verification.
//   - Gateway redirect URLs are strictly allowlisted by host & scheme.

import { isPlatformHost, normalizeDomainHost } from './domainAllowlist.js';

export const LOCAL_PGW_IDS = Object.freeze(['sslcommerz', 'shurjopay', 'aamarpay']);
export const ALL_MERCHANT_PROVIDER_IDS = Object.freeze([
  'bkash',
  'nagad',
  'sslcommerz',
  'shurjopay',
  'aamarpay',
]);

export const LOCAL_GATEWAY_ENDPOINTS = Object.freeze({
  sslcommerz: Object.freeze({
    live: Object.freeze({
      init: 'https://securepay.sslcommerz.com/gwprocess/v4/api.php',
      verify: 'https://securepay.sslcommerz.com/validator/api/validationserverAPI.php',
      hosts: Object.freeze(['securepay.sslcommerz.com', 'sslcommerz.com']),
    }),
    sandbox: Object.freeze({
      init: 'https://sandbox.sslcommerz.com/gwprocess/v4/api.php',
      verify: 'https://sandbox.sslcommerz.com/validator/api/validationserverAPI.php',
      hosts: Object.freeze(['sandbox.sslcommerz.com']),
    }),
  }),
  shurjopay: Object.freeze({
    live: Object.freeze({
      base: 'https://engine.shurjopayment.com',
      token: 'https://engine.shurjopayment.com/api/get_token',
      init: 'https://engine.shurjopayment.com/api/secret-pay',
      verify: 'https://engine.shurjopayment.com/api/verification',
      hosts: Object.freeze(['engine.shurjopayment.com', 'shurjopayment.com', 'shurjopay.com.bd']),
    }),
    sandbox: Object.freeze({
      base: 'https://sandbox.shurjopayment.com',
      token: 'https://sandbox.shurjopayment.com/api/get_token',
      init: 'https://sandbox.shurjopayment.com/api/secret-pay',
      verify: 'https://sandbox.shurjopayment.com/api/verification',
      hosts: Object.freeze(['sandbox.shurjopayment.com', 'sandbox.shurjopay.com.bd']),
    }),
  }),
  aamarpay: Object.freeze({
    live: Object.freeze({
      init: 'https://secure.aamarpay.com/jsonpost.php',
      verify: 'https://secure.aamarpay.com/api/v1/trxcheck/request.php',
      hosts: Object.freeze(['secure.aamarpay.com', 'aamarpay.com']),
    }),
    sandbox: Object.freeze({
      init: 'https://sandbox.aamarpay.com/jsonpost.php',
      verify: 'https://sandbox.aamarpay.com/api/v1/trxcheck/request.php',
      hosts: Object.freeze(['sandbox.aamarpay.com']),
    }),
  }),
});

export const LOCAL_GATEWAY_META = Object.freeze({
  sslcommerz: Object.freeze({ id: 'sslcommerz', name: 'SSLCommerz', logo: '', short: 'SSL' }),
  shurjopay: Object.freeze({ id: 'shurjopay', name: 'ShurjoPay', logo: '', short: 'SP' }),
  aamarpay: Object.freeze({ id: 'aamarpay', name: 'AamarPay', logo: '', short: 'AP' }),
});

function trimStr(value, max = 500) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, max);
}

function toBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return fallback;
}

export function normalizeLocalPgwId(value) {
  const id = trimStr(value, 32).toLowerCase();
  return LOCAL_PGW_IDS.includes(id) ? id : '';
}

export function normalizeMerchantProviderId(value) {
  const id = trimStr(value, 32).toLowerCase();
  if (id === 'bkash_merchant') return 'bkash';
  if (id === 'nagad_merchant') return 'nagad';
  return ALL_MERCHANT_PROVIDER_IDS.includes(id) ? id : '';
}

export function getLocalGatewayEndpoints(provider, sandbox = false) {
  const id = normalizeLocalPgwId(provider);
  if (!id) return null;
  const spec = LOCAL_GATEWAY_ENDPOINTS[id];
  return sandbox === true ? spec.sandbox : spec.live;
}

export function maskSecretIdentifier(value) {
  const raw = trimStr(value, 160);
  if (!raw) return '';
  if (raw.length <= 4) return '••••';
  if (raw.length <= 8) return `${raw.slice(0, 2)}••••${raw.slice(-2)}`;
  return `${raw.slice(0, 4)}••••${raw.slice(-3)}`;
}

export function roundMoney2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

export function amountsMatch(expected, actual) {
  const a = roundMoney2(expected);
  const b = roundMoney2(actual);
  if (!(a > 0) || !(b > 0)) return false;
  return Math.abs(a - b) <= 0.01;
}

export function isLocalGatewayConfigured(provider, entry) {
  const id = normalizeLocalPgwId(provider);
  if (!id || !entry || typeof entry !== 'object') return false;
  if (entry.active === false) return false;
  if (id === 'sslcommerz') {
    return Boolean(trimStr(entry.store_id, 120) && trimStr(entry.store_passwd, 200));
  }
  if (id === 'shurjopay') {
    return Boolean(
      trimStr(entry.username, 120)
      && trimStr(entry.password, 200)
      && trimStr(entry.prefix, 40),
    );
  }
  if (id === 'aamarpay') {
    return Boolean(trimStr(entry.store_id, 120) && trimStr(entry.signature_key, 200));
  }
  return false;
}

export function configuredLocalGatewayIds(merchantConfig) {
  const cfg = merchantConfig && typeof merchantConfig === 'object' ? merchantConfig : {};
  return LOCAL_PGW_IDS.filter((id) => isLocalGatewayConfigured(id, cfg[id]));
}

export function isAllowedGatewayRedirectUrl(url, provider, sandbox = false) {
  const id = normalizeLocalPgwId(provider);
  if (!id) return false;
  const raw = trimStr(url, 2048);
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    const host = normalizeDomainHost(parsed.hostname);
    if (!host) return false;
    const endpoints = getLocalGatewayEndpoints(id, sandbox);
    return endpoints.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  } catch {
    return false;
  }
}

export function isAllowedCallbackUrl(url, env = {}) {
  const raw = trimStr(url, 1024);
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    const host = normalizeDomainHost(parsed.hostname);
    const configuredHost = normalizeDomainHost(env?.CHECKOUT_HOST || '');
    const isLocalDev = (parsed.protocol === 'http:' || parsed.protocol === 'https:')
      && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (isLocalDev) return true;
    if (parsed.protocol !== 'https:') return false;
    if (!host) return false;
    if (isPlatformHost(host)) return true;
    if (configuredHost && host === configuredHost) return true;
    return false;
  } catch {
    return false;
  }
}

export function resolveCheckoutOrigin(request, env = {}) {
  const configured = trimStr(env?.CHECKOUT_BASE_URL || '', 240).replace(/\/+$/, '');
  if (configured && isAllowedCallbackUrl(`${configured}/health`, env)) {
    return configured;
  }
  const host = trimStr(env?.CHECKOUT_HOST || '', 160);
  if (host) {
    const candidate = `https://${host.replace(/^https?:\/\//i, '').replace(/\/+$/, '')}`;
    if (isAllowedCallbackUrl(`${candidate}/health`, env)) return candidate;
  }
  try {
    const reqUrl = new URL(request.url);
    const origin = reqUrl.origin;
    if (isAllowedCallbackUrl(`${origin}/health`, env)) return origin;
  } catch {
    // ignore
  }
  return 'https://checkout.socialagent.site';
}

function sanitizeProviderEntry(id, incoming = {}, existing = {}, stamp = new Date().toISOString()) {
  const prev = existing && typeof existing === 'object' ? existing : {};
  const src = incoming && typeof incoming === 'object' ? incoming : {};
  const active = src.active !== undefined ? toBool(src.active, true) : (prev.active !== false);
  const sandbox = src.sandbox !== undefined ? toBool(src.sandbox, false) : toBool(prev.sandbox, false);

  if (id === 'sslcommerz') {
    return {
      store_id: trimStr(src.store_id, 120) || trimStr(prev.store_id, 120),
      store_passwd: trimStr(src.store_passwd, 200) || trimStr(prev.store_passwd, 200),
      sandbox,
      active,
      updated_at: stamp,
    };
  }
  if (id === 'shurjopay') {
    return {
      username: trimStr(src.username, 120) || trimStr(prev.username, 120),
      password: trimStr(src.password, 200) || trimStr(prev.password, 200),
      prefix: trimStr(src.prefix, 40) || trimStr(prev.prefix, 40),
      sandbox,
      active,
      updated_at: stamp,
    };
  }
  if (id === 'aamarpay') {
    return {
      store_id: trimStr(src.store_id, 120) || trimStr(prev.store_id, 120),
      signature_key: trimStr(src.signature_key, 200) || trimStr(prev.signature_key, 200),
      sandbox,
      active,
      updated_at: stamp,
    };
  }
  if (id === 'bkash') {
    return {
      app_key: trimStr(src.app_key, 200) || trimStr(prev.app_key, 200),
      app_secret: trimStr(src.app_secret, 300) || trimStr(prev.app_secret, 300),
      username: trimStr(src.username, 120) || trimStr(prev.username, 120),
      password: trimStr(src.password, 200) || trimStr(prev.password, 200),
      sandbox,
      active,
      updated_at: stamp,
    };
  }
  if (id === 'nagad') {
    return {
      merchant_id: trimStr(src.merchant_id, 120) || trimStr(prev.merchant_id, 120),
      public_key: trimStr(src.public_key, 4000) || trimStr(prev.public_key, 4000),
      private_key: trimStr(src.private_key, 4000) || trimStr(prev.private_key, 4000),
      sandbox,
      active,
      updated_at: stamp,
    };
  }
  return null;
}

// Safely merges merchant_config writes without clobbering sibling providers or
// overwriting stored write-only secrets with blank strings.
export function sanitizeMerchantConfigWrite(incoming, existing = {}, { removeProvider = '' } = {}) {
  const prevCfg = existing && typeof existing === 'object' ? existing : {};
  const srcCfg = incoming && typeof incoming === 'object' ? incoming : {};
  const next = {};
  const stamp = new Date().toISOString();
  const removeId = normalizeMerchantProviderId(removeProvider);

  for (const id of ALL_MERCHANT_PROVIDER_IDS) {
    if (removeId && id === removeId) continue;
    const hasPrev = Boolean(prevCfg[id] && typeof prevCfg[id] === 'object');
    const hasSrc = Boolean(srcCfg[id] && typeof srcCfg[id] === 'object');
    if (hasSrc) {
      const cleaned = sanitizeProviderEntry(id, srcCfg[id], prevCfg[id], stamp);
      if (cleaned) next[id] = cleaned;
    } else if (hasPrev) {
      next[id] = prevCfg[id];
    }
  }
  return next;
}

// Strictly secret-free summary safe for GET API responses and dashboard UI.
export function publicMerchantConfigSummary(merchantConfig) {
  const cfg = merchantConfig && typeof merchantConfig === 'object' ? merchantConfig : {};
  const out = {};
  for (const id of ALL_MERCHANT_PROVIDER_IDS) {
    const entry = cfg[id];
    if (!entry || typeof entry !== 'object') {
      out[id] = { configured: false, active: false, sandbox: false, identifier: '', updated_at: '' };
      continue;
    }
    let identifier = '';
    let hasRequired = false;
    if (id === 'sslcommerz') {
      hasRequired = Boolean(trimStr(entry.store_id, 120) && trimStr(entry.store_passwd, 200));
      identifier = entry.store_id ? `Store: ${maskSecretIdentifier(entry.store_id)}` : '';
    } else if (id === 'shurjopay') {
      hasRequired = Boolean(
        trimStr(entry.username, 120) && trimStr(entry.password, 200) && trimStr(entry.prefix, 40),
      );
      const maskedUser = maskSecretIdentifier(entry.username);
      const prefix = trimStr(entry.prefix, 24);
      identifier = maskedUser ? `${prefix ? `${prefix} · ` : ''}${maskedUser}` : '';
    } else if (id === 'aamarpay') {
      hasRequired = Boolean(trimStr(entry.store_id, 120) && trimStr(entry.signature_key, 200));
      identifier = entry.store_id ? `Store: ${maskSecretIdentifier(entry.store_id)}` : '';
    } else if (id === 'bkash') {
      hasRequired = Boolean(
        trimStr(entry.app_key, 200)
        && trimStr(entry.app_secret, 300)
        && trimStr(entry.username, 120)
        && trimStr(entry.password, 200),
      );
      identifier = entry.app_key ? `AppKey: ${maskSecretIdentifier(entry.app_key)}` : '';
    } else if (id === 'nagad') {
      hasRequired = Boolean(
        trimStr(entry.merchant_id, 120)
        && trimStr(entry.public_key, 4000)
        && trimStr(entry.private_key, 4000),
      );
      identifier = entry.merchant_id ? `Merchant: ${maskSecretIdentifier(entry.merchant_id)}` : '';
    }
    out[id] = {
      configured: hasRequired,
      active: hasRequired && entry.active !== false,
      sandbox: toBool(entry.sandbox, false),
      identifier,
      updated_at: trimStr(entry.updated_at, 40),
    };
  }
  return out;
}

export function validateRequiredMerchantFields(provider, entry = {}, existing = {}) {
  const id = normalizeMerchantProviderId(provider);
  const src = entry && typeof entry === 'object' ? entry : {};
  const prev = existing && typeof existing === 'object' ? existing : {};
  const has = (field, max = 500) => Boolean(trimStr(src[field], max) || trimStr(prev[field], max));

  if (id === 'sslcommerz') {
    if (!has('store_id', 120) || !has('store_passwd', 200)) {
      return { ok: false, message: 'SSLCommerz Store ID and Store Password are required.' };
    }
    return { ok: true };
  }
  if (id === 'shurjopay') {
    if (!has('username', 120) || !has('password', 200) || !has('prefix', 40)) {
      return { ok: false, message: 'ShurjoPay Username, Password, and Prefix are required.' };
    }
    return { ok: true };
  }
  if (id === 'aamarpay') {
    if (!has('store_id', 120) || !has('signature_key', 200)) {
      return { ok: false, message: 'AamarPay Store ID and Signature Key are required.' };
    }
    return { ok: true };
  }
  if (id === 'bkash') {
    if (!has('app_key', 200) || !has('app_secret', 300) || !has('username', 120) || !has('password', 200)) {
      return { ok: false, message: 'All bKash Merchant credential fields are required.' };
    }
    return { ok: true };
  }
  if (id === 'nagad') {
    if (!has('merchant_id', 120) || !has('public_key', 4000) || !has('private_key', 4000)) {
      return { ok: false, message: 'All Nagad Merchant credential fields are required.' };
    }
    return { ok: true };
  }
  return { ok: false, message: 'Unsupported merchant payment provider.' };
}
