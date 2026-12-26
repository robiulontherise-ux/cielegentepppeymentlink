import test from 'node:test';
import assert from 'node:assert/strict';
import {
  customerEmailKey,
  customerKeyForSession,
  customerLegacyEmailKey,
  customerTelegramKey,
  isTelegramChatId,
  motherEmailKey,
  motherKeyForPayload,
  motherLegacyEmailKey,
  motherTelegramKey,
  syntheticTelegramEmail,
} from '../src/account-keys.js';

const BRAND = '12-000012';

test('mother client keys never carry a brand code', () => {
  assert.equal(motherEmailKey(' Owner@Example.com '), 'email:owner@example.com');
  assert.equal(motherTelegramKey(' 123456789 '), 'tg:123456789');
  assert.equal(motherLegacyEmailKey('Owner@Example.com'), 'owner@example.com');
  assert.ok(!motherEmailKey('owner@example.com').includes(':12-000012'));
});

test('No-Code customer keys are brand scoped', () => {
  assert.equal(customerEmailKey(BRAND, 'User@Example.com'), `${BRAND}:email:user@example.com`);
  assert.equal(customerTelegramKey(BRAND, 987654321), `${BRAND}:tg:987654321`);
  assert.equal(customerLegacyEmailKey(BRAND, 'User@Example.com'), `${BRAND}:user@example.com`);
});

test('motherKeyForPayload prefers the Telegram chat id over the synthetic email', () => {
  assert.equal(motherKeyForPayload({ sub: 'owner@example.com' }), 'email:owner@example.com');
  assert.equal(
    motherKeyForPayload({ sub: 'telegram-555@users.invalid', telegram_chat_id: '555' }),
    'tg:555',
  );
  assert.equal(motherKeyForPayload({ sub: 'not-an-email' }), '');
  assert.equal(motherKeyForPayload({ sub: 'owner@example.com', telegram_chat_id: 'not-a-number' }), 'email:owner@example.com');
});

test('customerKeyForSession resolves email and Telegram identities', () => {
  assert.equal(
    customerKeyForSession({ brandCode: BRAND, email: 'User@Example.com' }),
    `${BRAND}:email:user@example.com`,
  );
  assert.equal(
    customerKeyForSession({ brandCode: BRAND, email: 'telegram-555@users.invalid', telegramChatId: '555' }),
    `${BRAND}:tg:555`,
  );
  assert.equal(customerKeyForSession({ brandCode: '', email: 'user@example.com' }), '');
});

test('Telegram identities use a synthetic, non-mergeable email', () => {
  const email = syntheticTelegramEmail('123456789');
  assert.equal(email, 'telegram-123456789@users.invalid');
  assert.match(email, /^[^\s@]+@[^\s@]+\.[^\s@]+$/);
  assert.ok(!email.includes('@gmail.com'));
  assert.equal(isTelegramChatId('123456789'), true);
  assert.equal(isTelegramChatId('12 34'), false);
  assert.equal(isTelegramChatId('-100123'), false);
});
