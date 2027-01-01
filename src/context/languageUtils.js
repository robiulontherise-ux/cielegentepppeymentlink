import { TRANSLATIONS_BY_KEY, ENGLISH_TO_KEY } from './translations.js';

export const LANGUAGE_STORAGE_KEY = 'sa_language_preference';

export const LANGUAGE_OPTIONS = Object.freeze([
  Object.freeze({ code: 'en', label: 'English', nativeName: 'English', dir: 'ltr' }),
  Object.freeze({ code: 'bn', label: 'Bangla', nativeName: 'বাংলা', dir: 'ltr' }),
  Object.freeze({ code: 'hi', label: 'Hindi', nativeName: 'हिन्दी', dir: 'ltr' }),
  Object.freeze({ code: 'ur', label: 'Urdu', nativeName: 'اردو', dir: 'rtl' }),
  Object.freeze({ code: 'es', label: 'Spanish', nativeName: 'Español', dir: 'ltr' }),
  Object.freeze({ code: 'pt', label: 'Portuguese', nativeName: 'Português', dir: 'ltr' }),
  Object.freeze({ code: 'fr', label: 'French', nativeName: 'Français', dir: 'ltr' }),
  Object.freeze({ code: 'ar', label: 'Arabic', nativeName: 'العربية', dir: 'rtl' }),
  Object.freeze({ code: 'zh', label: 'Mandarin', nativeName: '中文', dir: 'ltr' }),
  Object.freeze({ code: 'ja', label: 'Japanese', nativeName: '日本語', dir: 'ltr' }),
  Object.freeze({ code: 'fa', label: 'Persian', nativeName: 'فارسی', dir: 'rtl' }),
  Object.freeze({ code: 'tr', label: 'Turkish', nativeName: 'Türkçe', dir: 'ltr' }),
  Object.freeze({ code: 'de', label: 'German', nativeName: 'Deutsch', dir: 'ltr' }),
  Object.freeze({ code: 'it', label: 'Italian', nativeName: 'Italiano', dir: 'ltr' }),
  Object.freeze({ code: 'ru', label: 'Russian', nativeName: 'Русский', dir: 'ltr' }),
  Object.freeze({ code: 'ko', label: 'Korean', nativeName: '한국어', dir: 'ltr' }),
  Object.freeze({ code: 'id', label: 'Indonesian', nativeName: 'Bahasa Indonesia', dir: 'ltr' }),
  Object.freeze({ code: 'ms', label: 'Malay', nativeName: 'Bahasa Melayu', dir: 'ltr' }),
  Object.freeze({ code: 'th', label: 'Thai', nativeName: 'ไทย', dir: 'ltr' }),
]);

export const SUPPORTED_LANGUAGE_CODES = Object.freeze(LANGUAGE_OPTIONS.map((opt) => opt.code));
export const SUPPORTED_LANGUAGES = Object.freeze(['auto', ...SUPPORTED_LANGUAGE_CODES]);
const SUPPORTED_SET = new Set(SUPPORTED_LANGUAGES);
const SUPPORTED_CODE_SET = new Set(SUPPORTED_LANGUAGE_CODES);

export const RTL_LANGUAGES = new Set(['ur', 'ar', 'fa']);

export const COUNTRY_TO_LANGUAGE = Object.freeze({
  // South Asia
  BD: 'bn',
  IN: 'hi',
  PK: 'ur',
  // Middle East & North Africa (Arabic)
  SA: 'ar',
  AE: 'ar',
  EG: 'ar',
  QA: 'ar',
  KW: 'ar',
  OM: 'ar',
  BH: 'ar',
  JO: 'ar',
  MA: 'ar',
  DZ: 'ar',
  IQ: 'ar',
  LB: 'ar',
  SY: 'ar',
  YE: 'ar',
  TN: 'ar',
  LY: 'ar',
  SD: 'ar',
  PS: 'ar',
  // Persian / Turkish
  IR: 'fa',
  TR: 'tr',
  // Spanish-speaking
  ES: 'es',
  MX: 'es',
  AR: 'es',
  CO: 'es',
  CL: 'es',
  PE: 'es',
  VE: 'es',
  EC: 'es',
  GT: 'es',
  CU: 'es',
  BO: 'es',
  DO: 'es',
  HN: 'es',
  PY: 'es',
  SV: 'es',
  NI: 'es',
  CR: 'es',
  PA: 'es',
  UY: 'es',
  // Portuguese-speaking
  BR: 'pt',
  PT: 'pt',
  AO: 'pt',
  MZ: 'pt',
  // French-speaking
  FR: 'fr',
  BE: 'fr',
  SN: 'fr',
  CI: 'fr',
  CM: 'fr',
  MC: 'fr',
  LU: 'fr',
  HT: 'fr',
  // German-speaking
  DE: 'de',
  AT: 'de',
  CH: 'de',
  LI: 'de',
  // Italian-speaking
  IT: 'it',
  SM: 'it',
  VA: 'it',
  // Chinese-speaking
  CN: 'zh',
  TW: 'zh',
  SG: 'zh',
  HK: 'zh',
  MO: 'zh',
  // East Asia
  JP: 'ja',
  KR: 'ko',
  // Russian-speaking
  RU: 'ru',
  BY: 'ru',
  KZ: 'ru',
  KG: 'ru',
  // Southeast Asia
  ID: 'id',
  MY: 'ms',
  BN: 'ms',
  TH: 'th',
});

