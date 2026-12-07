// Все строки локалей уходят в Telegram с parse_mode: HTML — в них не должно быть голых «<».
const { telegramHtmlError } = require('../utils/telegram-html');
const { translate } = require('../../src/locales');

function walk(obj, prefix, out) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object') walk(v, key, out);
    else out.push(key);
  }
  return out;
}

describe('локали — валидный для Telegram HTML', () => {
  for (const lang of ['ru', 'en']) {
    test(lang, () => {
      const keys = walk(require(`../../src/locales/${lang}.json`), '', []);
      const params = new Proxy({}, { get: () => 'X' });
      const bad = keys.map((k) => [k, telegramHtmlError(translate(lang, k, params))]).filter(([, e]) => e);
      expect(bad).toEqual([]);
    });
  }

  test('сама проверка ловит голый «<»', () => {
    expect(telegramHtmlError('пока в инвентаре < 20')).not.toBeNull();
    expect(telegramHtmlError('<b>ok</b> <i>да</i>')).toBeNull();
  });
});
