// Server-side (Conversions API) fan-out for Custom Website visitors.
//
// Six channels are attempted for every `/api/capi/ping`:
//   Meta (Facebook) CAPI, Google Analytics 4 Measurement Protocol, TikTok Events API,
//   X (Twitter) Ads, LinkedIn Conversions API, Pinterest Conversions API.
// A channel is skipped when its config (or its required click id) is missing.
// Secrets never leave the Worker: nothing is logged and the result only carries status codes.

import { normalizeUrl, sanitizeText } from './html.js';

export const CAPI_CHANNELS = ['meta', 'ga4', 'tiktok', 'x', 'linkedin', 'pinterest'];
export const CAPI_MAX_PAYLOAD_BYTES = 8 * 1024;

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
  };
}

// KV record -> per-brand tracking config. Accepts `capi`, `tracking` or
// `server_side_tracking` so the dashboard/website service can write either shape.
export function readCapiConfig(record) {
  const source = record?.record && typeof record.record === 'object' ? record.record : record || {};
  for (const key of ['capi', 'tracking', 'server_side_tracking']) {
    const value = source[key];
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  }
  return {};
}

function userData(payload, meta) {
  return {
    client_ip_address: sanitizeText(meta.ip, 64) || undefined,
    client_user_agent: sanitizeText(meta.userAgent, 512) || undefined,
  };
}

function conversionValue(payload) {
  if (payload.value === null || !payload.currency) return null;
  return { value: payload.value, currency: payload.currency };
}

function buildMeta(config, payload, meta) {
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
    user_data: userData(payload, meta),
  };
  if (payload.fbclid) {
    event.user_data.fbc = `fb.1.${payload.event_time * 1000}.${payload.fbclid}`;
  }
  const money = conversionValue(payload);
  if (money) event.custom_data = money;

  const body = { data: [event] };
  const testEventCode = readString(config, ['test_event_code', 'testEventCode'], 64);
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

function buildTiktok(config, payload, meta) {
  const pixelCode = readString(config, ['pixel_code', 'pixelCode', 'pixel_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  if (!pixelCode || !token) return null;

  const user = userData(payload, meta);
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

function buildX(config, payload, meta) {
  const pixelId = readString(config, ['pixel_id', 'pixelId', 'tag_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'bearer_token', 'token'], 1024);
  if (!pixelId || !token) return null;

  const user = userData(payload, meta);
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

function buildLinkedin(config, payload) {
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

function buildPinterest(config, payload, meta) {
  const adAccountId = readString(config, ['ad_account_id', 'adAccountId', 'advertiser_id'], 64);
  const token = readString(config, ['access_token', 'accessToken', 'token'], 1024);
  if (!adAccountId || !token) return null;

  const user = userData(payload, meta);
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

export function buildChannelRequest(channel, config, payload, meta = {}) {
  const builder = BUILDERS[channel];
  if (!builder || !config || typeof config !== 'object') return null;
  try {
    return builder(config, payload, meta) || null;
  } catch {
    return null;
  }
}

export function buildCapiRequests(config, payload, meta = {}) {
  const requests = [];
  for (const channel of CAPI_CHANNELS) {
    const request = buildChannelRequest(channel, config?.[channel], payload, meta);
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
  const requests = buildCapiRequests(config, payload, meta);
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
