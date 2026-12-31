export const LANGUAGE_STORAGE_KEY = 'sa_language_preference';
export const SUPPORTED_LANGUAGES = ['auto', 'bn', 'en'];

export function normalizeLanguagePreference(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'bn' || normalized === 'en' || normalized === 'auto') {
    return normalized;
  }
  return 'auto';
}

export function normalizeCountryCode(value) {
  const code = String(value || '').trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX' || code === 'T1') return '';
  return code;
}

/**
 * Resolves the active guide language ('bn' | 'en').
 * Rules:
 * - Manual 'bn' or 'en' always overrides auto-detection.
 * - 'auto': country === 'BD' -> 'bn'; else browserLanguage starting with 'bn' -> 'bn'; else 'en'.
 */
export function resolveGuideLanguage({ preference = 'auto', country = '', browserLanguage = '' } = {}) {
  const pref = normalizeLanguagePreference(preference);
  if (pref === 'bn') return 'bn';
  if (pref === 'en') return 'en';

  if (normalizeCountryCode(country) === 'BD') {
    return 'bn';
  }
  if (String(browserLanguage || '').trim().toLowerCase().startsWith('bn')) {
    return 'bn';
  }
  return 'en';
}

export function createTGuide(resolvedLanguage) {
  const lang = resolvedLanguage === 'bn' ? 'bn' : 'en';
  return (bnText, enText) => (lang === 'bn' ? bnText : enText);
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
