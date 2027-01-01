import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  LANGUAGE_OPTIONS,
  createTGuide,
  createTranslator,
  getLanguageDir,
  getLanguageOption,
  isRtlLanguage,
  normalizeCountryCode,
  normalizeLanguagePreference,
  readStoredLanguagePreference,
  resolveGuideLanguage,
  writeStoredLanguagePreference,
} from './languageUtils.js';

const LanguageContext = createContext(null);

function detectBrowserLanguage() {
  if (typeof navigator === 'undefined') return '';
  return String(navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : '') || '');
}

export function LanguageProvider({ children, initialCountry = '' }) {
  const [preference, setPreferenceState] = useState(() => readStoredLanguagePreference());
  const [country, setCountryState] = useState(() => normalizeCountryCode(initialCountry));
  const [browserLanguage, setBrowserLanguage] = useState(() => detectBrowserLanguage());

  useEffect(() => {
    setBrowserLanguage(detectBrowserLanguage());
  }, []);

  // Safely read the edge country hint once on mount from /api/auth/me (if not already provided).
  // Never calls any third-party IP lookup service.
  useEffect(() => {
    if (country) return undefined;
    let active = true;
    fetch('/api/auth/me', { credentials: 'same-origin', cache: 'no-store' })
      .then((res) => (res.ok && res.headers.get('content-type')?.includes('application/json') ? res.json() : null))
      .then((data) => {
        if (!active || !data) return;
        const hint = normalizeCountryCode(data.country || data.countryIso);
        if (hint) setCountryState(hint);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [country]);

  const setPreference = useCallback((next) => {
    const saved = writeStoredLanguagePreference(next);
    setPreferenceState(saved);
  }, []);

  const setCountry = useCallback((nextCountry) => {
    const normalized = normalizeCountryCode(nextCountry);
    setCountryState(normalized);
  }, []);

  const resolvedLanguage = useMemo(
    () => resolveGuideLanguage({ preference, country, browserLanguage }),
    [preference, country, browserLanguage],
  );

  const tGuide = useMemo(() => createTGuide(resolvedLanguage), [resolvedLanguage]);
  const t = useMemo(() => createTranslator(resolvedLanguage), [resolvedLanguage]);
  const guideDir = useMemo(() => getLanguageDir(resolvedLanguage), [resolvedLanguage]);
  const isRtl = useMemo(() => isRtlLanguage(resolvedLanguage), [resolvedLanguage]);
  const languageOption = useMemo(() => getLanguageOption(resolvedLanguage), [resolvedLanguage]);

  const value = useMemo(
    () => ({
      preference,
      language: resolvedLanguage,
      resolvedLanguage,
      languageOption,
      languageOptions: LANGUAGE_OPTIONS,
      guideDir,
      isRtl,
      country,
      browserLanguage,
      setPreference,
      setLanguage: setPreference,
      setCountry,
      t,
      tGuide,
      isBangla: resolvedLanguage === 'bn',
    }),
    [
      preference,
      resolvedLanguage,
      languageOption,
      guideDir,
      isRtl,
      country,
      browserLanguage,
      setPreference,
      setCountry,
      t,
      tGuide,
    ],
  );

  return <LanguageContext.Provider value={value}>{children}</LanguageContext.Provider>;
}

export function useLanguage() {
  const ctx = useContext(LanguageContext);
  if (ctx) return ctx;
  const fallbackLang = resolveGuideLanguage({
    preference: 'auto',
    country: '',
    browserLanguage: detectBrowserLanguage(),
  });
  return {
    preference: 'auto',
    language: fallbackLang,
    resolvedLanguage: fallbackLang,
    languageOption: getLanguageOption(fallbackLang),
    languageOptions: LANGUAGE_OPTIONS,
    guideDir: getLanguageDir(fallbackLang),
    isRtl: isRtlLanguage(fallbackLang),
    country: '',
    browserLanguage: detectBrowserLanguage(),
    setPreference: (next) => { writeStoredLanguagePreference(normalizeLanguagePreference(next)); },
    setLanguage: (next) => { writeStoredLanguagePreference(normalizeLanguagePreference(next)); },
    setCountry: () => {},
    t: createTranslator(fallbackLang),
    tGuide: createTGuide(fallbackLang),
    isBangla: fallbackLang === 'bn',
  };
}

export default LanguageContext;
