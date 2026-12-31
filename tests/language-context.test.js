import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  LANGUAGE_STORAGE_KEY,
  createTGuide,
  normalizeCountryCode,
  normalizeLanguagePreference,
  readStoredLanguagePreference,
  resolveGuideLanguage,
  writeStoredLanguagePreference,
} from '../src/context/languageUtils.js';

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    dump: () => Object.fromEntries(map.entries()),
  };
}

test('auto-detection maps BD -> bn, non-BD -> en, and browser bn-* fallback -> bn', () => {
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'BD', browserLanguage: 'en-US' }), 'bn');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'bd', browserLanguage: 'en-US' }), 'bn');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'US', browserLanguage: 'en-US' }), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'SG', browserLanguage: 'en-GB' }), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'US', browserLanguage: 'bn-BD' }), 'bn');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: '', browserLanguage: 'bn' }), 'bn');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'XX', browserLanguage: 'en-US' }), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: 'T1', browserLanguage: 'en-US' }), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'auto', country: '', browserLanguage: 'en-US' }), 'en');
});

test('manual bn/en overrides win over auto-detection and persist in storage', () => {
  const storage = makeStorage();
  assert.equal(readStoredLanguagePreference(storage), 'auto');

  writeStoredLanguagePreference('bn', storage);
  assert.equal(storage.dump()[LANGUAGE_STORAGE_KEY], 'bn');
  assert.equal(readStoredLanguagePreference(storage), 'bn');
  assert.equal(resolveGuideLanguage({ preference: 'bn', country: 'US', browserLanguage: 'en-US' }), 'bn');

  writeStoredLanguagePreference('en', storage);
  assert.equal(storage.dump()[LANGUAGE_STORAGE_KEY], 'en');
  assert.equal(readStoredLanguagePreference(storage), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'en', country: 'BD', browserLanguage: 'bn-BD' }), 'en');

  assert.equal(normalizeLanguagePreference('invalid'), 'auto');
  assert.equal(normalizeCountryCode('bd'), 'BD');
  assert.equal(normalizeCountryCode('XX'), '');
  assert.equal(normalizeCountryCode('T1'), '');
  assert.equal(normalizeCountryCode('USA'), '');
});

test('tGuide returns exact copy for bn and en', () => {
  const tBn = createTGuide('bn');
  const tEn = createTGuide('en');

  assert.equal(tBn('বাংলা গাইড টেক্সট', 'English guide text'), 'বাংলা গাইড টেক্সট');
  assert.equal(tEn('বাংলা গাইড টেক্সট', 'English guide text'), 'English guide text');
});

test('core English headings remain untouched and Profile UI enforces BD-only +880, notice, and language selector', () => {
  const root = process.cwd();
  const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

  const dashboard = read('src/pages/Dashboard.jsx');
  assert.ok(dashboard.includes('Built for Bangladeshi entrepreneurs and Bangladeshi freelancers.'));
  assert.ok(dashboard.includes('Worldwide (Global Edge)'));
  assert.ok(dashboard.includes("BANGLADESH_COUNTRY = { iso: 'BD', flag: '🇧🇩', name: 'Bangladesh', dialCode: '+880' }"));
  assert.ok(!dashboard.includes("iso: 'PK'"));
  assert.ok(!dashboard.includes("iso: 'IN'"));

  const langIdx = dashboard.indexOf('aria-label="Guide language"');
  const noticeIdx = dashboard.indexOf('Built for Bangladeshi entrepreneurs and Bangladeshi freelancers.');
  const serviceIdx = dashboard.indexOf('<strong>Service location</strong>');
  const serverIdx = dashboard.indexOf('<strong>Server locations</strong>');
  assert.ok(langIdx > 0 && noticeIdx > langIdx && serviceIdx > noticeIdx && serverIdx > serviceIdx);

  // Core English headings remain intact across wired components
  assert.ok(read('src/components/my-section/ServiceBillingTab.jsx').includes('Service &amp; Billing'));
  assert.ok(read('src/components/payment-hub/PaymentLinks.jsx').includes('Payment Links'));
  assert.ok(read('src/components/payment-hub/CourierService.jsx').includes('Courier Service & Fulfillment'));
  assert.ok(read('src/components/my-site/WebsiteBuilderHub.tsx').includes('Website Builder Hub'));
  assert.ok(read('src/components/my-site/IntegrateCustomDomain.tsx').includes('Integrate Custom Domain'));
  assert.ok(read('src/components/payment-hub/GatewaySettings.jsx').includes('Personal Bangla QR'));
  assert.ok(read('src/components/payment-hub/GatewaySettings.jsx').includes('Business Bangla QR'));
});
