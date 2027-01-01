// Server-side Conversions API (CAPI) fan-out — SHARED by gatewayworker (browser
// `/api/capi/ping`) and checkoutworker (server-side `Purchase`).
//
// Six channels are attempted for every event:
//   Meta (Facebook) CAPI, Google Analytics 4 Measurement Protocol, TikTok Events API,
//   X (Twitter) Ads, LinkedIn Conversions API, Pinterest Conversions API.
// A channel is skipped when its config (or its required click id) is missing.
//
// Per-brand tokens ONLY: this module never reads a global `env.*_ACCESS_TOKEN` fallback.
// Secrets never leave the Worker: nothing is logged and the result only carries status codes.
//
// Dedup: `event_id` is the dedup key on every channel and, for GA4, `transaction_id` is set
// to the SAME value so a Purchase is counted once even when the browser pixel also fires.

import { normalizeUrl, sanitizeText } from './html.js';

export const CAPI_CHANNELS = ['meta', 'ga4', 'tiktok', 'x', 'linkedin', 'pinterest'];
export const CAPI_MAX_PAYLOAD_BYTES = 8 * 1024;
export const TRACKING_SETTINGS_PREFIX = 'section:site:';
export const TRACKING_SETTINGS_SUFFIX = ':tracking_settings';

const EVENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function readString(source, keys, maxLength = 512) {
  for (const key of keys) {
    const value = sanitizeText(source?.[key], maxLength);
    if (value) return value;
  }
  return '';
}

function readNumber(source, keys) {
  for (const key of keys) {
    const value = Number(source?.[key]);
    if (Number.isFinite(value)) return value;
  }
  return null;
}

export function normalizePingPayload(body, { hostname = '', now = Date.now() } = {}) {
  const source = body && typeof body === 'object' ? body : {};
  const rawName = readString(source, ['event_name', 'eventName', 'event'], 64) || 'PageView';
  const eventName = EVENT_NAME_RE.test(rawName) ? rawName : 'PageView';
  const eventId = readString(source, ['event_id', 'eventId'], 96) || `sa-${now.toString(36)}`;
  const value = readNumber(source, ['value', 'amount']);
  const currency = readString(source, ['currency'], 8).toUpperCase();

  return {
    event_name: eventName,
    event_id: eventId,
    event_time: Math.floor(now / 1000),
    event_source_url: normalizeUrl(source.url || source.event_source_url),
    referrer: normalizeUrl(source.referrer),
    page_title: readString(source, ['title', 'page_title'], 256),
    hostname,
    value: value === null ? null : value,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : '',
    fbclid: readString(source, ['fbclid'], 512),
    gclid: readString(source, ['gclid'], 512),
    ttclid: readString(source, ['ttclid'], 512),
    twclid: readString(source, ['twclid'], 512),
    li_fat_id: readString(source, ['li_fat_id'], 512),
    epik: readString(source, ['epik'], 512),
    // `_fbp` / `_fbc` are first-party Meta cookies forwarded by the tracker so a
    // server-side Purchase stays attributable even when the browser pixel is blocked.
    fbp: readString(source, ['_fbp', 'fbp'], 512),
    fbc: readString(source, ['_fbc', 'fbc'], 512),
    email: readString(source, ['email', 'customer_email'], 320).toLowerCase(),
    phone: readString(source, ['phone', 'customer_phone'], 32),
  };
}

function isFlatPlatformActive(source, platform, now = Date.now()) {
  if (source?.[`${platform}_enabled`] === false) return false;
  const expiresAt = source?.[`${platform}_expires_at`];
  if (!expiresAt) return true;
  const parsed = Date.parse(expiresAt);
  return !Number.isFinite(parsed) || parsed > now;
}

