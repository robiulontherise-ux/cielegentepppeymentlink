// `GET /api/app/device-config` — authorization + payload (pure, unit-testable).
//
// Rules
//   * no session token                     -> 401 unauthorized
//   * brand_id not owned by the caller     -> 403 brand_not_allowed
//   * device row belongs to ANOTHER client -> 403 device_not_owned
//   * no rule row for this device          -> 404 device_not_found
//
// The response carries the caller's own per-client `hmac_secret`. It is returned only to
// an authenticated owner and must never be logged.

import { DEFAULT_DEVICE_COUNTRY } from './bootstrap.js';

export const DEVICE_CONFIG_FIELDS = Object.freeze([
  'device_id',
  'brand_id',
  'country',
  'sender_number',
  'text_filter',
  'headers',
  'json_payload_template',
  'webhook_url',
  'ws_url',
  'heartbeat_ws_url',
  'hmac_secret',
]);

function text(value, max = 4000) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * @param {object} options
 * @param {object|null} options.auth      `{ clientId }` or null when the JWT is missing
 * @param {boolean}     options.brandOwned
 * @param {object|null} options.row       the caller's own rule row (or null)
 * @param {boolean}     [options.foreign] a row exists but belongs to another client
 * @returns {{ ok: boolean, status: number, error: string }}
 */
export function authorizeDeviceConfig({ auth = null, brandOwned = false, row = null, foreign = false } = {}) {
  if (!auth) return { ok: false, status: 401, error: 'unauthorized' };
  if (!brandOwned) return { ok: false, status: 403, error: 'brand_not_allowed' };
  if (foreign) return { ok: false, status: 403, error: 'device_not_owned' };
  if (!row) return { ok: false, status: 404, error: 'device_not_found' };
  return { ok: true, status: 200, error: '' };
}

export function buildDeviceConfigPayload({ row = {}, rule = {}, endpoints = {}, hmacSecret = '' } = {}) {
  const country = text(row.country, 64) || text(rule.country, 64) || DEFAULT_DEVICE_COUNTRY;
  return {
    ok: true,
    device_id: text(row.device_name || row.device_id, 64),
    brand_id: text(row.brand_id, 128),
    country,
    sender_number: text(row.sender_number, 500) || text(rule.sender_number, 500),
    text_filter: text(row.text_filter, 400) || text(rule.text_filter, 400),
    headers: text(row.headers, 4000) || text(rule.headers, 4000),
    json_payload_template: text(row.json_payload_template, 4000) || text(rule.json_payload_template, 4000),
    // The live signed SMS-forwarder endpoint (never the 405-ing /api/sms-forwarder path).
    webhook_url: text(row.webhook_url, 500) || text(row.webhook_edge_url, 500) || text(rule.webhook_edge_url, 500),
    ws_url: text(endpoints.ws_url, 500),
    heartbeat_ws_url: text(row.heartbeat_edge_url, 500) || text(rule.heartbeat_edge_url, 500),
    hmac_secret: text(hmacSecret, 200),
  };
}

// Never serialize the secret into a log line / error message.
export function maskSecret(secret) {
  const value = String(secret || '');
  if (!value) return '';
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export default {
  DEVICE_CONFIG_FIELDS,
  authorizeDeviceConfig,
  buildDeviceConfigPayload,
  maskSecret,
};
