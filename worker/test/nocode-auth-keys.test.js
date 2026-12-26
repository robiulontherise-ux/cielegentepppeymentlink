import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveNoCodeAccountDo } from '../src/nocode-auth/routes.js';

const BRAND = '12-000012';
const EMAIL = 'user@example.com';

function makeBinding(users = {}) {
  const calls = [];
  return {
    calls,
    binding: {
      idFromName: (name) => name,
      get: (name) => {
        calls.push(name);
        return { name, getUser: async () => users[name] || null };
      },
    },
  };
}

test('a brand-new customer account uses <brand>:email:<email>', async () => {
  const { binding, calls } = makeBinding();
  const record = await resolveNoCodeAccountDo({ NOCODE_AUTH_OBJECT: binding }, BRAND, { email: 'User@Example.com' });
  assert.equal(record.name, `${BRAND}:email:user@example.com`);
  assert.deepEqual(calls, [`${BRAND}:email:user@example.com`, `${BRAND}:user@example.com`]);
});

test('an existing legacy <brand>:<email> account keeps its object', async () => {
  const { binding } = makeBinding({ [`${BRAND}:${EMAIL}`]: { email: EMAIL, passwordHash: 'legacy' } });
  const record = await resolveNoCodeAccountDo({ NOCODE_AUTH_OBJECT: binding }, BRAND, { email: EMAIL });
  assert.equal(record.name, `${BRAND}:${EMAIL}`);
});

test('an existing canonical account wins over the legacy object', async () => {
  const { binding } = makeBinding({
    [`${BRAND}:email:${EMAIL}`]: { email: EMAIL, passwordHash: 'canonical' },
    [`${BRAND}:${EMAIL}`]: { email: EMAIL, passwordHash: 'legacy' },
  });
  const record = await resolveNoCodeAccountDo({ NOCODE_AUTH_OBJECT: binding }, BRAND, { email: EMAIL });
  assert.equal(record.name, `${BRAND}:email:${EMAIL}`);
});

test('a Telegram customer identity uses <brand>:tg:<chat_id>', async () => {
  const { binding, calls } = makeBinding();
  const record = await resolveNoCodeAccountDo({ NOCODE_AUTH_OBJECT: binding }, BRAND, {
    email: 'telegram-5550001@users.invalid',
    telegramChatId: '5550001',
  });
  assert.equal(record.name, `${BRAND}:tg:5550001`);
  assert.deepEqual(calls, [`${BRAND}:tg:5550001`]);
});

test('the customer auth path never imports pg / Hyperdrive / Neon', () => {
  const source = readFileSync(new URL('../src/nocode-auth/routes.js', import.meta.url), 'utf8');
  assert.equal(/from\s+['"]pg['"]/.test(source), false, 'routes.js must not import pg');
  assert.equal(/hyperdrive/i.test(source), false, 'routes.js must not read the Hyperdrive binding');
  assert.equal(/worker to neon/i.test(source), false, 'routes.js must not touch Neon');

  const objectSource = readFileSync(new URL('../src/nocode-auth/object.js', import.meta.url), 'utf8');
  assert.equal(/from\s+['"]pg['"]/.test(objectSource), false);
  assert.equal(/hyperdrive/i.test(objectSource), false);
});