// Converts the flat `section:site:{clientId}:{brandId}:tracking_settings` shape
// into the nested per-channel config required by `buildCapiRequests()`.
// This guarantees Social CAPI brands WITHOUT a custom domain still fire events.
export function flatTrackingToCapiConfig(source, now = Date.now()) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return {};
  const view = {};
  const metaPixel = readString(source, ['meta_pixel_id', 'metaPixelId'], 64);
  const metaToken = readString(source, ['meta_access_token', 'metaAccessToken'], 1024);
  if (isFlatPlatformActive(source, 'meta', now) && metaPixel && metaToken) {
    view.meta = {
      pixel_id: metaPixel,
      access_token: metaToken,
      test_event_code: readString(source, ['meta_test_code', 'meta_test_event_code', 'metaTestCode'], 64),
    };
  }
  const ga4Id = readString(source, ['ga4_measurement_id', 'ga4MeasurementId'], 64);
  const ga4Secret = readString(source, ['ga4_api_secret', 'ga4ApiSecret'], 128);
  if (isFlatPlatformActive(source, 'ga4', now) && ga4Id && ga4Secret) {
    view.ga4 = { measurement_id: ga4Id, api_secret: ga4Secret };
  }
  const tiktokPixel = readString(source, ['tiktok_pixel_id', 'tiktokPixelId'], 64);
  const tiktokToken = readString(source, ['tiktok_access_token', 'tiktokAccessToken'], 1024);
  if (isFlatPlatformActive(source, 'tiktok', now) && tiktokPixel && tiktokToken) {
    view.tiktok = { pixel_id: tiktokPixel, access_token: tiktokToken };
  }
  const twitterPixel = readString(source, ['twitter_pixel_id', 'twitterPixelId'], 64);
  const twitterToken = readString(source, ['twitter_token', 'twitterToken', 'twitter_access_token'], 1024);
  if (isFlatPlatformActive(source, 'twitter', now) && twitterPixel && twitterToken) {
    view.x = { pixel_id: twitterPixel, access_token: twitterToken };
  }
  const linkedinId = readString(source, ['linkedin_partner_id', 'linkedinPartnerId', 'linkedin_conversion_id'], 64);
  const linkedinToken = readString(source, ['linkedin_access_token', 'linkedinAccessToken'], 1024);
  if (isFlatPlatformActive(source, 'linkedin', now) && linkedinId && linkedinToken) {
    view.linkedin = { conversion_id: linkedinId, access_token: linkedinToken };
  }
  const pinterestAccount = readString(source, ['pinterest_ad_account_id', 'pinterestAdAccountId'], 64);
  const pinterestToken = readString(source, ['pinterest_access_token', 'pinterestAccessToken'], 1024);
  if (isFlatPlatformActive(source, 'pinterest', now) && pinterestAccount && pinterestToken) {
    view.pinterest = { ad_account_id: pinterestAccount, access_token: pinterestToken };
  }
  return view;
}

// Returns the names of channels that have complete credentials configured (no secrets).
export function connectedCapiChannels(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return [];
  const checks = {
    meta: (c) => Boolean(readString(c, ['pixel_id', 'pixelId', 'dataset_id'], 64) && readString(c, ['access_token', 'accessToken', 'token'], 1024)),
    ga4: (c) => Boolean(readString(c, ['measurement_id', 'measurementId'], 64) && readString(c, ['api_secret', 'apiSecret'], 128)),
    tiktok: (c) => Boolean(readString(c, ['pixel_code', 'pixelCode', 'pixel_id'], 64) && readString(c, ['access_token', 'accessToken', 'token'], 1024)),
    x: (c) => Boolean(readString(c, ['pixel_id', 'pixelId', 'tag_id'], 64) && readString(c, ['access_token', 'accessToken', 'bearer_token', 'token'], 1024)),
    linkedin: (c) => Boolean(readString(c, ['conversion_id', 'conversionId'], 64) && readString(c, ['access_token', 'accessToken', 'token'], 1024)),
    pinterest: (c) => Boolean(readString(c, ['ad_account_id', 'adAccountId', 'advertiser_id'], 64) && readString(c, ['access_token', 'accessToken', 'token'], 1024)),
  };
  return CAPI_CHANNELS.filter((channel) => {
    const channelConfig = config[channel];
    return channelConfig && typeof channelConfig === 'object' && checks[channel](channelConfig);
  });
}