export function normalizeLanguagePreference(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (SUPPORTED_SET.has(normalized)) return normalized;
  return 'auto';
}

export function normalizeCountryCode(value) {
  const code = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') return '';
  return code;
}

export function isRtlLanguage(code) {
  return RTL_LANGUAGES.has(String(code || '').trim().toLowerCase());
}

export function getLanguageDir(code) {
  return isRtlLanguage(code) ? 'rtl' : 'ltr';
}

export function getLanguageOption(code) {
  const clean = String(code || '').trim().toLowerCase();
  return LANGUAGE_OPTIONS.find((opt) => opt.code === clean) || LANGUAGE_OPTIONS[0];
}

export function mapCountryToLanguage(country) {
  const code = normalizeCountryCode(country);
  if (!code) return '';
  return COUNTRY_TO_LANGUAGE[code] || '';
}

function mapBrowserLanguage(browserLanguage) {
  const raw = String(browserLanguage || '').trim().toLowerCase();
  if (!raw) return '';
  const primary = raw.split(/[-_]/)[0];
  if (SUPPORTED_CODE_SET.has(primary)) return primary;
  return '';
}

/**
 * Resolves the active explanation language from user preference, IP country, and browser locale.
 * Rules:
 * - Any explicit supported language overrides auto-detection.
 * - 'auto': country code map -> browser language primary tag -> 'en'.
 */
export function resolveGuideLanguage({ preference = 'auto', country = '', browserLanguage = '' } = {}) {
  const pref = normalizeLanguagePreference(preference);
  if (pref !== 'auto' && SUPPORTED_CODE_SET.has(pref)) return pref;

  const fromCountry = mapCountryToLanguage(country);
  if (fromCountry) return fromCountry;

  const fromBrowser = mapBrowserLanguage(browserLanguage);
  if (fromBrowser) return fromBrowser;

  return 'en';
}

function lookupTranslation(lang, key, fallbackEn = '') {
  const entry = TRANSLATIONS_BY_KEY[key];
  if (entry) {
    if (lang !== 'en' && typeof entry[lang] === 'string' && entry[lang].trim()) {
      return entry[lang];
    }
    if (typeof entry.en === 'string' && entry.en.trim()) {
      return entry.en;
    }
  }
  return fallbackEn;
}

export function createTranslator(resolvedLanguage) {
  const lang = SUPPORTED_CODE_SET.has(resolvedLanguage) ? resolvedLanguage : 'en';
  return (key, fallbackEn = '') => lookupTranslation(lang, key, fallbackEn);
}

/**
 * Backwards-compatible guide translator.
 * Supports existing tGuide(bnText, enText) calls seamlessly:
 * - 'bn' -> bnText
 * - 'en' -> enText
 * - any other supported language -> centralized dictionary lookup by enText, falling back cleanly to enText.
 */
export function createTGuide(resolvedLanguage) {
  const lang = SUPPORTED_CODE_SET.has(resolvedLanguage) ? resolvedLanguage : 'en';
  return (bnText, enText) => {
    if (lang === 'bn') return bnText;
    if (lang === 'en') return enText;
    const trimmedEn = typeof enText === 'string' ? enText.trim() : '';
    const mappedKey = trimmedEn ? ENGLISH_TO_KEY[trimmedEn] : '';
    if (mappedKey) {
      const translated = lookupTranslation(lang, mappedKey, enText);
      if (translated) return translated;
    }
    return enText;
  };
}

export function readStoredLanguagePreference(storage = typeof window !== 'undefined' ? window.localStorage : null) {
  try {
    if (!storage || typeof storage.getItem !== 'function') return 'auto';
    return normalizeLanguagePreference(storage.getItem(LANGUAGE_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function writeStoredLanguagePreference(
  value,
  storage = typeof window !== 'undefined' ? window.localStorage : null,
) {
  const normalized = normalizeLanguagePreference(value);
  try {
    if (storage && typeof storage.setItem === 'function') {
      storage.setItem(LANGUAGE_STORAGE_KEY, normalized);
    }
  } catch {
    // ignore storage errors (private browsing / disabled storage)
  }
  return normalized;
}
