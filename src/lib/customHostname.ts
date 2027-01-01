// Custom Hostname helper.
//
// Calls go through the same-origin `site-write-worker` proxy
// (`POST /api/site/write/nc-admin/custom-hostname`), which verifies the owner's
// session + brand ownership and forwards the request with Authorization + cookies
// to the Middle Worker (`POST /api/nc/custom-hostname`). This avoids cross-origin
// cookie issues that caused `401 Authentication required.` on connect/verify/disconnect.

const CUSTOM_HOSTNAME_PROXY_PATH = '/api/site/write/nc-admin/custom-hostname';

export type CustomHostnameAction = 'create' | 'verify' | 'sync_brand' | 'delete' | 'purge_cache';

export interface CustomHostnameInput {
  action: CustomHostnameAction;
  brand_unique_code?: string;
  domain?: string;
  hostname?: string;
  hostname_id?: string;
  origin_url?: string;
  status?: string;
  ssl_status?: string;
}

export interface CustomHostnameResult {
  data: any;
  error: Error | null;
  status?: number;
  errorCode?: string;
}

export function brandCodeOf(brand: any, fallback = ''): string {
  if (!brand) return String(fallback || '');
  return String(
    brand.brand_unique_code
    || brand.brandUniqueCode
    || brand.unique_code
    || brand.code
    || fallback
    || '',
  ).trim();
}

export async function invokeCustomHostname(input: CustomHostnameInput): Promise<CustomHostnameResult> {
  const brandCode = String(input.brand_unique_code || '').trim();
  if (!brandCode) {
    return {
      data: { ok: false, error: 'missing_brand_unique_code' },
      error: new Error('A brand_unique_code is required for the custom hostname request.'),
      status: 400,
      errorCode: 'missing_brand_unique_code',
    };
  }
  const hostname = String(input.hostname || input.domain || '').trim();
  try {
    const response = await fetch(CUSTOM_HOSTNAME_PROXY_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-requested-with': 'sa-section',
        'x-brand-code': brandCode,
      },
      body: JSON.stringify({
        action: input.action,
        brand_unique_code: brandCode,
        hostname,
        domain: hostname,
        hostname_id: input.hostname_id || '',
        origin_url: input.origin_url || '',
        status: input.status || '',
        ssl_status: input.ssl_status || '',
      }),
    });
    const data = await response.json().catch(() => ({}));
    const errorCode = String(data?.error || data?.code || '').trim();
    if (!response.ok) {
      const fallbackMsg = response.status === 401
        ? 'Your session has expired. Please sign in again.'
        : 'Custom hostname request failed.';
      return {
        data,
        error: new Error(data?.message || fallbackMsg),
        status: response.status,
        errorCode,
      };
    }
    return { data, error: null, status: response.status, errorCode };
  } catch (error: any) {
    return {
      data: { ok: false },
      error: new Error(error?.message || 'Custom hostname service is unreachable.'),
      status: 0,
      errorCode: 'network_error',
    };
  }
}