// KV record -> per-brand tracking config. Accepts `capi`, `tracking`,
// `server_side_tracking`, or flat `tracking_settings` fields.
export function readCapiConfig(record, { now = Date.now() } = {}) {
  const source = record?.record && typeof record.record === 'object' ? record.record : record || {};
  for (const key of ['capi', 'tracking', 'server_side_tracking']) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
      return value;
    }
  }
  return flatTrackingToCapiConfig(source, now);
}


async function sha256Hex(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

function userData(payload, meta) {
  return {
    client_ip_address: sanitizeText(meta.ip, 64) || undefined,
    client_user_agent: sanitizeText(meta.userAgent, 512) || undefined,
  };
}

// Hashed customer identifiers (Meta and GA4 both accept SHA-256 hex of the normalised
// value). Only ever hashed — the plain email / phone never leaves the Worker.
async function hashedUserData(payload, meta) {
  const base = userData(payload, meta);
  const email = String(meta.email ?? payload.email ?? '').trim().toLowerCase();
  const phone = String(meta.phone ?? payload.phone ?? '').trim().replace(/[^\d+]/g, '');
  const [em, ph] = await Promise.all([sha256Hex(email), sha256Hex(phone)]);
  if (em) base.em = [em];
  if (ph) base.ph = [ph];
  return base;
}

function conversionValue(payload) {
  if (payload.value === null || !payload.currency) return null;
  return { value: payload.value, currency: payload.currency };
}

async function buildMeta(config, payload, meta) {
  const pixelId = readString(config, ['pixel_id', 'pixelId', 'dataset_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  if (!pixelId || !token) return null;

  const url = new URL(`https://graph.facebook.com/v19.0/${encodeURIComponent(pixelId)}/events`);
  url.searchParams.set('access_token', token);

  const event = {
    event_name: payload.event_name,
    event_time: payload.event_time,
    event_id: payload.event_id,
    event_source_url: payload.event_source_url || undefined,
    action_source: 'website',
    user_data: await hashedUserData(payload, meta),
  };
  if (payload.fbc) {
    event.user_data.fbc = payload.fbc;
  } else if (payload.fbclid) {
    event.user_data.fbc = `fb.1.${payload.event_time * 1000}.${payload.fbclid}`;
  }
  if (payload.fbp) event.user_data.fbp = payload.fbp;
  const money = conversionValue(payload);
  if (money) event.custom_data = money;

  const body = { data: [event] };
  const testEventCode = readString(config, ['test_event_code', 'testEventCode', 'test_code'], 64);
  if (testEventCode) body.test_event_code = testEventCode;

  return {
    channel: 'meta',
    url: url.toString(),
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    },
  };
}

function buildGa4(config, payload) {
  const measurementId = readString(config, ['measurement_id', 'measurementId'], 64);
  const apiSecret = readString(config, ['api_secret', 'apiSecret'], 128);
  if (!measurementId || !apiSecret) return null;

  const url = new URL('https://www.google-analytics.com/mp/collect');
  url.searchParams.set('measurement_id', measurementId);
  url.searchParams.set('api_secret', apiSecret);

  const params = {
    page_location: payload.event_source_url || undefined,
    page_referrer: payload.referrer || undefined,
    page_title: payload.page_title || undefined,
    engagement_time_msec: 1,
    session_id: payload.event_id,
  };
  const money = conversionValue(payload);
  if (money) {
    params.value = money.value;
    params.currency = money.currency;
  }
  // GA4 dedup: `transaction_id` must equal the Meta `event_id` for a Purchase so the same
  // order is counted once (browser gtag + server-side Measurement Protocol).
  if (payload.event_name === 'Purchase') params.transaction_id = payload.event_id;

  return {
    channel: 'ga4',
    url: url.toString(),
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_id: payload.event_id,
        events: [{ name: payload.event_name, params }],
      }),
    },
  };
}

