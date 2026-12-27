// Browser-side hostname allowlist for checkoutworker.
//
// A browser checkout may only:
//   * arrive from the brand's own registered domain, or a `*.socialagent.site` page,
//   * carry `return_url` / `success_url` / `cancel_url` / `redirect_url` values that point
//     at the brand's registered domain (or a `*.socialagent.site` page).
// Anything else is `403 domain_not_allowed`.
//
// A request WITHOUT `Origin`/`Referer` is a server-to-server call (WordPress / PHP / Node)
// and keeps the existing API-key + HMAC verification path untouched.

import {
  DOMAIN_ERROR,
  RETURN_URL_PARAMS,
  checkReturnUrls,
  hostFromRequest,
  isHostRegistered,
  isPlatformHost,
  readRegisteredHosts,
} from '../../shared/domainAllowlist.js';

export function domainErrorResponse(jsonError, message = 'This domain is not allowed for this brand.') {
  return jsonError(403, DOMAIN_ERROR, message);
}

/**
 * @returns {{ ok: boolean, status?: number, error?: string, param?: string, host?: string,
 *             server_to_server?: boolean, registered_hosts?: string[] }}
 */
export async function guardCheckoutRequest(request, env, { brand = null, source = {}, preloadedBrand = null } = {}) {
  const host = hostFromRequest(request);
  const registered = await readRegisteredHosts(env, {
    brandCode: brand?.brandUniqueCode || '',
    clientId: brand?.clientId || '',
    // The caller already read this record; reuse it instead of two duplicate KV reads.
    preloaded: preloadedBrand || brand?.raw || null,
  });

  // No browser context -> server-to-server; the caller is already authenticated with the
  // brand api_key + HMAC signature.
  if (!host) return { ok: true, server_to_server: true, host: '', registered_hosts: registered };

  const originAllowed = isPlatformHost(host) || isHostRegistered(host, registered);
  if (!originAllowed) {
    return { ok: false, status: 403, error: DOMAIN_ERROR, host, registered_hosts: registered };
  }

  const urls = checkReturnUrls(source, { registeredHosts: registered, allowPlatform: true });
  if (!urls.ok) {
    return { ok: false, status: 403, error: DOMAIN_ERROR, param: urls.param, host, registered_hosts: registered };
  }

  return { ok: true, server_to_server: false, host, registered_hosts: registered };
}

// A stored `success_url` / delivery link is only followed when it is allowed. This is the
// open-redirect guard for the paid page.
export async function isAllowedRedirect(env, brand, url) {
  const raw = String(url || '').trim();
  if (!raw) return false;
  const registered = await readRegisteredHosts(env, {
    brandCode: brand?.brandUniqueCode || '',
    clientId: brand?.clientId || '',
    preloaded: brand?.raw || null,
  });
  const result = checkReturnUrls({ return_url: raw }, { registeredHosts: registered, allowPlatform: true });
  return result.ok;
}

export default {
  RETURN_URL_PARAMS,
  domainErrorResponse,
  guardCheckoutRequest,
  isAllowedRedirect,
};
