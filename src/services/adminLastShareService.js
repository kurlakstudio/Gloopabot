'use strict';

// /admin_last_share <ресурс> — для проверки на стенде «последнее не делят» (GDD §3.6.1, 2026-12-31):
// на клетке выбранного слайма другой слайм его рода (первый по порядку, кроме выбранного) встаёт
// и добывает ресурс, а запас ресурса на территории — ровно 1. Потом выбранному включают АФК со
// сценарием добычи этого ресурса: за последнее он браться не должен. Повтор — «уже».
// Трогает только двух слаймов рода вызвавшего и запас одной территории.

const reserves = require('../repositories/reserves');
const world = require('../repositories/world');
const gathering = require('../sim/gathering');
const worldSim = require('../sim/world');
const { GATHERABLES } = require('../constants/gathering');

/** Аргумент: ключ добываемого ресурса. @returns {string|null} */
function parseResource(arg) {
  const a = String(arg || '').trim().toLowerCase();
  return GATHERABLES[a] ? a : null;
}

const resourceKeys = () => Object.keys(GATHERABLES);

/**
 * Подготовить: второй слайм рода добывает resource на клетке выбранного, запас — 1. Добычу второму
 * запускает вызывающий (startGather) после транзакции, если startMate.
 * @returns {{ ok: true, already: boolean, startMate: boolean, mateId: number, mateName: string, q: number, r: number }
 *   | { ok: false, reason: 'no_slime'|'not_here'|'out_of_season'|'no_reserve'|'depleted'|'no_mate'|'mate_busy' }}
 */
async function prepare(db, slimeId, resource, now) {
  const { rows: [s] } = await db.query('SELECT id, house_id, q, r, state FROM slimes WHERE id = $1', [slimeId]);
  if (!s || s.state === 'dead') return { ok: false, reason: 'no_slime' };
  const cell = await world.getCellInfo(db, s.q, s.r);
  if (!cell || !gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled }).includes(resource)) return { ok: false, reason: 'not_here' };
  if (!worldSim.effectsAt(now).inSeason(resource)) return { ok: false, reason: 'out_of_season' };
  if (!cell.territory_id) return { ok: false, reason: 'no_reserve' };
  const { rows: [mate] } = await db.query(
    "SELECT id, name, q, r, activity FROM slimes WHERE house_id = $1 AND id <> $2 AND state <> 'dead' ORDER BY ordinal LIMIT 1 FOR UPDATE",
    [s.house_id, s.id]
  );
  if (!mate) return { ok: false, reason: 'no_mate' };
  const here = Number(mate.q) === Number(s.q) && Number(mate.r) === Number(s.r);
  const mateGathers = mate.activity?.type === 'gather' && mate.activity.resource === resource && here;
  if (mate.activity && !mateGathers) return { ok: false, reason: 'mate_busy' };
  const r = await reserves.lockReserve(db, cell.territory_id, resource);
  if (!r) return { ok: false, reason: 'no_reserve' };
  if (Number(r.amount) <= 0) return { ok: false, reason: 'depleted' }; // истощён, жив босс — не подменяем
  const base = { ok: true, mateId: Number(mate.id), mateName: mate.name, q: Number(s.q), r: Number(s.r) };
  if (mateGathers && Number(r.amount) === 1) return { ...base, already: true, startMate: false };
  await db.query('UPDATE territory_reserves SET amount = 1, depleted_at = NULL WHERE territory_id = $1 AND resource = $2', [cell.territory_id, resource]);
  if (!here) await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [mate.id, s.q, s.r]);
  return { ...base, already: false, startMate: !mateGathers };
}

module.exports = { parseResource, resourceKeys, prepare };