async function buildTiktok(config, payload, meta) {
  const pixelCode = readString(config, ['pixel_code', 'pixelCode', 'pixel_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  if (!pixelCode || !token) return null;

  const user = await hashedUserData(payload, meta);
  if (payload.ttclid) user.ttclid = payload.ttclid;

  return {
    channel: 'tiktok',
    url: 'https://business-api.tiktok.com/open_api/v1.3/pixel/track/',
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'Access-Token': token },
      body: JSON.stringify({
        event_source: 'web',
        event_source_id: pixelCode,
        data: [
          {
            event: payload.event_name,
            event_time: payload.event_time,
            event_id: payload.event_id,
            page: { url: payload.event_source_url || undefined },
            user,
            properties: conversionValue(payload) || undefined,
          },
        ],
      }),
    },
  };
}

async function buildX(config, payload, meta) {
  const pixelId = readString(config, ['pixel_id', 'pixelId', 'tag_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'bearer_token', 'token'], 1024);
  if (!pixelId || !token) return null;

  const user = await hashedUserData(payload, meta);
  if (payload.twclid) user.twclid = payload.twclid;

  return {
    channel: 'x',
    url: 'https://ads-api.x.com/12/measurement/event',
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        pixel_id: pixelId,
        event_name: payload.event_name,
        event_time: payload.event_time,
        event_id: payload.event_id,
        event_source_url: payload.event_source_url || undefined,
        user,
        conversion_value: conversionValue(payload) || undefined,
      }),
    },
  };
}

async function buildLinkedin(config, payload) {
  const conversionId = readString(config, ['conversion_id', 'conversionId'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  // LinkedIn requires a first-party tracking UUID; without `li_fat_id` the event cannot
  // be attributed, so the channel is skipped instead of sending an unusable payload.
  if (!conversionId || !token || !payload.li_fat_id) return null;

  return {
    channel: 'linkedin',
    url: 'https://api.linkedin.com/rest/conversionEvents',
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
        'LinkedIn-Version': readString(config, ['api_version', 'apiVersion'], 16) || '202409',
        'X-Restli-Protocol-Version': '2.0.0',
      },
      body: JSON.stringify({
        conversion: `urn:lla:llaPartnerConversion:${conversionId}`,
        conversionHappenedAt: payload.event_time * 1000,
        eventId: payload.event_id,
        user: {
          userIds: [{ idType: 'LINKEDIN_FIRST_PARTY_ADS_TRACKING_UUID', idValue: payload.li_fat_id }],
        },
      }),
    },
  };
}

async function buildPinterest(config, payload, meta) {
  const adAccountId = readString(config, ['ad_account_id', 'adAccountId', 'advertiser_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  if (!adAccountId || !token) return null;

  const user = await hashedUserData(payload, meta);
  if (payload.epik) user.click_id = payload.epik;

  return {
    channel: 'pinterest',
    url: `https://api.pinterest.com/v5/ad_accounts/${encodeURIComponent(adAccountId)}/events`,
    init: {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        data: [
          {
            event_name: payload.event_name,
            action_source: 'web',
            event_time: payload.event_time,
            event_id: payload.event_id,
            event_source_url: payload.event_source_url || undefined,
            user_data: user,
            custom_data: conversionValue(payload) || undefined,
          },
        ],
      }),
    },
  };
}

const BUILDERS = {
  meta: buildMeta,
  ga4: buildGa4,
  tiktok: buildTiktok,
  x: buildX,
  linkedin: buildLinkedin,
  pinterest: buildPinterest,
};

export async function buildChannelRequest(channel, config, payload, meta = {}) {
  const builder = BUILDERS[channel];
  if (!builder || !config || typeof config !== 'object') return null;
  try {
    return (await builder(config, payload, meta)) || null;
  } catch {
    return null;
  }
}

export async function buildCapiRequests(config, payload, meta = {}) {
  const requests = [];
  for (const channel of CAPI_CHANNELS) {
    const request = await buildChannelRequest(channel, config?.[channel], payload, meta);
    if (request) requests.push(request);
  }
  return requests;
}

function timeoutSignal(env) {
  const parsed = Number(env?.CAPI_TIMEOUT_MS);
  const ms = Number.isFinite(parsed) && parsed > 0 ? parsed : 5000;
  try {
    if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
      return AbortSignal.timeout(ms);
    }
  } catch {
    // ignore
  }
  return undefined;
}

