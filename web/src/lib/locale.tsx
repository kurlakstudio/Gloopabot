import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Config } from './api';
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

/** Версия локалей с сервера: в адресе словаря, чтобы кэш браузера не держал старые ключи. */
function useLocaleVersion() {
  return useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
}

function useDict(lang: Lang, version: string | undefined) {
  return useQuery({
    queryKey: ['locale', lang, version], enabled: Boolean(version), staleTime: Infinity, gcTime: Infinity,
    queryFn: () => api<Dict>(`/locale/${lang}?v=${encodeURIComponent(version!)}`)
  });
}

export function LocaleProvider({ serverLang, children }: { serverLang?: Lang; children: ReactNode }) {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
  const [chosen, setChosen] = useState<Lang | null>(isLang(stored) ? stored : null);
  const lang: Lang = chosen ?? serverLang ?? DEFAULT_LANGUAGE;
  const version = useLocaleVersion().data?.localeVersion;
  const ru = useDict('ru', version);
  const other = useDict(lang, version);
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
