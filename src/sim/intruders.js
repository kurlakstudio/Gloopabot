'use strict';

// Чужие у твоих построек (GDD §6.3.3): чистые правила без БД — кого предупредить, когда
// заканчивается разбой.

const { INTRUDERS } = require('../constants/intruders');
const { minutesToMs } = require('./time');

/**
 * Чьи постройки на клетке цели стоит предупредить: по одной (первой — усадьба раньше шалаша)
 * на род-хозяина. Свой род, недостроенное, разрушенное и исключённые (там работает или
 * живёт сам идущий) — не в счёт.
 * @param {object[]} buildings постройки клетки (land.buildingsAt)
 * @param {number} moverHouseId род идущего слайма
 * @param {Set<number>} exclude id построек, куда слайм ходит по праву
 * @returns {object[]} постройки, по одной на род
 */
function alertTargets(buildings, moverHouseId, exclude = new Set()) {
  const byHouse = new Map();
  for (const b of buildings) {
    if (!INTRUDERS.alertKinds.includes(b.kind) || !['active', 'neglected'].includes(b.status)) continue;
    if (Number(b.house_id) === Number(moverHouseId) || exclude.has(Number(b.id))) continue;
    if (!byHouse.has(Number(b.house_id))) byHouse.set(Number(b.house_id), b);
  }
  return [...byHouse.values()];
}

/** Пора ли снова предупреждать (прошлое предупреждение в lastAt или не было). */
function alertDue(lastAt, now, cooldownMinutes = INTRUDERS.alertCooldownMinutes) {
  if (!lastAt) return true;
  return new Date(now).getTime() - new Date(lastAt).getTime() >= cooldownMinutes * 60 * 1000;
}

/** Через сколько реальных минут слайм дойдёт: не меньше 1. */
function etaMinutes(ms) {
  return Math.max(1, Math.ceil(ms / 60000));
}

/** Когда закончится таймерное занятие (разбой): started_at + minutes игрового времени. */
function activityEndsAt(activity) {
  return new Date(new Date(activity.started_at).getTime() + minutesToMs(Number(activity.minutes)));
}

module.exports = { alertTargets, alertDue, etaMinutes, activityEndsAt };