// Fan-out used inside ctx.waitUntil(). Returns only { channel, ok, status }.
export async function dispatchCapi(env, config, payload, meta = {}) {
  const requests = await buildCapiRequests(config, payload, meta);
  if (requests.length === 0) return [];

  const signal = timeoutSignal(env);
  return Promise.all(
    requests.map(async (request) => {
      try {
        const response = await fetch(request.url, signal ? { ...request.init, signal } : request.init);
        return { channel: request.channel, ok: response.ok, status: response.status };
      } catch {
        return { channel: request.channel, ok: false, status: 0 };
      }
    }),
  );
}

// ---------------------------------------------------------------------------
// Per-brand tracking config lookup (SOCIAL_AGENT_WEBSITE_SERVICE_KV)
// ---------------------------------------------------------------------------

function trackingSettingsKey(clientId, brandId) {
  const client = String(clientId || '').trim().toLowerCase();
  const brand = String(brandId || '').trim();
  if (!client || !brand) return '';
  return `${TRACKING_SETTINGS_PREFIX}${client}:${brand}${TRACKING_SETTINGS_SUFFIX}`;
}

export async function readBrandTrackingDocument(env, { clientId = '', brandId = '' } = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.get !== 'function') return null;
  const key = trackingSettingsKey(clientId, brandId);
  if (!key) return null;
  try {
    const raw = await kv.get(key);
    const parsed = raw ? (typeof raw === 'string' ? JSON.parse(raw) : raw) : null;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// `hostname -> record.capi`, then `section:site:{client_id}:{brand_id}:tracking_settings`
// (nested `capi` or flat fields for Social CAPI brands without a custom domain).
// Only per-brand tokens are ever returned: there is no global token fallback.
export async function readBrandTrackingConfig(env, { hostname = '', clientId = '', brandId = '', now = Date.now() } = {}) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv || typeof kv.get !== 'function') return {};
  const host = String(hostname || '').trim().toLowerCase();
  if (host) {
    try {
      const raw = await kv.get(host);
      const record = raw ? JSON.parse(raw) : null;
      const capi = readCapiConfig(record, { now });
      if (Object.keys(capi).length) return capi;
    } catch {
      // fall through to the section document
    }
  }
  const document = await readBrandTrackingDocument(env, { clientId, brandId });
  if (document) {
    return readCapiConfig(document?.record ? document : { record: document }, { now });
  }
  return {};
}

// ---------------------------------------------------------------------------
// Monthly (30-day) CAPI Event Quota Tracking in KV
// Key format: `capi_usage:{brand}:{YYYY-MM}`
// ---------------------------------------------------------------------------

export const CAPI_BASE_MONTHLY_QUOTA = 100000;
export const CAPI_EXTRA_PACK_EVENTS = 100000;
export const CAPI_PERIOD_DAYS = 30;
const CAPI_USAGE_TTL_SECONDS = 62 * 24 * 60 * 60;

