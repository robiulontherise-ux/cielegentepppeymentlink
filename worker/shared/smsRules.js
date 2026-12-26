// Country-wise SMS forwarder rules (shared by authworker + accessmaintainworker).
//
// Source of truth at runtime: SOCIAL_AGENT_WEBSITE_SERVICE_KV key `platform:sms-rules`.
//
// Shape (one entry per country):
//   {
//     "version": 1,
//     "default_country": "Bangladesh",
//     "countries": {
//       "Bangladesh": {
//         "country": "Bangladesh",
//         "sender_number": "bKash | NAGAD | 16216 | upay | Rocket",
//         "text_filter": "(?i)(?:TrxID|TxnID|TxID)\\s*[:\\s]\\s*([A-Z0-9]+)",
//         "headers": "{\"Content-Type\":\"application/json\"}",
//         "json_payload_template": "{\"from\":\"%from%\",...}",
//         "webhook_edge_url": "https://checkout.socialagent.site/api/sms-forwarder",
//         "heartbeat_edge_url": "https://checkout.socialagent.site/api/sms-forwarder/heartbeat",
//         "project_url": "socialagent.site",
//         "anon_key": "",
//         "ws_channel": "all_devices",
//         "dashboard_url": "https://socialagent.site/dashboard",
//         "updated_at": "2026-..."
//       }
//     },
//     "updated_at": "2026-..."
//   }
//
// HARD RULES
//   * `anon_key` is ALWAYS `''`. A Supabase anon key (or any secret) is never stored in
//     this KV value, in Neon, or in a response.
//   * `hmac_secret` is NOT part of a country rule: it is per-client and is set at runtime
//     by authworker (Durable Object + `public.profiles.hmac_secret`).
//   * A saved rule must be usable by the Android forwarder, so the regex, the headers
//     JSON and the payload template are validated before they are written.

export const SMS_RULES_KV_KEY = 'platform:sms-rules';
export const SMS_RULES_VERSION = 1;
export const DEFAULT_SMS_COUNTRY = 'Bangladesh';
export const SMS_WEBHOOK_EDGE_URL = 'https://checkout.socialagent.site/api/sms-forwarder';
export const SMS_HEARTBEAT_EDGE_URL = 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat';

const COUNTRY_RE = /^[A-Za-z][A-Za-z .'-]{1,63}$/;
const MAX_SENDER = 500;
const MAX_REGEX = 400;
const MAX_TEMPLATE = 4000;
const MAX_HEADER_KEYS = 30;
const MAX_URL = 500;

export const DEFAULT_BANGLADESH_RULE = Object.freeze({
  country: DEFAULT_SMS_COUNTRY,
  // MFS-only sender list: the Big 4 mobile wallets (+ 16216 = upay short code).
  // BRAC Bank was removed on purpose — no bank SMS is forwarded any more. Super Admin
  // can still add `tap` / `mCash` etc. from the UI.
  sender_number: 'bKash | NAGAD | 16216 | upay | Rocket',
  text_filter: '(?i)(?:TrxID|TxnID|TxID)\\s*[:\\s]\\s*([A-Z0-9]+)',
  headers: '{"Content-Type":"application/json"}',
  json_payload_template: '{"from":"%from%","text":"%text%","sentStamp":%sentStamp%,"receivedStamp":%receivedStamp%,"sim":"%sim%"}',
  webhook_edge_url: SMS_WEBHOOK_EDGE_URL,
  heartbeat_edge_url: SMS_HEARTBEAT_EDGE_URL,
  project_url: 'socialagent.site',
  anon_key: '',
  ws_channel: 'all_devices',
  dashboard_url: 'https://socialagent.site/dashboard',
});

function text(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function normalizeCountryName(value) {
  const country = text(value, 64);
  return COUNTRY_RE.test(country) ? country : '';
}

// `(?i)` is a PCRE/Supabase-style inline flag that JavaScript does not accept, so it is
// stripped before compiling the pattern with the `i` flag.
export function compileSmsTextFilter(pattern) {
  const source = text(pattern, MAX_REGEX);
  if (!source) return null;
  const inline = /^\(\?([imsu]+)\)/.exec(source);
  const flags = inline ? [...new Set(inline[1].split(''))].filter((flag) => 'imsu'.includes(flag)).join('') : '';
  const body = inline ? source.slice(inline[0].length) : source;
  try {
    return new RegExp(body, flags);
  } catch {
    return null;
  }
}

export function isValidSmsTextFilter(pattern) {
  return compileSmsTextFilter(pattern) !== null;
}

function parseHeaders(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      const name = text(key, 80);
      if (!name || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(name)) return { ok: false, error: 'invalid_headers' };
      if (typeof entry !== 'string' && typeof entry !== 'number') return { ok: false, error: 'invalid_headers' };
      out[name] = String(entry).slice(0, 300);
      if (Object.keys(out).length > MAX_HEADER_KEYS) return { ok: false, error: 'invalid_headers' };
    }
    return { ok: true, value: out };
  }
  if (typeof value !== 'string' || !value.trim()) return { ok: false, error: 'invalid_headers' };
  try {
    const parsed = JSON.parse(value);
    return parseHeaders(parsed);
  } catch {
    return { ok: false, error: 'invalid_headers' };
  }
}

