import test from 'node:test';
import assert from 'node:assert/strict';
import { generateHmacSecret, isHmacSecret } from '../src/mother-client/secret.js';
import { ensureMotherIdentity, regenerateMotherHmacSecret } from '../src/mother-client/identity.js';

const EMAIL = 'owner@example.com';
const TELEGRAM_EMAIL = 'telegram-5550001@users.invalid';

function makeRecord(initialUser = null) {
  const state = { user: initialUser ? { ...initialUser } : null };
  return {
    state,
    async getUser() { return state.user; },
    async saveHmacSecret(hmacSecret) {
      state.user = { ...(state.user || {}), hmacSecret, hmacSecretUpdatedAt: Date.now() };
    },
    async saveTelegramChatId(telegramChatId) {
      state.user = { ...(state.user || {}), telegramChatId: String(telegramChatId || '') };
    },
    async saveProfileId(profileId) {
      state.user = { ...(state.user || {}), profileId: String(profileId) };
    },
    async markIdentitySynced(telegramChatId = '') {
      state.user = {
        ...(state.user || {}),
        identitySyncedAt: Date.now(),
        identitySyncedTelegramChatId: String(telegramChatId || ''),
      };
    },
  };
}

function makeSyncProfile({ id = 'profile-1', hmacSecret = '', telegramChatId = '', fail = false } = {}) {
  const calls = [];
  const fn = async (payload) => {
    calls.push(payload);
    if (fail) throw new Error('neon unavailable');
    return { id, hmacSecret: hmacSecret || payload.hmacSecret, telegramChatId };
  };
  return { fn, calls };
}

test('hmac_secret uses whsec_ + 64 hex chars and is unique per call', async () => {
  const first = await generateHmacSecret();
  const second = await generateHmacSecret();
  assert.match(first, /^whsec_[0-9a-f]{64}$/);
  assert.match(second, /^whsec_[0-9a-f]{64}$/);
  assert.notEqual(first, second);
  assert.equal(isHmacSecret(first), true);
  assert.equal(isHmacSecret('whsec_short'), false);
  assert.equal(isHmacSecret('JWT_Secret'), false);
});

test('first login generates the secret, stores it in the DO and syncs Neon exactly once', async () => {
  const record = makeRecord();
  const sync = makeSyncProfile({ id: 'profile-42' });

  const first = await ensureMotherIdentity({ record, email: EMAIL, syncProfile: sync.fn });
  assert.equal(first.profileId, 'profile-42');
  assert.match(first.hmacSecret, /^whsec_[0-9a-f]{64}$/);
  assert.equal(first.neonSynced, true);
  assert.equal(sync.calls.length, 1);
  assert.deepEqual(sync.calls[0], { email: EMAIL, hmacSecret: first.hmacSecret, telegramChatId: '' });
  assert.equal(record.state.user.profileId, 'profile-42');
  assert.equal(record.state.user.hmacSecret, first.hmacSecret);
  assert.equal(record.state.user.telegramChatId, undefined);

  const second = await ensureMotherIdentity({ record, email: EMAIL, syncProfile: sync.fn });
  assert.equal(second.profileId, 'profile-42');
  assert.equal(second.hmacSecret, first.hmacSecret);
  assert.equal(second.neonSynced, false);
  assert.equal(sync.calls.length, 1, 'second login must not call Neon');
});

test('Telegram first login stores telegram_chat_id in the DO and in the Neon payload', async () => {
  const record = makeRecord();
  const sync = makeSyncProfile({ id: 'profile-tg', telegramChatId: '5550001' });

  const result = await ensureMotherIdentity({
    record,
    email: TELEGRAM_EMAIL,
    telegramChatId: '5550001',
    syncProfile: sync.fn,
  });

  assert.equal(result.profileId, 'profile-tg');
  assert.equal(record.state.user.telegramChatId, '5550001');
  assert.equal(record.state.user.identitySyncedTelegramChatId, '5550001');
  assert.equal(sync.calls[0].telegramChatId, '5550001');
  assert.match(sync.calls[0].hmacSecret, /^whsec_[0-9a-f]{64}$/);

  await ensureMotherIdentity({ record, email: TELEGRAM_EMAIL, telegramChatId: '5550001', syncProfile: sync.fn });
  assert.equal(sync.calls.length, 1, 'same Telegram identity must not resync');
});

test('a Neon failure never blocks a login that already has a profileId', async () => {
  const record = makeRecord({ profileId: 'profile-existing', email: EMAIL });
  const sync = makeSyncProfile({ fail: true });
  const errors = [];

  const result = await ensureMotherIdentity({
    record,
    email: EMAIL,
    syncProfile: sync.fn,
    onSyncError: (error) => errors.push(error.message),
  });

  assert.equal(result.profileId, 'profile-existing');
  assert.match(result.hmacSecret, /^whsec_[0-9a-f]{64}$/);
  assert.equal(result.neonSynced, false);
  assert.deepEqual(errors, ['neon unavailable']);
  assert.equal(record.state.user.hmacSecret, result.hmacSecret, 'secret still cached in the DO');
  assert.equal(record.state.user.identitySyncedAt, undefined, 'retry on the next login');
});

test('a Neon failure on the very first login surfaces as an error', async () => {
  const record = makeRecord();
  const sync = makeSyncProfile({ fail: true });

  await assert.rejects(
    () => ensureMotherIdentity({ record, email: EMAIL, syncProfile: sync.fn }),
    /neon unavailable/,
  );
  assert.match(record.state.user.hmacSecret, /^whsec_[0-9a-f]{64}$/, 'secret is kept for the retry');
});

test('regenerate writes Neon first and then the Durable Object', async () => {
  const record = makeRecord({ profileId: 'profile-1', hmacSecret: await generateHmacSecret(), email: EMAIL });
  const previous = record.state.user.hmacSecret;
  const calls = [];

  const rotated = await regenerateMotherHmacSecret({
    record,
    email: EMAIL,
    rotateProfileSecret: async (payload) => {
      calls.push(payload);
      return { id: 'profile-1', telegramChatId: '' };
    },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].email, EMAIL);
  assert.match(rotated.hmacSecret, /^whsec_[0-9a-f]{64}$/);
  assert.notEqual(rotated.hmacSecret, previous);
  assert.equal(record.state.user.hmacSecret, rotated.hmacSecret);
  assert.ok(record.state.user.identitySyncedAt);
});

test('regenerate leaves the Durable Object untouched when Neon rejects the write', async () => {
  const record = makeRecord({ profileId: 'profile-1', hmacSecret: await generateHmacSecret(), email: EMAIL });
  const previous = record.state.user.hmacSecret;

  await assert.rejects(
    () => regenerateMotherHmacSecret({
      record,
      email: EMAIL,
      rotateProfileSecret: async () => { throw new Error('neon unavailable'); },
    }),
    /neon unavailable/,
  );
  assert.equal(record.state.user.hmacSecret, previous);
});