export function capiMonthBucket(now = Date.now()) {
  const d = new Date(now);
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function capiUsageKey(brandCode, now = Date.now()) {
  const brand = String(brandCode || 'default').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  return `capi_usage:${brand || 'default'}:${capiMonthBucket(now)}`;
}

function activeExtraCapiPacks(servicesDoc, now = Date.now()) {
  if (!servicesDoc || typeof servicesDoc !== 'object') return 0;
  const map = servicesDoc.services && typeof servicesDoc.services === 'object' ? servicesDoc.services : servicesDoc;
  const entry = map.extra_capi_events_100k;
  if (!entry || typeof entry !== 'object') return 0;
  if (entry.status !== 'on' && entry.active !== true) return 0;
  const expires = Date.parse(entry.expires_at || '');
  if (!Number.isFinite(expires) || expires <= now) return 0;
  const qty = Math.floor(Number(entry.qty || entry.quantity || entry.packs || 1));
  return Number.isFinite(qty) && qty > 0 ? qty : 1;
}

export function readCapiServiceEntitlement(
  servicesDoc,
  serviceIds = ['social_capi', 'site_capi', 'capi'],
  now = Date.now(),
) {
  if (!servicesDoc || typeof servicesDoc !== 'object') {
    return { checked: false, allowed: true, expired: false, service_id: '' };
  }
  const map = servicesDoc.services && typeof servicesDoc.services === 'object' ? servicesDoc.services : servicesDoc;
  let matchedAny = false;
  let firstMatchedId = '';
  for (const rawId of Array.isArray(serviceIds) ? serviceIds : []) {
    const id = String(rawId || '').trim().toLowerCase();
    const entry = id ? map[id] : null;
    if (!entry || typeof entry !== 'object') continue;
    matchedAny = true;
    if (!firstMatchedId) firstMatchedId = id;
    const isOn = String(entry.status || '').toLowerCase() === 'on' || entry.active === true;
    const expires = Date.parse(entry.expires_at || '');
    if (isOn && Number.isFinite(expires) && expires > now) {
      return { checked: true, allowed: true, expired: false, service_id: id };
    }
  }
  if (!matchedAny) {
    return { checked: false, allowed: true, expired: false, service_id: '' };
  }
  return { checked: true, allowed: false, expired: true, service_id: firstMatchedId };
}

export async function readCapiQuotaStatus(
  env,
  brandCode,
  { clientId = '', now = Date.now(), serviceIds = ['social_capi', 'site_capi', 'capi'] } = {},
) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || env?.BRAND_KV;
  const month = capiMonthBucket(now);
  const key = capiUsageKey(brandCode, now);
  let used = 0;
  let extraPacks = 0;
  let entitlement = { checked: false, allowed: true, expired: false, service_id: '' };
  if (kv && typeof kv.get === 'function') {
    try {
      const rawUsed = await kv.get(key);
      const parsedUsed = Number(rawUsed);
      if (Number.isFinite(parsedUsed) && parsedUsed > 0) used = Math.floor(parsedUsed);
    } catch {
      used = 0;
    }
    if (clientId) {
      try {
        const rawClientId = String(clientId).trim();
        let rawServices = await kv.get(`client:${rawClientId}:services`);
        if (!rawServices && rawClientId.toLowerCase() !== rawClientId) {
          rawServices = await kv.get(`client:${rawClientId.toLowerCase()}:services`);
        }
        const servicesDoc = rawServices ? (typeof rawServices === 'string' ? JSON.parse(rawServices) : rawServices) : null;
        extraPacks = activeExtraCapiPacks(servicesDoc, now);
        entitlement = readCapiServiceEntitlement(servicesDoc, serviceIds, now);
      } catch {
        extraPacks = 0;
      }
    }
  }
  const limit = CAPI_BASE_MONTHLY_QUOTA + (extraPacks * CAPI_EXTRA_PACK_EVENTS);
  return {
    brand: String(brandCode || '').trim(),
    month,
    key,
    used,
    limit,
    remaining: Math.max(0, limit - used),
    extra_packs: extraPacks,
    period_days: CAPI_PERIOD_DAYS,
    service_active: entitlement.allowed,
    service_expired: entitlement.expired,
    service_id: entitlement.service_id,
    exceeded: used >= limit,
  };
}

export async function consumeCapiQuota(env, brandCode, count = 1, { clientId = '', now = Date.now() } = {}) {
  const status = await readCapiQuotaStatus(env, brandCode, { clientId, now });
  const delta = Math.max(0, Math.floor(Number(count) || 0));
  if (delta <= 0) return status;
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV || env?.BRAND_KV;
  const nextUsed = status.used + delta;
  if (kv && typeof kv.put === 'function') {
    try {
      await kv.put(status.key, String(nextUsed), { expirationTtl: CAPI_USAGE_TTL_SECONDS });
    } catch {
      // ignore KV write errors so purchase flow never breaks
    }
  }
  return {
    ...status,
    used: nextUsed,
    remaining: Math.max(0, status.limit - nextUsed),
    exceeded: nextUsed >= status.limit,
  };
}

