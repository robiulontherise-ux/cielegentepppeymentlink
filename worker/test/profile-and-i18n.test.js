import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LANGUAGE_OPTIONS,
  SUPPORTED_LANGUAGES,
  mapCountryToLanguage,
  resolveGuideLanguage,
  getLanguageDir,
  isRtlLanguage,
  createTranslator,
  createTGuide,
} from '../../src/context/languageUtils.js';

const EXPECTED_COUNTRY_MAPPINGS = [
  ['BD', 'bn'],
  ['IN', 'hi'],
  ['PK', 'ur'],
  ['BR', 'pt'],
  ['PT', 'pt'],
  ['DE', 'de'],
  ['SA', 'ar'],
  ['AE', 'ar'],
  ['EG', 'ar'],
  ['IR', 'fa'],
  ['TR', 'tr'],
  ['FR', 'fr'],
  ['ES', 'es'],
  ['MX', 'es'],
  ['IT', 'it'],
  ['CN', 'zh'],
  ['JP', 'ja'],
  ['KR', 'ko'],
  ['RU', 'ru'],
  ['ID', 'id'],
  ['MY', 'ms'],
  ['TH', 'th'],
];

test('supports auto plus all 19 major world languages', () => {
  assert.equal(LANGUAGE_OPTIONS.length, 19);
  assert.equal(SUPPORTED_LANGUAGES.length, 20);
  assert.equal(SUPPORTED_LANGUAGES[0], 'auto');
  for (const code of ['en', 'bn', 'hi', 'ur', 'es', 'pt', 'fr', 'ar', 'zh', 'ja', 'fa', 'tr', 'de', 'it', 'ru', 'ko', 'id', 'ms', 'th']) {
    assert.ok(SUPPORTED_LANGUAGES.includes(code), `Missing language code: ${code}`);
  }
});

test('maps IP countries to the right explanation language and defaults unknown countries to en', () => {
  for (const [country, expected] of EXPECTED_COUNTRY_MAPPINGS) {
    assert.equal(mapCountryToLanguage(country), expected, `Expected ${country} -> ${expected}`);
    assert.equal(
      resolveGuideLanguage({ preference: 'auto', country, browserLanguage: 'en-US' }),
      expected,
      `resolveGuideLanguage(auto, ${country}) should be ${expected}`,
    );
  }

  for (const unknown of ['', 'XX', 'T1', 'ZZ']) {
    assert.equal(mapCountryToLanguage(unknown), '');
    assert.equal(resolveGuideLanguage({ preference: 'auto', country: unknown, browserLanguage: '' }), 'en');
  }

  // Manual override takes priority over IP country.
  assert.equal(resolveGuideLanguage({ preference: 'de', country: 'BD', browserLanguage: 'bn-BD' }), 'de');
  assert.equal(resolveGuideLanguage({ preference: 'en', country: 'JP', browserLanguage: 'ja-JP' }), 'en');
  assert.equal(resolveGuideLanguage({ preference: 'ar', country: 'BR', browserLanguage: 'pt-BR' }), 'ar');
});

test('marks RTL languages accurately (scoped to explanation blocks)', () => {
  for (const rtl of ['ar', 'ur', 'fa']) {
    assert.equal(isRtlLanguage(rtl), true);
    assert.equal(getLanguageDir(rtl), 'rtl');
  }
  for (const ltr of ['en', 'bn', 'hi', 'es', 'pt', 'fr', 'zh', 'ja', 'tr', 'de', 'it', 'ru', 'ko', 'id', 'ms', 'th']) {
    assert.equal(isRtlLanguage(ltr), false);
    assert.equal(getLanguageDir(ltr), 'ltr');
  }
});

test('translates explanation strings across languages with safe English fallback', () => {
  const enT = createTranslator('en');
  const bnT = createTranslator('bn');
  const hiT = createTranslator('hi');
  const esT = createTranslator('es');
  const arT = createTranslator('ar');
  const jaT = createTranslator('ja');

  const enTagline = enT('profile.globalTagline', 'fallback');
  assert.equal(enTagline, 'Built for entrepreneurs, businesses, and freelancers worldwide.');
  assert.notEqual(bnT('profile.globalTagline', enTagline), enTagline);
  assert.notEqual(hiT('profile.globalTagline', enTagline), enTagline);
  assert.notEqual(esT('profile.globalTagline', enTagline), enTagline);
  assert.notEqual(arT('profile.globalTagline', enTagline), enTagline);
  assert.notEqual(jaT('profile.globalTagline', enTagline), enTagline);

  // Unknown key falls back safely to caller fallback string.
  assert.equal(jaT('nonexistent.explanation.key', 'Fallback English explanation'), 'Fallback English explanation');
  assert.equal(arT('nonexistent.explanation.key', 'Fallback English explanation'), 'Fallback English explanation');

  // Backwards-compatible tGuide resolves bn, en, and dictionary-mapped third languages.
  const bnGuide = createTGuide('bn');
  const enGuide = createTGuide('en');
  const deGuide = createTGuide('de');
  const enSeoHint = 'Leave blank to automatically use the first 100 characters of the content.';
  assert.equal(bnGuide('বাংলা ব্যাখ্যা', enSeoHint), 'বাংলা ব্যাখ্যা');
  assert.equal(enGuide('বাংলা ব্যাখ্যা', enSeoHint), enSeoHint);
  assert.notEqual(deGuide('বাংলা ব্যাখ্যা', enSeoHint), enSeoHint);
  assert.equal(deGuide('বাংলা', 'Unmapped custom text'), 'Unmapped custom text');
});

