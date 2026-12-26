// Path + query parsing for the checkout Worker.
//
// Supported shapes (the FIRST path segment decides everything — never the hostname):
//   /pay/:brand_unique_code/:link_id        -> Step 1 (paylink info form)
//   /web/:brand_unique_code/:invoice_no     -> Step 2 (website checkout, no login)
//   /social/:brand_unique_code/:order_id    -> Step 2 (social / DM checkout, no login)
//
// Anything else answers a clean 400 (malformed/incomplete) or 404 (unknown route).

import { sanitizeText } from './html.js';

export const CHECKOUT_MODES = ['pay', 'social', 'web'];
export const BRAND_CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{1,63}$/;
export const RECORD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const MAX_QUERY_KEYS = 40;
const MAX_QUERY_VALUE = 512;
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function decodeSegment(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function fail(status, error, message) {
  return { ok: false, status, error, message };
}

export function parseCheckoutPath(pathname) {
  const raw = typeof pathname === 'string' && pathname ? pathname : '/';
  const segments = raw.replace(/^\/+/, '').split('/');
  while (segments.length > 0 && segments[segments.length - 1] === '') segments.pop();

  if (segments.length === 0) {
    return fail(404, 'not_found', 'This checkout link is not valid.');
  }

  const mode = segments[0].toLowerCase();
  if (!CHECKOUT_MODES.includes(mode)) {
    return fail(404, 'unknown_checkout_mode', `Unknown checkout type "${sanitizeText(segments[0], 32)}".`);
  }
  if (segments.length > 3) {
    return fail(404, 'unexpected_segments', 'This checkout link has extra path segments.');
  }
  if (segments.length < 3) {
    const example = mode === 'pay' ? '/pay/:brand_unique_code/:link_id' : `/${mode}/:brand_unique_code/:invoice_id`;
    return fail(400, 'incomplete_checkout_path', `Checkout links look like ${example}.`);
  }

  const brandUniqueCode = decodeSegment(segments[1]);
  const recordId = decodeSegment(segments[2]);
  if (brandUniqueCode === null || recordId === null) {
    return fail(400, 'malformed_path', 'This checkout link is not correctly URL-encoded.');
  }
  if (!BRAND_CODE_RE.test(brandUniqueCode)) {
    return fail(400, 'invalid_brand_unique_code', 'The brand code in this checkout link is not valid.');
  }
  if (!RECORD_ID_RE.test(recordId)) {
    return fail(400, 'invalid_record_id', 'The invoice/order id in this checkout link is not valid.');
  }

  return {
    ok: true,
    mode,
    // `channel` and `recordId` are the canonical names; `mode`/`invoiceId` are kept
    // for backwards compatibility with the earlier checkout shell.
    channel: mode,
    brandUniqueCode,
    recordId,
    invoiceId: recordId,
    path: `/${mode}/${brandUniqueCode}/${recordId}`,
  };
}

function sanitizeKey(rawKey) {
  const key = sanitizeText(rawKey, 40);
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,39}$/.test(key)) return '';
  if (BLOCKED_KEYS.has(key)) return '';
  return key;
}

function sanitizeValue(rawValue) {
  return sanitizeText(rawValue, MAX_QUERY_VALUE);
}

// Query parameters are parsed defensively: unknown/prototype-polluting keys are dropped,
// values are length-capped and stripped of control characters. They are always rendered
// through escapeHtml / escaped JSON.
export function parseQueryParams(search) {
  const params = Object.create(null);
  let dropped = 0;
  let kept = 0;
  let searchParams;
  try {
    searchParams = new URLSearchParams(search || '');
  } catch {
    return { params, dropped: 0, kept: 0 };
  }

  for (const [rawKey, rawValue] of searchParams) {
    const key = sanitizeKey(rawKey);
    if (!key) {
      dropped += 1;
      continue;
    }
    if (!(key in params) && kept >= MAX_QUERY_KEYS) {
      dropped += 1;
      continue;
    }
    const value = sanitizeValue(rawValue);
    if (key in params) {
      const existing = params[key];
      params[key] = Array.isArray(existing) ? [...existing, value] : [existing, value];
    } else {
      params[key] = value;
      kept += 1;
    }
  }

  return { params, dropped, kept };
}

function firstValue(value) {
  return Array.isArray(value) ? value[0] : value;
}

export function readSignatureParams(params = {}) {
  return {
    sig: sanitizeText(firstValue(params.sig), 128).toLowerCase(),
    ts: sanitizeText(firstValue(params.ts), 20),
    ref: sanitizeText(firstValue(params.ref), 200),
    ct: sanitizeText(firstValue(params.ct), 4096),
    step: sanitizeText(firstValue(params.step), 20).toLowerCase(),
  };
}

export function readCheckoutSummary(params = {}) {
  const amount = Number(params.amount ?? params.total ?? NaN);
  const currency = sanitizeText(params.currency, 8).toUpperCase();
  return {
    amount: Number.isFinite(amount) ? amount : null,
    currency: /^[A-Z]{3}$/.test(currency) ? currency : '',
    productName: sanitizeText(params.product_name ?? params.product ?? '', 120),
    embed: params.embed === '1' || params.embed === 'true',
    lang: sanitizeText(params.lang, 8),
  };
}
