// `platform:sms-rules` validation: the Android forwarder must never receive a broken
// regex / headers JSON / payload template, and a Supabase anon key can never be stored.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_BANGLADESH_RULE,
  SMS_RULES_KV_KEY,
  isValidSmsPayloadTemplate,
  isValidSmsTextFilter,
  mergeSmsRules,
  normalizeSmsRules,
  publicSmsRules,
  readSmsRules,
  saveSmsRules,
  smsRuleForCountry,
} from '../shared/smsRules.js';

function makeKv(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

test('the default Bangladesh rule matches the live forwarder endpoints', () => {
  const rules = normalizeSmsRules(null);
  const rule = rules.countries.Bangladesh;
  assert.equal(rules.default_country, 'Bangladesh');
  assert.equal(rule.sender_number, 'BRAC Bank | Brack Bank | bKash | NAGAD | 16216 | upay | Rocket');
  assert.equal(rule.text_filter, '(?i)(?:TrxID|TxnID|TxID)\\s*[:\\s]\\s*([A-Z0-9]+)');
  assert.equal(rule.headers, '{"Content-Type":"application/json"}');
  assert.equal(
    rule.json_payload_template,
    '{"from":"%from%","text":"%text%","sentStamp":%sentStamp%,"receivedStamp":%receivedStamp%,"sim":"%sim%"}',
  );
  assert.equal(rule.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
  assert.equal(rule.heartbeat_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder/heartbeat');
  assert.equal(rule.project_url, 'socialagent.site');
  assert.equal(rule.anon_key, '');
  assert.equal(rule.ws_channel, 'all_devices');
  assert.equal(rule.dashboard_url, 'https://socialagent.site/dashboard');
  // The seed never carries a per-device runtime secret.
  assert.equal('hmac_secret' in rule, false);
});

test('the (?i) inline flag and the unquoted %sentStamp% placeholder are accepted', () => {
  assert.equal(isValidSmsTextFilter(DEFAULT_BANGLADESH_RULE.text_filter), true);
  assert.equal(isValidSmsPayloadTemplate(DEFAULT_BANGLADESH_RULE.json_payload_template), true);
});

test('an invalid regex, headers JSON or payload template is rejected', () => {
  const rules = normalizeSmsRules(null);
  assert.equal(mergeSmsRules(rules, { country: 'Bangladesh', text_filter: '(' }).error, 'invalid_text_filter');
  assert.equal(mergeSmsRules(rules, { country: 'Bangladesh', headers: '{not-json' }).error, 'invalid_headers');
  assert.equal(
    mergeSmsRules(rules, { country: 'Bangladesh', json_payload_template: '{"a":' }).error,
    'invalid_json_payload_template',
  );
  assert.equal(mergeSmsRules(rules, { country: 'Bangladesh', sender_number: '   ' }).error, 'invalid_sender_number');
});

test('the webhook must stay on https (the 405-ing plain path is not saved)', () => {
  const rules = normalizeSmsRules(null);
  assert.equal(
    mergeSmsRules(rules, { country: 'Bangladesh', webhook_edge_url: 'http://checkout.socialagent.site/api/sms-forwarder' }).error,
    'invalid_webhook_url',
  );
  const ok = mergeSmsRules(rules, {
    country: 'Bangladesh',
    webhook_edge_url: 'https://checkout.socialagent.site/api/sms-forwarder',
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.rules.countries.Bangladesh.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
});

test('an anon_key can never be stored and hmac_secret is never part of a rule', () => {
  const rules = normalizeSmsRules(null);
  const merged = mergeSmsRules(rules, {
    country: 'Bangladesh',
    anon_key: 'sb_publishable_supersecret',
    hmac_secret: 'whsec_should_not_be_saved',
  });
  assert.equal(merged.ok, true);
  assert.equal(merged.rules.countries.Bangladesh.anon_key, '');
  assert.equal('hmac_secret' in merged.rules.countries.Bangladesh, false);
  assert.equal(JSON.stringify(merged.rules).includes('sb_publishable_supersecret'), false);
});

test('a new country can be added and is selected by smsRuleForCountry()', () => {
  const rules = normalizeSmsRules(null);
  const merged = mergeSmsRules(rules, {
    countries: {
      Pakistan: {
        ...DEFAULT_BANGLADESH_RULE,
        country: 'Pakistan',
        sender_number: 'Easypaisa | JazzCash',
      },
    },
  });
  assert.equal(merged.ok, true);
  const pakistan = smsRuleForCountry(merged.rules, 'Pakistan');
  assert.equal(pakistan.sender_number, 'Easypaisa | JazzCash');
  assert.equal(smsRuleForCountry(merged.rules, 'Bangladesh').country, 'Bangladesh');
});

test('KV round-trip keeps the document and a corrupt value falls back safely', async () => {
  const kv = makeKv();
  const env = { SOCIAL_AGENT_WEBSITE_SERVICE_KV: kv };
  const saved = await saveSmsRules(env, normalizeSmsRules(null));
  assert.equal(saved.ok, true);
  assert.equal(kv.store.has(SMS_RULES_KV_KEY), true);

  const read = await readSmsRules(env);
  assert.equal(read.source, 'kv');
  assert.equal(read.rules.countries.Bangladesh.ws_channel, 'all_devices');
  assert.equal(publicSmsRules(read.rules).countries.Bangladesh.anon_key, '');

  kv.store.set(SMS_RULES_KV_KEY, '{broken');
  const fallback = await readSmsRules(env);
  assert.equal(fallback.source, 'fallback');
  assert.equal(fallback.rules.countries.Bangladesh.webhook_edge_url, 'https://checkout.socialagent.site/api/sms-forwarder');
});
