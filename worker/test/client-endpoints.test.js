// `GET /api/auth/client/secret` must hand back the caller's own hmac_secret together
// with the two public endpoints the dashboard / Android app needs — one JWT login only,
// no separate SMS login endpoint, and never a server secret.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_CHECKOUT_WS_URL,
  DEFAULT_SMS_WEBHOOK_URL,
  clientEndpoints,
} from '../src/mother-client/endpoints.js';

test('client endpoints default to the public checkout host', () => {
  const endpoints = clientEndpoints({});
  assert.equal(endpoints.ws_url, 'wss://checkout.socialagent.site/ws/mfs');
  assert.equal(endpoints.webhook_url, 'https://checkout.socialagent.site/api/sms-forwarder');
  assert.equal(endpoints.ws_url, DEFAULT_CHECKOUT_WS_URL);
  assert.equal(endpoints.webhook_url, DEFAULT_SMS_WEBHOOK_URL);
});

test('a deployment can override the endpoints and blank values fall back', () => {
  const overridden = clientEndpoints({
    CHECKOUT_WS_URL: '  wss://checkout.example.com/ws/mfs  ',
    SMS_WEBHOOK_URL: 'https://hooks.example.com/sms',
  });
  assert.equal(overridden.ws_url, 'wss://checkout.example.com/ws/mfs');
  assert.equal(overridden.webhook_url, 'https://hooks.example.com/sms');

  const blank = clientEndpoints({ CHECKOUT_WS_URL: '   ', SMS_WEBHOOK_URL: '' });
  assert.equal(blank.ws_url, DEFAULT_CHECKOUT_WS_URL);
  assert.equal(blank.webhook_url, DEFAULT_SMS_WEBHOOK_URL);
});

test('the endpoint payload never carries a server secret', () => {
  const payload = clientEndpoints({ HMAC_SECRET: 'must-not-leak', JWT_Secret: 'must-not-leak' });
  const serialized = JSON.stringify(payload);
  assert.deepEqual(Object.keys(payload).sort(), ['webhook_url', 'ws_url']);
  assert.equal(serialized.includes('must-not-leak'), false);
  assert.equal(/JWT_Secret|HMAC_SECRET|hmac_secret/.test(serialized), false);
});
