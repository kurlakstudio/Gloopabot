// Перевод по ключу «a.b.c» с подстановкой {{param}} — та же логика, что translate
// в src/locales/index.js: нет ключа в языке → русский; нет и там → сам ключ (пропуск видно);
// неизвестный параметр остаётся как есть.

export type Lang = 'ru' | 'en';
export type Dict = Record<string, unknown>;
export type Params = Record<string, string | number | undefined>;

export const DEFAULT_LANGUAGE: Lang = 'ru';
export const LANGUAGES: Lang[] = ['ru', 'en'];

function lookup(dict: Dict | undefined, key: string): unknown {
  if (!dict) return undefined;
  return key.split('.').reduce<unknown>((node, part) => (node == null ? undefined : (node as Dict)[part]), dict);
}

export function translate(dicts: Partial<Record<Lang, Dict>>, lang: Lang, key: string, params?: Params): string {
  const value = lookup(dicts[lang], key) ?? lookup(dicts[DEFAULT_LANGUAGE], key) ?? key;
  if (typeof value !== 'string' || !params) return typeof value === 'string' ? value : key;
  return value.replace(/\{\{(\w+)\}\}/g, (whole, name: string) =>
    params[name] === undefined ? whole : String(params[name]));
}

/** Строки бота размечены HTML Telegram (<b>, <i>); на сайте — без тегов. */
export function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, '');
}

export function isLang(x: unknown): x is Lang {
  return x === 'ru' || x === 'en';
}
