'use strict';

// /admin_castle — для проверки выкупа земли на стенде (GDD §3.9.3a): роду выбранного слайма — граф с
// замком. Нет действующей усадьбы — как /admin_manor_hut ставится усадьба. В районе усадьбы роду
// добираются ничьи территории, пока их у рода не больше половины (титул графа), но хотя бы одна
// ничья для выкупа остаётся; усадьба — замок (ступень 2, прочность +500); в казне — не меньше 100
// медных; сегодняшний выкуп рода снимается, чтобы купить ещё раз. Повтор — то же, ничего лишнего.
// Только свой живой слайм; титулы пересчитываются как при любой смене владельца земли.

const land = require('../repositories/land');
const treasury = require('../repositories/treasury');
const realm = require('../repositories/realm');
const { BUILDINGS } = require('../constants/buildings');
const { BUYOUT } = require('../constants/seats');
const { seatLevel } = require('../sim/building');
const { placeManorHut, activeManor } = require('./adminManorHutService');

/** Сколько ничьих территорий добрать, чтобы своих стало больше половины и осталась ничья. null — не выйдет. */
function territoriesToGrant(total, own, free) {
  const need = Math.max(0, Math.floor(total / 2) + 1 - own);
  return need <= free - 1 ? need : null;
}

/**
 * @returns {{ ok: true, territory, district, granted: number, free: number, coins: number, upgraded: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit'|'district_full' }}
 */
async function placeCastle(db, slimeId, now = new Date()) {
  const { rows: [s] } = await db.query('SELECT id, house_id, state FROM slimes WHERE id = $1', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  const houseId = Number(s.house_id);
  // Уже есть улучшенная усадьба — она (одна на род), иначе первая действующая.
  const { rows: [seat] } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND kind = 'manor' AND status = 'active' AND upgrade_of IS NULL
        AND COALESCE((state->>'level')::int, 1) > 1 ORDER BY id LIMIT 1`, [houseId]
  );
  let manor = seat || await activeManor(db, houseId);
  if (!manor) {
    const r = await placeManorHut(db, slimeId, now);
    if (!r.ok) return r;
    manor = await land.getBuilding(db, r.manorId);
  }
  const home = await land.getTerritory(db, manor.territory_id);

  // Ничьи, которые можно выкупить (как в seatService.landsFor): без живого стража руин и чужой стройки усадьбы.
  const { rows: list } = await db.query(
    `SELECT t.id, t.owner_house_id,
            (t.owner_house_id IS NULL
              AND NOT EXISTS (SELECT 1 FROM raid_bosses b WHERE b.territory_id = t.id AND b.resource = 'ruins' AND b.defeated_at IS NULL)
              AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.territory_id = t.id AND b.kind = 'manor' AND b.status = 'site' AND b.house_id <> $2)) AS buyable
       FROM territories t WHERE t.district_id = $1 AND NOT t.is_starter_zone ORDER BY t.id FOR UPDATE`,
    [home.district_id, houseId]
  );
  const own = list.filter((t) => Number(t.owner_house_id) === houseId).length;
  const free = list.filter((t) => t.buyable);
  const grant = territoriesToGrant(list.length, own, free.length);
  if (grant == null) return { ok: false, reason: 'district_full' };
  for (const t of free.slice(0, grant)) await land.setOwner(db, t.id, houseId, now);
  await realm.recomputeTitles(db);

  const upgraded = seatLevel(manor) < 2;
  if (upgraded) {
    const { rows: sites } = await db.query("SELECT * FROM buildings WHERE upgrade_of = $1 AND status = 'site'", [manor.id]);
    for (const site of sites) await require('./landService').cancelSite(db, site, now);
    const durability = Number(manor.durability ?? BUILDINGS.manor.durability) + BUILDINGS.castle.durability - BUILDINGS.manor.durability;
    await db.query('UPDATE buildings SET state = state || $2, durability = $3 WHERE id = $1', [manor.id, JSON.stringify({ level: 2 }), durability]);
  }
  const have = await treasury.count(db, houseId, BUYOUT.coin);
  if (have < BUYOUT.price) await treasury.add(db, houseId, BUYOUT.coin, BUYOUT.price - have);
  await db.query('DELETE FROM land_purchases WHERE house_id = $1 AND day = $2::date', [houseId, require('./seatService').dayKey(now)]);

  const { rows: [district] } = await db.query('SELECT name_ru, name_en FROM districts WHERE id = $1', [home.district_id]);
  return {
    ok: true, territory: home, district, granted: grant, free: free.length - grant,
    coins: Math.max(have, BUYOUT.price), upgraded
  };
}

module.exports = { placeCastle, territoriesToGrant };
