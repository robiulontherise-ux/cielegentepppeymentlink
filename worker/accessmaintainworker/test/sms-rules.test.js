// Country-wise SMS rules (`platform:sms-rules`): Super Admin / `pricing.edit` only.
// The validation itself is shared with authworker (worker/shared/smsRules.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../src/index.js';
import { SMS_RULES_KV_KEY } from '../../shared/smsRules.js';
import { accessDb, authToken, baseEnv, request, roleRow } from './helpers.js';

const ADMIN = 'admin@example.com';

test('a super_admin reads the Bangladesh default rule from platform:sms-rules', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', ADMIN) }));
  const response = await handleRequest(request('/api/access/sms-rules', { token: authToken(ADMIN) }), env);
  assert.equal(response.status, 200);
  const json = await response.json();
  assert.equal(json.ok, true);
  assert.equal(json.kv_key, SMS_RULES_KV_KEY);
  assert.equal(json.source, 'fallback');
  const rule = json.sms_rules.countries.Bangladesh;
  assert.equal(rule.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
  assert.equal(rule.heartbeat_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat');
  assert.equal(rule.anon_key, '');
  assert.equal(JSON.stringify(json).includes('hmac_secret'), false);
});

test('a sub_admin without pricing.edit / pricing.visibility cannot read the rules', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['qr.manage'], 'active', 'sub@example.com') }));
  const response = await handleRequest(request('/api/access/sms-rules', { token: authToken('sub@example.com') }), env);
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'permission_denied');
});

test('a sub_admin holding only pricing.visibility can read but not write', async () => {
  const env = baseEnv(accessDb({ role: roleRow('sub_admin', ['pricing.visibility'], 'active', 'sub@example.com') }));
  const read = await handleRequest(request('/api/access/sms-rules', { token: authToken('sub@example.com') }), env);
  assert.equal(read.status, 200);
  const write = await handleRequest(
    request('/api/access/sms-rules', {
      method: 'PUT',
      token: authToken('sub@example.com'),
      body: { country: 'Bangladesh', sender_number: 'bKash' },
    }),
    env,
  );
  assert.equal(write.status, 403);
});

test('PUT rejects a broken regex with 400 and leaves KV untouched', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', ADMIN) }));
  const response = await handleRequest(
    request('/api/access/sms-rules', {
      method: 'PUT',
      token: authToken(ADMIN),
      body: { country: 'Bangladesh', text_filter: '(' },
    }),
    env,
  );
  assert.equal(response.status, 400);
  const json = await response.json();
  assert.equal(json.error, 'invalid_text_filter');
  assert.equal(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.has(SMS_RULES_KV_KEY), false);
});

test('PUT rejects a non-https webhook and an invalid payload template', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', ADMIN) }));
  const httpUrl = await handleRequest(
    request('/api/access/sms-rules', {
      method: 'PUT',
      token: authToken(ADMIN),
      body: { country: 'Bangladesh', webhook_edge_url: 'http://checkout.socialagent.site/api/sms-forwarder' },
    }),
    env,
  );
  assert.equal(httpUrl.status, 400);
  assert.equal((await httpUrl.json()).error, 'invalid_webhook_url');

  const template = await handleRequest(
    request('/api/access/sms-rules', {
      method: 'PUT',
      token: authToken(ADMIN),
      body: { country: 'Bangladesh', json_payload_template: '{"a":' },
    }),
    env,
  );
  assert.equal(template.status, 400);
  assert.equal((await template.json()).error, 'invalid_json_payload_template');
});

test('a valid PUT stores the rule in KV and strips anon_key / hmac_secret', async () => {
  const env = baseEnv(accessDb({ role: roleRow('super_admin', [], 'active', ADMIN) }));
  const response = await handleRequest(
    request('/api/access/sms-rules', {
      method: 'PUT',
      token: authToken(ADMIN),
      body: {
        country: 'Bangladesh',
        sender_number: 'BRAC Bank | bKash | NAGAD | Rocket',
        text_filter: '(?i)(?:TrxID|TxnID|TxID)\\s*[:\\s]\\s*([A-Z0-9]+)',
        headers: { 'Content-Type': 'application/json' },
        json_payload_template: '{"from":"%from%","text":"%text%","sentStamp":%sentStamp%}',
        webhook_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder',
        heartbeat_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat',
        project_url: 'socialagent.site',
        anon_key: 'sb_publishable_secret',
        hmac_secret: 'whsec_should_not_be_saved',
        ws_channel: 'all_devices',
        dashboard_url: 'https://socialagent.site/dashboard',
      },
    }),
    env,
  );
  assert.equal(response.status, 200);
  const json = await response.json();
  const rule = json.sms_rules.countries.Bangladesh;
  assert.equal(rule.sender_number, 'BRAC Bank | bKash | NAGAD | Rocket');
  assert.equal(rule.anon_key, '');
  assert.equal('hmac_secret' in rule, false);
  assert.equal(JSON.stringify(json).includes('sb_publishable_secret'), false);

  const stored = JSON.parse(env.SOCIAL_AGENT_WEBSITE_SERVICE_KV.store.get(SMS_RULES_KV_KEY));
  assert.equal(stored.countries.Bangladesh.sender_number, 'BRAC Bank | bKash | NAGAD | Rocket');
  assert.equal(stored.countries.Bangladesh.anon_key, '');

  const read = await handleRequest(request('/api/access/sms-rules', { token: authToken(ADMIN) }), env);
  assert.equal((await read.json()).source, 'kv');
});
