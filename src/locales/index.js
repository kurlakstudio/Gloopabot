'use strict';

const fs = require('fs');
const path = require('path');

const SUPPORTED_LANGUAGES = ['ru', 'en'];
const DEFAULT_LANGUAGE = 'ru';

// Базовые коды языков, для которых показываем русскую локаль (как в Farm-tg).
const RU_FALLBACK_BASE_LANGS = new Set([
  'ru', 'uk', 'be', 'kk', 'uz', 'ky', 'az', 'hy', 'ka', 'lv', 'et', 'lt'
]);

const locales = {};
for (const lang of SUPPORTED_LANGUAGES) {
  locales[lang] = JSON.parse(fs.readFileSync(path.join(__dirname, `${lang}.json`), 'utf-8'));
}

/** IETF-код Telegram → 'ru' | 'en'. */
function normalizeLanguage(code) {
  const base = String(code || DEFAULT_LANGUAGE).toLowerCase().split('-')[0];
  if (!base) return DEFAULT_LANGUAGE;
  return RU_FALLBACK_BASE_LANGS.has(base) ? 'ru' : 'en';
}

function lookup(dict, key) {
  return key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), dict);
}

/**
 * Перевод по ключу `a.b.c` с подстановкой `{{param}}`.
 * Нет ключа в языке → русский; нет и там → сам ключ (так пропуск ВИДНО).
 * Неизвестный параметр остаётся как есть по той же причине.
 */
function translate(lang, key, params) {
  const value = lookup(locales[lang], key) ?? lookup(locales[DEFAULT_LANGUAGE], key) ?? key;
  if (typeof value !== 'string' || !params) return value;
  return value.replace(/\{\{(\w+)\}\}/g, (whole, name) =>
    params[name] === undefined ? whole : String(params[name]));
}

function localeMiddleware(ctx, next) {
  const lang = normalizeLanguage(ctx.from?.language_code);
  ctx.lang = lang;
  ctx.t = (key, params) => translate(lang, key, params);
  return next();
}

module.exports = { SUPPORTED_LANGUAGES, DEFAULT_LANGUAGE, normalizeLanguage, translate, localeMiddleware };
