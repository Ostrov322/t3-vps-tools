import { createContext, createElement, useCallback, useContext, useState } from 'react';
import type { ReactNode } from 'react';

import { en, type TranslationDict } from './en';
import { ru } from './ru';

export type Language = 'en' | 'ru';

const DICTIONARIES: Record<Language, TranslationDict> = { en, ru };
const STORAGE_KEY = 't3-vps-tools-lang';

function readInitialLanguage(): Language {
  try {
    const stored = typeof window !== 'undefined' ? window.localStorage.getItem(STORAGE_KEY) : null;
    if (stored === 'en' || stored === 'ru') return stored;
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'en';
}

type I18nContextValue = {
  lang: Language;
  setLang: (lang: Language) => void;
  dict: TranslationDict;
};

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => {},
  dict: en,
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Language>(readInitialLanguage);

  const setLang = useCallback((next: Language) => {
    setLangState(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage failures.
    }
  }, []);

  return createElement(
    I18nContext.Provider,
    { value: { lang, setLang, dict: DICTIONARIES[lang] } },
    children,
  );
}

export function useI18n() {
  return useContext(I18nContext);
}

export function formatTemplate(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    key in vars ? String(vars[key]) : '',
  );
}
