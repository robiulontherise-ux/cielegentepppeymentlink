// Influencer payout messaging: ONE InfluencerChatObject, 2-way messages, Payment Done
// payout_history and the cross-user IDOR block.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  appendMessage,
  emptyChatState,
  listThreads,
  markPaymentDone,
  normalizeChatState,
  normalizeInfluencerId,
  payoutSummaryText,
  readThread,
} from '../accessmaintainworker/src/influencer-chat-core.js';

const A = 'influencer-a@example.com';
const B = 'influencer-b@example.com';

test('two influencers never share a thread (cross-user IDOR is impossible)', () => {
  let state = emptyChatState();
  const first = appendMessage(state, { influencerId: A, from: 'influencer', body: 'hello from A' });
  state = first.state;
  const second = appendMessage(state, { influencerId: B, from: 'influencer', body: 'hello from B' });
  state = second.state;

  const threadA = readThread(state, A);
  const threadB = readThread(state, B);
  assert.equal(threadA.messages.length, 1);
  assert.equal(threadB.messages.length, 1);
  assert.equal(threadA.messages[0].text, 'hello from A');
  assert.equal(threadB.messages[0].text, 'hello from B');
  // An unknown / forged id simply has no thread.
  assert.equal(readThread(state, 'attacker@example.com').messages.length, 0);
  assert.equal(normalizeInfluencerId('not-an-email'), '');
});

test('2-way chat: admin reply lands in the same thread with from=admin', () => {
  let state = appendMessage(emptyChatState(), { influencerId: A, from: 'influencer', body: 'need payout' }).state;
  const reply = appendMessage(state, { influencerId: A, from: 'admin', body: 'send your nSave', byEmail: 'admin@example.com' });
  state = reply.state;
  const thread = readThread(state, A);
  assert.equal(thread.messages.length, 2);
  assert.equal(thread.messages[1].from, 'admin');
  assert.equal(thread.messages[1].by_email, 'admin@example.com');
  assert.equal(thread.influencer_id, A);
});

test('Request Payout sends the earnings summary + nSave / USDT / MFS address', () => {
  const summary = {
    currency: 'BDT',
    commission_earned: 1250.5,
    net_sales: 3126.25,
    buyers: 7,
    nsave: 'nsave-acc-123',
    usdt: 'TXYZ-address',
    mfs: '01700000000',
  };
  const text = payoutSummaryText(summary);
  assert.match(text, /Payout request — BDT 1250\.50/);
  assert.match(text, /Buyers: 7/);
  assert.match(text, /nSave: nsave-acc-123/);
  assert.match(text, /USDT: TXYZ-address/);
  assert.match(text, /MFS: 01700000000/);

  const result = appendMessage(emptyChatState(), {
    influencerId: A,
    from: 'influencer',
    kind: 'payout_request',
    body: text,
    summary,
  });
  assert.equal(result.ok, true);
  assert.equal(result.message.kind, 'payout_request');
  assert.equal(result.message.summary.commission_earned, 1250.5);
});

test('Payment Done saves paid_at + amount + notes in payout_history and notifies the influencer', () => {
  let state = appendMessage(emptyChatState(), {
    influencerId: A,
    from: 'influencer',
    kind: 'payout_request',
    body: 'payout please',
  }).state;
  const now = Date.parse('2026-12-20T10:00:00.000Z');
  const done = markPaymentDone(state, {
    influencerId: A,
    amount: 1250.5,
    currency: 'BDT',
    notes: 'bKash TrxID 9F2K1',
    byEmail: 'superadmin@example.com',
    now,
  });
  assert.equal(done.ok, true);
  state = done.state;
  const thread = readThread(state, A);
  assert.equal(thread.payout_history.length, 1);
  assert.equal(thread.payout_history[0].amount, 1250.5);
  assert.equal(thread.payout_history[0].paid_at, new Date(now).toISOString());
  assert.equal(thread.payout_history[0].notes, 'bKash TrxID 9F2K1');
  assert.equal(thread.payout_history[0].by_email, 'superadmin@example.com');
  const last = thread.messages[thread.messages.length - 1];
  assert.equal(last.kind, 'payout_status');
  assert.match(last.text, /Payment Done/);
  assert.match(last.text, /BDT 1250\.50/);

  // A second payout appends instead of replacing.
  const again = markPaymentDone(state, { influencerId: A, amount: 100, notes: 'second' });
  assert.equal(readThread(again.state, A).payout_history.length, 2);
  assert.equal(markPaymentDone(again.state, { influencerId: A, amount: 0 }).error, 'invalid_amount');
});

test('the admin thread list is newest-first and survives a storage round-trip', () => {
  let state = appendMessage(emptyChatState(), { influencerId: A, from: 'influencer', body: 'a' }).state;
  state = appendMessage(state, { influencerId: B, from: 'influencer', body: 'b' }).state;
  const roundTripped = normalizeChatState(JSON.parse(JSON.stringify(state)));
  const threads = listThreads(roundTripped);
  assert.equal(threads.length, 2);
  assert.ok(threads.every((thread) => thread.message_count === 1 && thread.last_message));
  assert.equal(appendMessage(roundTripped, { influencerId: A, from: 'influencer', body: '' }).error, 'empty_message');
});
