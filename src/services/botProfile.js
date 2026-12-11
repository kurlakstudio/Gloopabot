'use strict';

// Описание бота в Telegram (GDD §9.0): «Что умеет этот бот?» до /start и короткое — в профиле.
// Ставится при запуске бота из локалей; совпадает с текущим — не трогаем (лимиты Bot API).

const { translate } = require('../locales');

/** Язык по умолчанию — русский (как в локалях); английский — для language_code 'en'. */
const PROFILE_LANGS = Object.freeze([{ lang: 'ru', code: undefined }, { lang: 'en', code: 'en' }]);

/**
 * @param {object} api grammY bot.api (getMyDescription, setMyDescription, getMyShortDescription, setMyShortDescription)
 * @returns {Promise<number>} сколько текстов обновлено
 */
async function syncBotProfile(api) {
  let changed = 0;
  for (const { lang, code } of PROFILE_LANGS) {
    const opts = code ? { language_code: code } : {};
    const description = translate(lang, 'bot.description');
    const short = translate(lang, 'bot.short_description');
    if ((await api.getMyDescription(opts)).description !== description) {
      await api.setMyDescription(description, opts);
      changed += 1;
    }
    if ((await api.getMyShortDescription(opts)).short_description !== short) {
      await api.setMyShortDescription(short, opts);
      changed += 1;
    }
  }
  return changed;
}

module.exports = { syncBotProfile, PROFILE_LANGS };