// Server-side `Purchase` straight from checkoutworker (no extra hop to gatewayworker).
// NEVER throws and never blocks payment verification: a CAPI failure is reported as a
// status list only.
export async function dispatchPurchaseCapi(env, {
  hostname = '',
  clientId = '',
  brandId = '',
  brandCode = '',
  invoiceNo = '',
  value = 0,
  currency = '',
  customerEmail = '',
  customerPhone = '',
  eventSourceUrl = '',
  ip = '',
  userAgent = '',
  fbp = '',
  fbc = '',
  config = null,
  now = Date.now(),
} = {}) {
  const eventId = String(invoiceNo || '').trim();
  if (!eventId) return { ok: false, skipped: true, error: 'missing_event_id' };
  let tracking = null;
  if (config && typeof config === 'object') {
    if (config.track_purchase === false) return { ok: true, skipped: true, error: 'event_disabled' };
    const hasChannelKeys = CAPI_CHANNELS.some((ch) => config[ch] && typeof config[ch] === 'object');
    tracking = hasChannelKeys ? config : readCapiConfig(config, { now });
  } else {
    const trackingDoc = await readBrandTrackingDocument(env, { clientId, brandId });
    if (trackingDoc && trackingDoc.track_purchase === false) {
      return { ok: true, skipped: true, error: 'event_disabled' };
    }
    tracking = await readBrandTrackingConfig(env, { hostname, clientId, brandId, now });
  }
  if (!tracking || !Object.keys(tracking).length) return { ok: true, skipped: true, error: 'no_tracking_config' };

  const amount = Number(value) || 0;
  const code = String(currency || '').trim().toUpperCase();
  const payload = {
    event_name: 'Purchase',
    event_id: eventId,
    transaction_id: eventId,
    event_time: Math.floor(now / 1000),
    event_source_url: normalizeUrl(eventSourceUrl),
    referrer: '',
    page_title: '',
    hostname: String(hostname || '').trim().toLowerCase(),
    value: amount > 0 ? amount : null,
    currency: /^[A-Z]{3}$/.test(code) ? code : '',
    fbclid: '', gclid: '', ttclid: '', twclid: '', li_fat_id: '', epik: '',
    fbp: sanitizeText(fbp, 512),
    fbc: sanitizeText(fbc, 512),
    email: String(customerEmail || '').trim().toLowerCase(),
    phone: String(customerPhone || '').trim(),
  };
  try {
    const quotaKeyBrand = String(brandCode || '').trim() || brandId || hostname || 'default';
    const quotaBefore = await readCapiQuotaStatus(env, quotaKeyBrand, { clientId, now });
    if (quotaBefore.service_expired) {
      return { ok: false, skipped: true, error: 'capi_subscription_expired', quota: quotaBefore };
    }
    if (quotaBefore.exceeded) {
      return { ok: false, skipped: true, error: 'capi_quota_exceeded', quota: quotaBefore };
    }
    const results = await dispatchCapi(env, tracking, payload, { ip, userAgent, email: payload.email, phone: payload.phone });
    const quota = await consumeCapiQuota(env, quotaKeyBrand, Math.max(1, results.length), { clientId, now });
    return { ok: true, event_id: eventId, transaction_id: eventId, results, quota };
  } catch (error) {
    return { ok: false, error: String(error?.message || error).slice(0, 160) };
  }
}

export default {
  CAPI_CHANNELS,
  CAPI_MAX_PAYLOAD_BYTES,
  CAPI_BASE_MONTHLY_QUOTA,
  CAPI_EXTRA_PACK_EVENTS,
  CAPI_PERIOD_DAYS,
  capiMonthBucket,
  capiUsageKey,
  readCapiServiceEntitlement,
  readCapiQuotaStatus,
  consumeCapiQuota,
  normalizePingPayload,
  flatTrackingToCapiConfig,
  connectedCapiChannels,
  readCapiConfig,
  readBrandTrackingDocument,
  readBrandTrackingConfig,
  buildChannelRequest,
  buildCapiRequests,
  dispatchCapi,
  dispatchPurchaseCapi,
};
