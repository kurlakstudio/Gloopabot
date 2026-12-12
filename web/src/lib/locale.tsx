import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from './api';
import { DEFAULT_LANGUAGE, isLang, translate, stripTags, type Dict, type Lang, type Params } from './i18n';

// Язык: выбор игрока (localStorage) → язык из /api/me → русский. Словари — те же JSON, что у бота,
// через GET /api/locale/:lang; русский грузится всегда (запасной для пропусков).

const STORAGE_KEY = 'gloopa_lang';

interface LocaleValue {
  lang: Lang;
  setLang: (lang: Lang) => void;
  /** Перевод без HTML-тегов Telegram. */
  t: (key: string, params?: Params) => string;
  ready: boolean;
}

const LocaleContext = createContext<LocaleValue | null>(null);

function useDict(lang: Lang) {
  return useQuery({ queryKey: ['locale', lang], queryFn: () => api<Dict>(`/locale/${lang}`), staleTime: Infinity, gcTime: Infinity });
}

export function LocaleProvider({ serverLang, children }: { serverLang?: Lang; children: ReactNode }) {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  const [chosen, setChosen] = useState<Lang | null>(isLang(stored) ? stored : null);
  const lang: Lang = chosen ?? serverLang ?? DEFAULT_LANGUAGE;
  const ru = useDict('ru');
  const other = useDict(lang);
  const setLang = useCallback((l: Lang) => { localStorage.setItem(STORAGE_KEY, l); setChosen(l); }, []);
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);
  const value = useMemo<LocaleValue>(() => {
    const dicts: Partial<Record<Lang, Dict>> = { ru: ru.data, [lang]: other.data };
    return { lang, setLang, t: (key, params) => stripTags(translate(dicts, lang, key, params)), ready: Boolean(other.data) };
  }, [lang, ru.data, other.data, setLang]);
  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

export function useLocale(): LocaleValue {
  const v = useContext(LocaleContext);
  if (!v) throw new Error('useLocale вне LocaleProvider');
  return v;
}
