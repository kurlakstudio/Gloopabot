'use strict';

// /admin_road — для проверки на стенде содержания дорог во «Владениях» (GDD §8.7, §3.9.10): роду
// выбранного слайма одна действующая дорога от его клетки к первой проходимой соседней, где дороги
// ещё нет. Чья земля, не проверяется (это не стройка). Повтор — «уже»: у рода уже есть действующая
// дорога от этой клетки. Трогает только одну дорогу рода вызвавшего.

const hex = require('../sim/hex');
const { isPassable } = require('../sim/terrain');
const { edgeKey } = require('../sim/roads');
const roads = require('../repositories/roads');

/**
 * @returns {{ ok: true, already: boolean, q: number, r: number, count: number }
 *   | { ok: false, reason: 'no_slime'|'no_cell' }}
 */
async function grantRoad(db, slimeId) {
  const { rows: [s] } = await db.query('SELECT id, house_id, q, r, state FROM slimes WHERE id = $1', [slimeId]);
  if (!s || s.state === 'dead') return { ok: false, reason: 'no_slime' };
  const here = await roads.listAround(db, s.q, s.r, 0);
  const touches = (x) => (x.aq === s.q && x.ar === s.r) || (x.bq === s.q && x.br === s.r);
  const mine = here.find((x) => touches(x) && x.status === 'active' && Number(x.house_id) === Number(s.house_id));
  if (mine) {
    const to = mine.aq === s.q && mine.ar === s.r ? { q: mine.bq, r: mine.br } : { q: mine.aq, r: mine.ar };
    return { ok: true, already: true, ...to, count: await roads.countOfHouse(db, s.house_id) };
  }
  const busy = new Set(here.filter(touches).map((x) => edgeKey({ q: x.aq, r: x.ar }, { q: x.bq, r: x.br })));
  const cells = new Map((await roads.cellsWithOwners(db, s)).map((c) => [hex.key(c.q, c.r), c]));
  const passable = (c) => Boolean(c?.terrain) && isPassable(c.terrain);
  if (!passable(cells.get(hex.key(s.q, s.r)))) return { ok: false, reason: 'no_cell' };
  for (const dir of hex.DIRECTION_KEYS) {
    const to = hex.neighbor(s.q, s.r, dir);
    const cell = cells.get(hex.key(to.q, to.r));
    if (!passable(cell) || busy.has(edgeKey(s, to))) continue;
    if (!(await roads.createRoad(db, s, to, s.house_id))) continue;
    return { ok: true, already: false, q: to.q, r: to.r, count: await roads.countOfHouse(db, s.house_id) };
  }
  return { ok: false, reason: 'no_cell' };
}

module.exports = { grantRoad };
