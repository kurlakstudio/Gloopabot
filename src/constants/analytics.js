'use strict';

// События Amplitude (GDD §12.2). Имена — ключи раздела; свойства — там же.

const EVENTS = Object.freeze({
  dailyActive: 'daily_active',
  webLogin: 'web_login',
  webAction: 'web_action',
  starsSpent: 'stars_spent',
  tutorialStep: 'tutorial_step'
});

/** Клиент игры — свойство события `platform`. */
const PLATFORMS = Object.freeze({ bot: 'bot', web: 'web' });

/** Сутки для daily_active — по Москве (UTC+3, без перехода на летнее время). */
const DAY_OFFSET_MIN = 3 * 60;

module.exports = { EVENTS, PLATFORMS, DAY_OFFSET_MIN };
