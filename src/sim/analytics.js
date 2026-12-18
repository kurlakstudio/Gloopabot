'use strict';

// Чистые правила аналитики (GDD §12.2): какие сутки у момента и первое ли это действие за сутки.

const { DAY_OFFSET_MIN } = require('../constants/analytics');

/** Номер суток по Москве (UTC+3): целое число дней с эпохи. */
function mskDay(at) {
  const t = at instanceof Date ? at.getTime() : new Date(at).getTime();
  return Math.floor((t + DAY_OFFSET_MIN * 60000) / 86400000);
}

/**
 * Первое действие игрока за сутки МСК: прошлой отметки нет или она — в другие сутки.
 * @param {Date|string|null} prev прошлая отметка last_active_at (до этого действия)
 * @param {Date|string} now
 */
function firstToday(prev, now) {
  if (!prev) return true;
  return mskDay(prev) !== mskDay(now);
}

module.exports = { mskDay, firstToday };
