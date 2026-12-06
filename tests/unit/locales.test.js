const { normalizeLanguage, translate, SUPPORTED_LANGUAGES } = require('../../src/locales');

function keysOf(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) =>
    v && typeof v === 'object' ? keysOf(v, `${prefix}${k}.`) : [`${prefix}${k}`]);
}

describe('locales', () => {
  test('normalizeLanguage: СНГ → ru, остальное → en, пусто → ru', () => {
    expect(normalizeLanguage('ru')).toBe('ru');
    expect(normalizeLanguage('uk-UA')).toBe('ru');
    expect(normalizeLanguage('en-US')).toBe('en');
    expect(normalizeLanguage('de')).toBe('en');
    expect(normalizeLanguage(undefined)).toBe('ru');
  });

  test('translate подставляет параметры и оставляет неизвестные видимыми', () => {
    expect(translate('en', 'start.welcome', { name: 'Ann' })).toContain('Ann');
    expect(translate('en', 'start.welcome')).toContain('{{name}}');
  });

  test('неизвестный ключ возвращается как есть', () => {
    expect(translate('ru', 'no.such.key')).toBe('no.such.key');
  });

  test('ru.json и en.json содержат одинаковый набор ключей', () => {
    const [ru, en] = SUPPORTED_LANGUAGES.map((l) => keysOf(require(`../../src/locales/${l}.json`)).sort());
    expect(en).toEqual(ru);
  });
});