// The Android app substitutes `%from%` / `%sentStamp%` style placeholders before it
// posts the payload, so the template itself is not strict JSON until they are filled in
// (`"sentStamp":%sentStamp%` is intentionally unquoted). Replace every placeholder with a
// harmless literal and validate the result instead.
export function resolveSmsTemplatePlaceholders(template) {
  return String(template ?? '')
    // Inside a JSON string literal a placeholder becomes a plain string value...
    .replace(/"(?:[^"\\]|\\.)*"/g, (literal) => literal.replace(/%[A-Za-z0-9_]+%/g, 'x'))
    // ...and an unquoted placeholder becomes a number.
    .replace(/%[A-Za-z0-9_]+%/g, '0');
}

export function isValidSmsPayloadTemplate(template) {
  const source = text(template, MAX_TEMPLATE);
  if (!source) return false;
  try {
    const parsed = JSON.parse(resolveSmsTemplatePlaceholders(source));
    return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function httpsUrl(value) {
  const raw = text(value, MAX_URL);
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

/**
 * Validates one country rule. Unknown fields are dropped, `anon_key` is always `''`
 * and `hmac_secret` can never be supplied here.
 *
 * @returns {{ ok: boolean, error: string, value: object|null }}
 */
export function normalizeSmsRule(raw, { country = '', now = new Date() } = {}) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const name = normalizeCountryName(source.country || country);
  if (!name) return { ok: false, error: 'invalid_country', value: null };

  const senderNumber = text(source.sender_number, MAX_SENDER);
  if (!senderNumber) return { ok: false, error: 'invalid_sender_number', value: null };

  const textFilter = text(source.text_filter, MAX_REGEX);
  if (!isValidSmsTextFilter(textFilter)) return { ok: false, error: 'invalid_text_filter', value: null };

  const headers = parseHeaders(source.headers);
  if (!headers.ok) return { ok: false, error: 'invalid_headers', value: null };

  const payloadTemplate = text(source.json_payload_template, MAX_TEMPLATE);
  if (!isValidSmsPayloadTemplate(payloadTemplate)) {
    return { ok: false, error: 'invalid_json_payload_template', value: null };
  }

  const webhookEdgeUrl = httpsUrl(source.webhook_edge_url || source.webhook_url);
  if (!webhookEdgeUrl) return { ok: false, error: 'invalid_webhook_url', value: null };

  const heartbeatEdgeUrl = httpsUrl(source.heartbeat_edge_url);
  if (!heartbeatEdgeUrl) return { ok: false, error: 'invalid_heartbeat_url', value: null };

  return {
    ok: true,
    error: '',
    value: {
      country: name,
      sender_number: senderNumber,
      text_filter: textFilter,
      headers: JSON.stringify(headers.value),
      json_payload_template: payloadTemplate,
      webhook_edge_url: webhookEdgeUrl,
      heartbeat_edge_url: heartbeatEdgeUrl,
      project_url: text(source.project_url, MAX_URL),
      // Never store a Supabase anon key (or any other key) in the database/KV.
      anon_key: '',
      ws_channel: text(source.ws_channel, 64) || 'all_devices',
      dashboard_url: httpsUrl(source.dashboard_url),
      updated_at: text(source.updated_at, 40) || new Date(now).toISOString(),
    },
  };
}

export function defaultSmsRule(country = DEFAULT_SMS_COUNTRY, now = new Date()) {
  const normalized = normalizeSmsRule({ ...DEFAULT_BANGLADESH_RULE, country }, { country, now });
  return normalized.ok ? normalized.value : { ...DEFAULT_BANGLADESH_RULE, updated_at: new Date(now).toISOString() };
}

export function defaultSmsRules(now = new Date()) {
  return {
    version: SMS_RULES_VERSION,
    default_country: DEFAULT_SMS_COUNTRY,
    countries: { [DEFAULT_SMS_COUNTRY]: defaultSmsRule(DEFAULT_SMS_COUNTRY, now) },
    updated_at: new Date(now).toISOString(),
  };
}

// Always returns a usable object: a corrupt KV value can never break device bootstrap.
export function normalizeSmsRules(raw, now = new Date()) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const countries = {};
  const input = source.countries && typeof source.countries === 'object' ? source.countries : {};
  for (const [key, value] of Object.entries(input)) {
    const normalized = normalizeSmsRule(value, { country: key, now });
    if (normalized.ok) countries[normalized.value.country] = normalized.value;
  }
  if (!countries[DEFAULT_SMS_COUNTRY]) {
    countries[DEFAULT_SMS_COUNTRY] = defaultSmsRule(DEFAULT_SMS_COUNTRY, now);
  }
  const defaultCountry = normalizeCountryName(source.default_country) || DEFAULT_SMS_COUNTRY;
  return {
    version: SMS_RULES_VERSION,
    default_country: countries[defaultCountry] ? defaultCountry : DEFAULT_SMS_COUNTRY,
    countries,
    updated_at: text(source.updated_at, 40) || new Date(now).toISOString(),
  };
}

// The rule a device of `country` must use, or null when the country has no rule yet.
export function smsRuleForCountry(rules, country) {
  const normalized = normalizeSmsRules(rules);
  const name = normalizeCountryName(country) || normalized.default_country;
  return normalized.countries[name] || null;
}

export function publicSmsRules(rules) {
  const normalized = normalizeSmsRules(rules);
  return {
    version: normalized.version,
    default_country: normalized.default_country,
    countries: normalized.countries,
    updated_at: normalized.updated_at,
  };
}

export async function readSmsRules(env, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  let raw = null;
  try {
    const stored = await kv?.get(SMS_RULES_KV_KEY);
    if (stored) raw = JSON.parse(stored);
  } catch {
    raw = null;
  }
  return { rules: normalizeSmsRules(raw, now), raw, source: raw ? 'kv' : 'fallback' };
}

export async function saveSmsRules(env, rules, now = new Date()) {
  const kv = env?.SOCIAL_AGENT_WEBSITE_SERVICE_KV;
  if (!kv) return { ok: false, error: 'kv_not_configured', rules: null };
  const normalized = normalizeSmsRules(rules, now);
  const next = { ...normalized, updated_at: new Date(now).toISOString() };
  try {
    await kv.put(SMS_RULES_KV_KEY, JSON.stringify(next));
  } catch (error) {
    return { ok: false, error: String(error?.message || error), rules: null };
  }
  return { ok: true, error: '', rules: next };
}

// Applies a PUT body: either one country (`{ country, ...rule }`) or a full
// `{ countries: {...} }` document. A validation failure never touches KV.
export function mergeSmsRules(rules, body, now = new Date()) {
  const current = normalizeSmsRules(rules, now);
  const patch = body && typeof body === 'object' ? body : {};
  const countries = { ...current.countries };

  if (patch.countries && typeof patch.countries === 'object' && !Array.isArray(patch.countries)) {
    for (const [key, value] of Object.entries(patch.countries)) {
      const normalized = normalizeSmsRule(value, { country: key, now });
      if (!normalized.ok) return { ok: false, error: normalized.error, field: key, rules: current };
      countries[normalized.value.country] = normalized.value;
    }
  } else {
    const country = normalizeCountryName(patch.country) || current.default_country;
    const base = countries[country] || {};
    const normalized = normalizeSmsRule({ ...base, ...patch }, { country, now });
    if (!normalized.ok) return { ok: false, error: normalized.error, field: country, rules: current };
    countries[normalized.value.country] = normalized.value;
  }

  const defaultCountry = normalizeCountryName(patch.default_country) || current.default_country;
  return {
    ok: true,
    error: '',
    field: '',
    rules: {
      version: SMS_RULES_VERSION,
      default_country: countries[defaultCountry] ? defaultCountry : DEFAULT_SMS_COUNTRY,
      countries,
      updated_at: new Date(now).toISOString(),
    },
  };
}

