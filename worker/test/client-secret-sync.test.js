import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clientContactKey,
  clientSecretKey,
  mirrorClientIdentity,
  readMirroredSecret,
} from '../src/mother-client/kv-sync.js';

function makeKv() {
  const store = new Map();
  return {
    store,
    async get(key) { return store.has(key) ? store.get(key) : null; },
    async put(key, value) { store.set(key, value); },
  };
}

test('mirrorClientIdentity writes the per-client secret + contact to KV', async () => {
  const kv = makeKv();
  const ok = await mirrorClientIdentity(kv, {
    clientId: 'profile-1',
    email: 'Owner@Example.com',
    hmacSecret: 'whsec_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    telegramChatId: '123456789',
  });
  assert.equal(ok, true);
  const secret = JSON.parse(await kv.get(clientSecretKey('profile-1')));
  assert.equal(secret.client_id, 'profile-1');
  assert.match(secret.hmac_secret, /^whsec_[0-9a-f]{64}$/);
  const contact = JSON.parse(await kv.get(clientContactKey('profile-1')));
  assert.equal(contact.email, 'owner@example.com');
  assert.equal(contact.telegram_chat_id, '123456789');
  assert.equal(await readMirroredSecret(kv, 'profile-1'), secret.hmac_secret);
});

test('mirrorClientIdentity refuses a missing secret and readMirroredSecret is empty', async () => {
  const kv = makeKv();
  assert.equal(await mirrorClientIdentity(kv, { clientId: 'profile-2', email: 'x@y.com' }), false);
  assert.equal(await readMirroredSecret(kv, 'profile-2'), '');
  assert.equal(await readMirroredSecret(null, 'profile-2'), '');
});

test('readMirroredSecret ignores a malformed KV value', async () => {
  const kv = makeKv();
  await kv.put(clientSecretKey('profile-3'), 'not-json');
  assert.equal(await readMirroredSecret(kv, 'profile-3'), '');
});
