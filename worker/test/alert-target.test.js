// Strict 3-tier alert delivery priority.
//
//   1 alert_telegram_chat_id (Profile -> Brand "Connect Telegram for Service Alert")
//   2 login telegram_chat_id
//   3 email
//   `ALERT_TELEGRAM_CHAT_ID` = optional platform-owner fallback only (last).

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALERT_TIERS,
  alertStatusText,
  maskChatId,
  normalizeAlertEmail,
  normalizeAlertUsername,
  normalizeChatId,
  resolveAlertTarget,
} from '../shared/alertTarget.js';

test('the tier list is exactly the documented order', () => {
  assert.deepEqual([...ALERT_TIERS], ['profile_telegram', 'login_telegram', 'email', 'platform_owner']);
});

test('tier 1 wins: the connected alert Telegram account beats everything', () => {
  const target = resolveAlertTarget({
    alert_telegram_chat_id: '5550001',
    alert_telegram_username: 'always_on',
    telegram_chat_id: '9990002',
    email: 'owner@example.com',
  }, { ALERT_TELEGRAM_CHAT_ID: '1110003' });
  assert.equal(target.tier, 'profile_telegram');
  assert.equal(target.channel, 'telegram');
  assert.equal(target.chat_id, '5550001');
  assert.equal(target.username, 'always_on');
});

test('tier 2: without an alert account the Telegram LOGIN chat id is used', () => {
  const target = resolveAlertTarget({
    alert_telegram_chat_id: '',
    telegram_chat_id: '9990002',
    email: 'owner@example.com',
  }, { ALERT_TELEGRAM_CHAT_ID: '1110003' });
  assert.equal(target.tier, 'login_telegram');
  assert.equal(target.chat_id, '9990002');
});

test('tier 3: without any Telegram id the account email is used', () => {
  const target = resolveAlertTarget({
    alert_telegram_chat_id: 'not-a-chat-id',
    telegram_chat_id: '',
    email: 'Owner@Example.com',
  }, { ALERT_TELEGRAM_CHAT_ID: '1110003' });
  assert.equal(target.tier, 'email');
  assert.equal(target.channel, 'email');
  assert.equal(target.email, 'owner@example.com');
});

test('ALERT_TELEGRAM_CHAT_ID is ONLY a platform-owner fallback (after email)', () => {
  const withEmail = resolveAlertTarget({ email: 'owner@example.com' }, { ALERT_TELEGRAM_CHAT_ID: '1110003' });
  assert.equal(withEmail.tier, 'email');

  const withoutEmail = resolveAlertTarget({}, { ALERT_TELEGRAM_CHAT_ID: '1110003' });
  assert.equal(withoutEmail.tier, 'platform_owner');
  assert.equal(withoutEmail.chat_id, '1110003');

  const nothing = resolveAlertTarget({}, {});
  assert.equal(nothing.tier, 'none');
  assert.equal(nothing.channel, 'dashboard');
});

test('chat ids, usernames and emails are validated', () => {
  assert.equal(normalizeChatId(' 123456789 '), '123456789');
  assert.equal(normalizeChatId('-1001234567890'), '-1001234567890');
  assert.equal(normalizeChatId('abc'), '');
  assert.equal(normalizeChatId('1e9'), '');
  assert.equal(normalizeAlertUsername('@My_Handle'), 'My_Handle');
  assert.equal(normalizeAlertUsername('ab'), '');
  assert.equal(normalizeAlertEmail(' OWNER@Example.com '), 'owner@example.com');
  assert.equal(normalizeAlertEmail('nope'), '');
});

test('the status label is `Connected: @username` / `Not connected`', () => {
  assert.equal(alertStatusText({}), 'Not connected');
  assert.equal(alertStatusText({ chatId: '5550001', username: 'always_on' }), 'Connected: @always_on');
  assert.equal(alertStatusText({ chatId: '5550001' }), 'Connected');
  assert.equal(maskChatId('5550001'), '••••0001');
});