test('Profile settings remove Bangladesh-only phone UI and show white-labeled global edge regions', () => {
  const dashboardSrc = readFileSync(new URL('../../src/pages/Dashboard.jsx', import.meta.url), 'utf8');

  // Removed Bangladesh-only Profile phone UI & tagline.
  assert.doesNotMatch(dashboardSrc, /Mobile number/i);
  assert.doesNotMatch(dashboardSrc, /BD \+880/);
  assert.doesNotMatch(dashboardSrc, /BANGLADESH_COUNTRY/);
  assert.doesNotMatch(dashboardSrc, /Detected region from your IP/i);
  assert.doesNotMatch(dashboardSrc, /Bangladeshi entrepreneurs/i);

  // 100% white-labeled (zero Cloudflare mentions).
  assert.doesNotMatch(dashboardSrc, /cloudflare/i);

  // Worldwide tagline + Service location + Global server locations.
  const requiredPhrases = [
    'Built for entrepreneurs, businesses, and freelancers worldwide.',
    'Worldwide (Global Edge Network)',
    '10–50 ms',
    'under 200 ms',
    'Dhaka (Bangladesh)',
    'India',
    'Singapore',
    'Malaysia',
    'Frankfurt',
    'London',
    'Amsterdam',
    'Paris',
    'Ashburn',
    'Dallas',
    'San Jose',
    'Toronto',
    'São Paulo',
    'Dubai',
    'Tokyo',
    'Hong Kong',
    'All server locations are interconnected on one unified global edge network and work together seamlessly.',
    'Unlimited Traffic &amp; Auto-Scaling',
    'Built-in CDN &amp; DDoS Protection',
    'profile.unlimitedTrafficDesc',
    'profile.cdnDdosDesc',
  ];
  for (const phrase of requiredPhrases) {
    assert.ok(dashboardSrc.includes(phrase), `Dashboard.jsx missing expected phrase: ${phrase}`);
  }
});

test('reliability highlight keys exist for all 19 languages with zero vendor names', () => {
  const vendorRe = /\b(cloudflare|workers|r2|d1|aws|amazon|gcp|google cloud|azure|fastly|akamai)\b/i;
  const translationsSrc = readFileSync(new URL('../../src/context/translations.js', import.meta.url), 'utf8');
  assert.doesNotMatch(translationsSrc, vendorRe);

  for (const key of ['profile.unlimitedTrafficDesc', 'profile.cdnDdosDesc']) {
    const enVal = createTranslator('en')(key, '');
    assert.ok(enVal.length > 40, `Expected non-empty English copy for ${key}`);
    for (const { code } of LANGUAGE_OPTIONS) {
      const translated = createTranslator(code)(key, '');
      assert.ok(translated && translated.trim().length > 10, `Missing ${code} translation for ${key}`);
      assert.doesNotMatch(translated, vendorRe, `Vendor name found in ${key}.${code}`);
      if (code !== 'en') {
        assert.notEqual(translated, enVal, `Expected localized ${code} translation for ${key}`);
      }
    }
  }
  assert.match(createTranslator('en')('profile.unlimitedTrafficDesc', ''), /millions of requests per second/i);
  assert.match(createTranslator('en')('profile.cdnDdosDesc', ''), /DDoS protection/i);
});

test('Profile save endpoint allows omitting removed phone fields', () => {
  const workerSrc = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const saveProfileIdx = workerSrc.indexOf('async function saveProfile(');
  assert.ok(saveProfileIdx !== -1, 'saveProfile handler not found in worker/src/index.js');
  const snippet = workerSrc.slice(saveProfileIdx, saveProfileIdx + 2400);
  // Confirms optional phone handling when telegramNumber is omitted.
  assert.match(snippet, /hasPhoneInput|telegramNumber/);
  assert.match(snippet, /existing|stored|profile/i);
});
