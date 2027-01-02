'use strict';

// «Владения рода» (GDD §8.7). Чистые правила: что требует внимания, сколько нормы выработано,
// порядок построек. Без БД и Telegram.

const { JOBS } = require('../constants/jobs');
const { BUILDINGS } = require('../constants/buildings');
const { ROADS } = require('../constants/roads');
const { minutesBetween } = require('./time');

const HOUR = 60 * 60 * 1000;

/**
 * Часы нормы за текущие рабочие сутки — только для показа (сутки не закрываются, прогулы не
 * считаются: это делает проверка воркера). Сутки прошли — 0.
 */
function quotaHours(job, now = new Date()) {
  if (!job?.slime_id || !job.day_started_at) return 0;
  if (new Date(now).getTime() >= new Date(job.day_started_at).getTime() + JOBS.dayHours * HOUR) return 0;
  return Math.floor(Number(job.day_minutes) / 60);
}

/**
 * Сколько минут идущего круга смены отработано к моменту at (GDD §3.14.2): круг, начатый до конца
 * рабочих суток, засчитывается им — своей частью. Не на смене этой работы — 0.
 */
function shiftMinutesBefore(activity, jobId, at) {
  if (activity?.type !== 'shift' || Number(activity.jobId) !== Number(jobId)) return 0;
  return Math.min(Number(activity.minutes), Math.max(0, Math.round(minutesBetween(activity.started_at, at))));
}

/** Стройка стоит: на площадке ничего не лежит (строителю не из чего сделать шаг). */
function stalled(b) {
  return b.status === 'site' && Number(b.site_units) <= 0;
}

/**
 * Что требует внимания: { neglected, stalled, applications, debt } — числа.
 * @param {Array} buildings постройки рода (status, site_units)
 * @param {Array} jobs должности рода (apps, debt, slime_id)
 */
function attention(buildings, jobs) {
  return {
    neglected: buildings.filter((b) => b.status === 'neglected').length,
    stalled: buildings.filter(stalled).length,
    applications: jobs.filter((j) => !j.slime_id).reduce((s, j) => s + (Number(j.apps) || 0), 0),
    debt: jobs.reduce((s, j) => s + (Number(j.debt) || 0), 0)
  };
}

/**
 * Общее содержание владений рода в неделю (GDD §3.9.5, §8.7): { вид: сколько }. Платят постройки
 * действующие и в запустении; стройки и заброшенные — нет. roads — сколько действующих дорог содержит
 * род: каждая — ROADS.upkeep (§3.9.10).
 */
function weeklyUpkeep(buildings, roads = 0) {
  const out = {};
  for (const b of buildings) {
    if (!['active', 'neglected'].includes(b.status)) continue;
    for (const [type, n] of Object.entries(BUILDINGS[b.kind]?.upkeep || {})) out[type] = (out[type] || 0) + n;
  }
  if (roads > 0) for (const [type, n] of Object.entries(ROADS.upkeep)) out[type] = (out[type] || 0) + n * roads;
  return out;
}

/** Постройки по территориям в порядке появления: [{ territoryId, ru, en, buildings }]. */
function byTerritory(buildings) {
  const out = [];
  const index = new Map();
  for (const b of buildings) {
    const key = Number(b.territory_id);
    if (!index.has(key)) {
      index.set(key, out.length);
      out.push({ territoryId: key, ru: b.territory_ru, en: b.territory_en, buildings: [] });
    }
    out[index.get(key)].buildings.push(b);
  }
  return out;
}

module.exports = { shiftMinutesBefore, quotaHours, stalled, attention, weeklyUpkeep, byTerritory };
