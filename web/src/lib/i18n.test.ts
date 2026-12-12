import { translate, stripTags } from './i18n';

const dicts = {
  ru: { slime: { idle: 'Стоит', gathering: 'Собирает: {{resource}} — ещё {{left}}' }, only: { ru: 'только по-русски' } },
  en: { slime: { idle: 'Idle', gathering: 'Gathering {{resource}} — {{left}} left' } }
};

describe('translate', () => {
  test('ключ и параметры', () => {
    expect(translate(dicts, 'en', 'slime.idle')).toBe('Idle');
    expect(translate(dicts, 'ru', 'slime.gathering', { resource: 'Ягоды', left: '4:59' })).toBe('Собирает: Ягоды — ещё 4:59');
  });
  test('нет в языке → русский; нет и там → сам ключ; неизвестный параметр остаётся', () => {
    expect(translate(dicts, 'en', 'only.ru')).toBe('только по-русски');
    expect(translate(dicts, 'en', 'nope.key')).toBe('nope.key');
    expect(translate(dicts, 'ru', 'slime.gathering', { resource: 'x' })).toBe('Собирает: x — ещё {{left}}');
  });
  test('без словарей — ключ', () => {
    expect(translate({}, 'ru', 'a.b')).toBe('a.b');
  });
  test('stripTags', () => {
    expect(stripTags('🟢 <b>Имя</b>')).toBe('🟢 Имя');
  });
});
