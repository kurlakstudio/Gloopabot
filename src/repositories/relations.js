'use strict';

// Отношения рода к другим родам (GDD §15.5 «Цвета слаймов»): страна, союзы, активные войны.

const { houseRelation, slimeRelation, pairKey } = require('../sim/relation');

/** Данные для houseRelation глазами рода houseId: сюзерены, союзы, враги в активных войнах. */
async function relationData(db, houseId) {
  const { rows: houses } = await db.query('SELECT id, liege_house_id FROM houses');
  const { rows: pairs } = await db.query('SELECT a_house_id, b_house_id FROM alliances');
  const { rows: foes } = await db.query(
    `SELECT DISTINCT b.house_id
       FROM war_participants a JOIN war_participants b ON b.war_id = a.war_id AND b.side <> a.side
       JOIN wars w ON w.id = a.war_id
      WHERE w.status = 'active' AND a.house_id = $1`,
    [houseId]
  );
  return {
    liege: new Map(houses.map((h) => [Number(h.id), h.liege_house_id ? Number(h.liege_house_id) : null])),
    allies: new Set(pairs.map((p) => pairKey(Number(p.a_house_id), Number(p.b_house_id)))),
    enemies: new Set(foes.map((f) => Number(f.house_id)))
  };
}

/** Проставить постройкам relation (GDD §15.5): чья она для рода houseId; заброшенная — ничья, null. */
async function withBuildingRelations(db, houseId, buildings) {
  const owned = (b) => b.house_id != null && b.status !== 'abandoned';
  const own = (b) => Number(b.house_id) === Number(houseId);
  const data = buildings.some((b) => owned(b) && !own(b)) ? await relationData(db, houseId) : null;
  return buildings.map((b) => ({ ...b, relation: !owned(b) ? null : own(b) ? 'own' : houseRelation(houseId, b.house_id, data) }));
}

/**
 * Проставить слаймам relation (own | ally | stranger | enemy) относительно рода houseId.
 * Метка «преступник» — из поля outlaw, если выборка его дала; иначе читается из outlaws.
 * @param {{ id, house_id, outlaw? }[]} slimes
 */
async function withRelations(db, houseId, slimes) {
  const foreign = slimes.filter((s) => Number(s.house_id) !== Number(houseId));
  if (!foreign.length) return slimes.map((s) => ({ ...s, relation: 'own' }));
  const unknown = foreign.filter((s) => s.outlaw === undefined).map((s) => s.id);
  const marked = new Set(unknown.length
    ? (await db.query('SELECT slime_id FROM outlaws WHERE until > now() AND slime_id = ANY($1::bigint[])', [unknown])).rows.map((o) => Number(o.slime_id))
    : []);
  const data = await relationData(db, houseId);
  return slimes.map((s) => ({
    ...s, relation: slimeRelation(houseRelation(houseId, s.house_id, data), s.outlaw ?? marked.has(Number(s.id)))
  }));
}

module.exports = { withRelations, withBuildingRelations, relationData };
