'use strict';

// Вдохновение (GDD §7.1, §3.2; техдизайн слоя 5). Чистые правила: активно ли, продление,
// напоминание, выбор предмета для автопродления, порог нового слайма. Без БД и Telegram.

const { INSPIRATION_ITEMS, INSPIRATION, NEXT_SLIME } = require('../constants/inspiration');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

function testMode() {
  return process.env.INSPIRATION_MODE === 'test';
}

/** Активно ли вдохновение слайма (на тесте — всегда, GDD §7.1.2). */
function isActive(slime, now) {
  if (testMode()) return true;
  return Boolean(slime.inspired_until) && new Date(slime.inspired_until).getTime() > new Date(now).getTime();
}

/** Новый конец срока: поверх активного — к концу, иначе — от now. */
function extendUntil(currentUntil, now, days) {
  const base = Math.max(currentUntil ? new Date(currentUntil).getTime() : 0, new Date(now).getTime());
  return new Date(base + days * DAY);
}

/** Когда напомнить о конце (null — уже поздно). Короткое вдохновение — за 2 ч, иначе за 24 ч. */
function warnAt(until, now) {
  const end = new Date(until).getTime();
  const left = end - new Date(now).getTime();
  const hours = left < INSPIRATION.shortUnderDays * DAY ? INSPIRATION.shortWarnHours : INSPIRATION.warnHours;
  const at = end - hours * HOUR;
  return at > new Date(now).getTime() ? new Date(at) : null;
}

/** Предмет для автопродления: самый долгий из имеющихся. stock: [{type_key, quantity}]. */
function pickAutoRenewItem(stock) {
  const have = (stock || []).filter((s) => INSPIRATION_ITEMS[s.type_key] && Number(s.quantity) > 0);
  have.sort((a, b) => INSPIRATION_ITEMS[b.type_key].days - INSPIRATION_ITEMS[a.type_key].days);
  return have[0]?.type_key || null;
}

/**
 * Порог нового слайма (GDD §3.2): последний слайм освоил NEXT_SLIME.masteredSkills навыков и у
 * всех слаймов активно вдохновение из предмета (пробное не считается; на тесте — тестовое считается).
 * @param {{name, inspired_until, inspiration_source}[]} slimes слаймы рода по порядку рождения
 * @param {number} lastMastered сколько навыков освоил последний слайм
 * @returns {{ ok: boolean, mastered: number, need: number, notInspired: string[] }}
 */
function nextSlimeStatus({ slimes, lastMastered, now }) {
  const need = NEXT_SLIME.masteredSkills;
  const notInspired = testMode()
    ? []
    : slimes.filter((s) => !isActive(s, now) || s.inspiration_source !== 'item').map((s) => s.name);
  const full = slimes.length >= NEXT_SLIME.maxSlimes; // предел рода (GDD §3.1)
  return { ok: !full && lastMastered >= need && notInspired.length === 0, mastered: lastMastered, need, notInspired, full, max: NEXT_SLIME.maxSlimes, count: slimes.length };
}

module.exports = { isActive, extendUntil, warnAt, pickAutoRenewItem, nextSlimeStatus, testMode, DAY, HOUR };
