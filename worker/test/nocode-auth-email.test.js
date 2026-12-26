import test from 'node:test';
import assert from 'node:assert/strict';
import { buildNoCodeLoginEmail } from '../src/nocode-auth/email.js';

const HOST = 'myshop.socialagent.site';
const CODE = '123456';

test('login email card shows the hostname, a big selectable code box and a plain-text fallback', () => {
  const message = buildNoCodeLoginEmail({ code: CODE, hostname: HOST, brandCode: '12-000012' });

  assert.equal(message.subject, `Login code for ${HOST}`);
  assert.match(message.html, new RegExp(`Login code for ${HOST.replace(/\./g, '\\.')}`));
  assert.match(message.html, new RegExp(CODE));
  assert.match(message.html, /-webkit-user-select:all;user-select:all/);
  assert.match(message.html, /Copy/);
  assert.match(message.html, /12-000012/);
  assert.doesNotMatch(message.html, /<script/i, 'email HTML must not rely on JavaScript');

  assert.match(message.text, new RegExp(`Login code for ${HOST.replace(/\./g, '\\.')}`));
  assert.match(message.text, new RegExp(CODE));
  assert.match(message.text, /expires in 10 minutes/);
});

test('login email card escapes hostnames and codes instead of injecting markup', () => {
  const message = buildNoCodeLoginEmail({ code: CODE, hostname: '<b>evil</b>.test', brandCode: '<img src=x>' });

  assert.doesNotMatch(message.html, /<b>evil<\/b>/);
  assert.doesNotMatch(message.html, /<img src=x>/);
  assert.match(message.html, /&lt;b&gt;evil&lt;\/b&gt;/);
  assert.match(message.html, /&lt;img src=x&gt;/);
});

test('login email card honours a custom expiry window', () => {
  const message = buildNoCodeLoginEmail({ code: CODE, hostname: HOST, ttlMinutes: 5 });

  assert.match(message.text, /expires in 5 minutes/);
  assert.match(message.html, /expires in 5 minutes/);
  assert.ok(message.html.length < 8000, 'card stays small enough for every inbox');
});
