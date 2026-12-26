import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { verifyMetaChallenge, verifyMetaSignature } from '../src/meta-webhook.js';
import { hmacSha256Hex } from '../../shared/checkoutSignature.js';

const BASE = 'https://api.socialagent.site';
const VERIFY_TOKEN = 'meta-verify-token-for-tests';
const APP_SECRET = 'meta-app-secret-for-tests-0123456789';

function makeEnv(overrides = {}) {
  return {
    META_VERIFY_TOKEN: VERIFY_TOKEN,
    META_APP_SECRET: APP_SECRET,
    ALLOWED_ORIGINS: 'https://socialagent.site',
    ...overrides,
  };
}

function challengeUrl({ mode = 'subscribe', token = VERIFY_TOKEN, challenge = '1158201444' } = {}) {
  const params = new URLSearchParams();
  if (mode !== null) params.set('hub.mode', mode);
  if (token !== null) params.set('hub.verify_token', token);
  if (challenge !== null) params.set('hub.challenge', challenge);
  return `${BASE}/webhooks/meta?${params.toString()}`;
}

test('GET /webhooks/meta returns hub.challenge as text/plain for the correct verify token', async () => {
  const response = await handleRequest(new Request(challengeUrl()), makeEnv());
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') || '', /^text\/plain/);
  assert.equal(await response.text(), '1158201444');
});

test('GET /webhooks/meta rejects a wrong verify token and a wrong mode', async () => {
  const wrongToken = await handleRequest(new Request(challengeUrl({ token: 'nope' })), makeEnv());
  assert.equal(wrongToken.status, 403);

  const wrongMode = await handleRequest(new Request(challengeUrl({ mode: 'unsubscribe' })), makeEnv());
  assert.equal(wrongMode.status, 400);
});

test('GET /webhooks/meta fails closed when META_VERIFY_TOKEN is not configured', async () => {
  const response = await handleRequest(new Request(challengeUrl()), makeEnv({ META_VERIFY_TOKEN: '' }));
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.error, 'meta_verify_token_missing');
});

test('verifyMetaChallenge never echoes the challenge without a configured token', () => {
  const result = verifyMetaChallenge(new URLSearchParams({ 'hub.mode': 'subscribe', 'hub.verify_token': '', 'hub.challenge': '42' }), {});
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
});

test('POST /webhooks/meta accepts a correctly signed payload', async () => {
  const payload = JSON.stringify({ object: 'page', entry: [{ id: '1', time: 1, changes: [] }] });
  const signature = await hmacSha256Hex(APP_SECRET, payload);
  const response = await handleRequest(new Request(`${BASE}/webhooks/meta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: payload,
  }), makeEnv());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.object, 'page');
  assert.equal(body.entries, 1);
});

test('POST /webhooks/meta rejects a tampered body, a missing header and an unsigned app', async () => {
  const payload = JSON.stringify({ object: 'page', entry: [] });
  const signature = await hmacSha256Hex(APP_SECRET, payload);

  const tampered = await handleRequest(new Request(`${BASE}/webhooks/meta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: JSON.stringify({ object: 'page', entry: [{ id: 'evil' }] }),
  }), makeEnv());
  assert.equal(tampered.status, 401);
  assert.equal((await tampered.json()).error, 'invalid_signature');

  const missing = await handleRequest(new Request(`${BASE}/webhooks/meta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: payload,
  }), makeEnv());
  assert.equal(missing.status, 401);
  assert.equal((await missing.json()).error, 'signature_header_missing');

  const unconfigured = await handleRequest(new Request(`${BASE}/webhooks/meta`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${signature}` },
    body: payload,
  }), makeEnv({ META_APP_SECRET: '' }));
  assert.equal(unconfigured.status, 503);
  assert.equal((await unconfigured.json()).error, 'meta_app_secret_missing');
});

test('verifyMetaSignature requires the sha256= prefix and lowercase hex', async () => {
  const payload = '{"object":"page"}';
  const signature = await hmacSha256Hex(APP_SECRET, payload);
  assert.equal((await verifyMetaSignature(payload, signature, APP_SECRET)).error, 'signature_header_missing');
  assert.equal((await verifyMetaSignature(payload, `sha256=${signature}`, APP_SECRET)).ok, true);
  assert.equal((await verifyMetaSignature(payload, `sha256=${signature.toUpperCase()}`, APP_SECRET)).ok, true);
  assert.equal((await verifyMetaSignature(payload, `sha1=${signature}`, APP_SECRET)).ok, false);
});

test('unsupported methods on /webhooks/meta answer 405 with an Allow header', async () => {
  const response = await handleRequest(new Request(`${BASE}/webhooks/meta`, { method: 'PUT', body: '{}' }), makeEnv());
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, POST');
});

test('/health advertises the Meta webhook endpoints', async () => {
  const response = await handleRequest(new Request(`${BASE}/health`), makeEnv());
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.ok(body.endpoints.includes('GET /webhooks/meta'));
  assert.ok(body.endpoints.includes('POST /webhooks/meta'));
});
