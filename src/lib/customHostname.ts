// Cloudflare for SaaS Custom Hostname helper.
//
// The Supabase edge function `cloudflare-custom-hostname` is replaced by the No-Code
// Middle Worker endpoint `POST /api/nc/custom-hostname`. The Worker owns the Cloudflare
// API token (never the browser) and writes the hostname + SSL status to
// SOCIAL_AGENT_WEBSITE_SERVICE_KV.

const MIDDLE_WORKER_BASE = (typeof import.meta !== 'undefined' && import.meta?.env?.VITE_NC_MIDDLE_URL)
  ? String(import.meta.env.VITE_NC_MIDDLE_URL).replace(/\/+$/, '')
  : 'https://nc-middle.socialagent.site';

export type CustomHostnameAction = 'create' | 'verify' | 'sync_brand' | 'delete';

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
    return { data: { ok: false, error: 'missing_brand_unique_code' }, error: new Error('A brand_unique_code is required for the custom hostname request.') };
  }
  const hostname = String(input.hostname || input.domain || '').trim();
  try {
    const response = await fetch(`${MIDDLE_WORKER_BASE}/api/nc/custom-hostname`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'content-type': 'application/json',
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
    if (!response.ok) {
      return { data, error: new Error(data?.message || 'Custom hostname request failed.') };
    }
    return { data, error: null };
  } catch (error: any) {
    return { data: { ok: false }, error: new Error(error?.message || 'Custom hostname service is unreachable.') };
  }
}
