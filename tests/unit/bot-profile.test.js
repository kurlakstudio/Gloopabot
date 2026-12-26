'use strict';

const { syncBotProfile } = require('../../src/services/botProfile');
const { translate } = require('../../src/locales');

function fakeApi(current = {}) {
  const calls = [];
  const key = (opts) => opts.language_code || '';
  return {
    calls,
    getMyDescription: async (opts) => ({ description: current[`d${key(opts)}`] || '' }),
    getMyShortDescription: async (opts) => ({ short_description: current[`s${key(opts)}`] || '' }),
    setMyDescription: async (text, opts) => { calls.push(['d', key(opts), text]); },
    setMyShortDescription: async (text, opts) => { calls.push(['s', key(opts), text]); }
  };
}

describe('описание бота (GDD §9.0)', () => {
  test('тексты укладываются в лимиты Telegram на обоих языках', () => {
    for (const lang of ['ru', 'en']) {
      expect(translate(lang, 'bot.description').length).toBeLessThanOrEqual(512);
      expect(translate(lang, 'bot.short_description').length).toBeLessThanOrEqual(120);
    }
  });

  test('в обоих текстах — ссылки на веб-версию и чат альфы', () => {
    for (const [lang, thread] of [['ru', 4034], ['en', 4037]]) {
      expect(translate(lang, 'bot.description')).toContain('https://test.afkslime.com');
      expect(translate(lang, 'bot.description')).toContain(`https://t.me/AFKSlime/${thread}`);
      expect(translate(lang, 'bot.short_description')).toContain('https://test.afkslime.com');
      expect(translate(lang, 'bot.short_description')).toContain('@AFKSlime');
    }
  });

  test('ставит русское по умолчанию и английское для en', async () => {
    const api = fakeApi();
    expect(await syncBotProfile(api)).toBe(4);
    expect(api.calls).toEqual([
      ['d', '', translate('ru', 'bot.description')], ['s', '', translate('ru', 'bot.short_description')],
      ['d', 'en', translate('en', 'bot.description')], ['s', 'en', translate('en', 'bot.short_description')]
    ]);
  });

  test('совпадает с текущим — не трогает', async () => {
    const api = fakeApi({
      d: translate('ru', 'bot.description'), s: translate('ru', 'bot.short_description'),
      den: translate('en', 'bot.description'), sen: 'старое'
    });
    expect(await syncBotProfile(api)).toBe(1);
    expect(api.calls).toEqual([['s', 'en', translate('en', 'bot.short_description')]]);
  });
});
