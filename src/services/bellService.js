'use strict';

// Колокол рода (GDD §3.5.11): место, кто пойдёт, созыв. Дальше слайма ведёт think (afkService).

const players = require('../repositories/players');
const events = require('../repositories/events');
const treasury = require('../repositories/treasury');
const decreeService = require('./decreeService');
const inspirationSim = require('../sim/inspiration');
const bellSim = require('../sim/bell');
const { isAuto } = require('../sim/autoplay');
const { BELL } = require('../constants/bell');

class BellError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // cooldown | no_point | nobody | no_money
    this.details = details;
  }
}

/** Места: [{ key: 'm<id усадьбы>'|'w<id метки>', kind, look, q, r, name, name_ru, name_en }]; look — только у усадьбы. */
async function points(db, houseId) {
  const { manors, waypoints } = await decreeService.rallyPoints(db, houseId);
  const point = (kind, prefix) => (p) => ({ key: `${prefix}${p.id}`, kind, ...(p.look ? { look: p.look } : {}), q: Number(p.q), r: Number(p.r), name: p.name || null, name_ru: p.name_ru, name_en: p.name_en });
  return [...manors.map(point('manor', 'm')), ...waypoints.map(point('waypoint', 'w'))];
}

/** Когда род сможет звонить снова (null — сейчас). */
async function nextAt(db, houseId, now = new Date()) {
  const { rows: [h] } = await db.query('SELECT bell_rung_at FROM houses WHERE id = $1', [houseId]);
  return bellSim.readyAt(h?.bell_rung_at, now);
}

/** Слаймы рода и причина, почему не пойдут: [{ slime, reason }]. */
async function candidates(db, houseId) {
  return (await players.listSlimesOfHouse(db, houseId)).map((slime) => ({ slime, reason: bellSim.refusal(slime) }));
}

/**
 * Позвонить (в транзакции). @returns {{ point, called: number[], walk: number[] }} walk — слаймы без
 * вдохновения: сами не решают, вызывающий отправляет их в путь.
 */
async function ring(db, houseId, pointKey, slimeIds, now) {
  const { scheduleThink } = require('./afkService');
  const { rows: [h] } = await db.query('SELECT bell_rung_at FROM houses WHERE id = $1 FOR UPDATE', [houseId]);
  const ready = bellSim.readyAt(h?.bell_rung_at, now);
  if (ready) throw new BellError('cooldown', { readyAt: ready.toISOString() });
  const point = (await points(db, houseId)).find((p) => p.key === pointKey);
  if (!point) throw new BellError('no_point');
  const wanted = new Set(slimeIds.map(Number));
  const until = new Date(now.getTime() + BELL.cooldownHours * 3600 * 1000);
  const called = [];
  const walk = [];
  for (const { slime: listed } of await candidates(db, houseId)) {
    if (!wanted.has(Number(listed.id))) continue;
    const slime = await players.getSlime(db, listed.id, { forUpdate: true });
    if (bellSim.refusal(slime)) continue;
    if (!inspirationSim.isActive(slime, now)) {
      if (!slime.activity || slime.activity.type === 'move') walk.push(Number(slime.id));
      continue;
    }
    if (!isAuto(slime)) {
      await players.setAutoplay(db, slime.id, now, { origin: { q: point.q, r: point.r }, next_wander_at: null });
      await events.addJournalEntry(db, { houseId, slimeId: slime.id, type: 'autoplay.on', params: { temperament: slime.temperament } });
    }
    await players.setBellCall(db, slime.id, { q: point.q, r: point.r, until });
    // Прогулку и дорогу по сценарию бросает; дорогу в постель и начатое дело доводит до конца.
    let free = !slime.activity;
    if (slime.activity?.type === 'move' && !slime.activity.bed) {
      await events.cancelEvent(db, slime.activity_event_id);
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
      free = true;
    }
    if (free) await scheduleThink(db, slime.id, now);
    called.push(Number(slime.id));
  }
  if (!called.length && !walk.length) throw new BellError('nobody');
  if (!(await treasury.take(db, houseId, BELL.cost.coin, BELL.cost.amount))) throw new BellError('no_money', { n: BELL.cost.amount });
  await db.query('UPDATE houses SET bell_rung_at = $2 WHERE id = $1', [houseId, now]);
  return { point, called, walk };
}

/** Удар впустую (идти оказалось некому): вернуть монеты, звонить можно сразу. */
async function refund(db, houseId) {
  await treasury.add(db, houseId, BELL.cost.coin, BELL.cost.amount);
  await db.query('UPDATE houses SET bell_rung_at = NULL WHERE id = $1', [houseId]);
}

module.exports = { BellError, points, nextAt, candidates, ring, refund };
