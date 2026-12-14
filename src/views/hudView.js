'use strict';

// Верхняя полоса сайта (docs/tech/web-client-v2.md §4): род, монеты, запас вдохновения, слаймы n из
// предела, сезон и погода. Монеты — все монеты рода: сумки слаймов, склады рода и запас рода
// (GDD: каждая валюта видна игроку).

const players = require('../repositories/players');
const worldSim = require('../sim/world');
const inspirationSim = require('../sim/inspiration');
const { INSPIRATION, INSPIRATION_ITEMS, NEXT_SLIME } = require('../constants/inspiration');

/** Монеты рода по видам: { coin_copper: n }. */
async function coinsOf(db, houseId) {
  const { rows } = await db.query(
    `SELECT i.type_key, sum(i.quantity)::int AS n FROM items i
      WHERE i.type_key LIKE 'coin\\_%'
        AND ((i.container_type = $2 AND i.container_id = $1)
          OR (i.container_type = 'storage' AND i.container_id IN (
                SELECT id FROM buildings WHERE house_id = $1 AND status IN ('active', 'neglected')))
          OR (i.container_type = 'slime' AND i.container_id IN (SELECT id FROM slimes WHERE house_id = $1)))
      GROUP BY i.type_key ORDER BY i.type_key`,
    [houseId, INSPIRATION.stockContainer]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, r.n]));
}

/** Запас вдохновения рода: штук и дней всего. */
async function inspirationStockOf(db, houseId) {
  const { rows } = await db.query(
    'SELECT type_key, quantity FROM items WHERE container_type = $1 AND container_id = $2 AND type_key = ANY($3::text[])',
    [INSPIRATION.stockContainer, houseId, Object.keys(INSPIRATION_ITEMS)]
  );
  return {
    items: rows.reduce((s, r) => s + Number(r.quantity), 0),
    days: rows.reduce((s, r) => s + Number(r.quantity) * INSPIRATION_ITEMS[r.type_key].days, 0)
  };
}

async function hudView(db, { house }, { now = new Date() } = {}) {
  const slimes = await players.listSlimesOfHouse(db, house.id);
  const s = worldSim.seasonAt(now);
  return {
    now: now.toISOString(),
    house: { id: house.id, name: house.name || null },
    coins: await coinsOf(db, house.id),
    inspiration: { ...(await inspirationStockOf(db, house.id)), testMode: inspirationSim.testMode() },
    slimes: { n: slimes.length, max: NEXT_SLIME.maxSlimes, trouble: slimes.filter((x) => x.state === 'dead' || x.activity?.type === 'fight').length },
    climate: { season: s.key, day: Math.floor((now - s.startsAt) / worldSim.DAY) + 1, weather: worldSim.weatherAt(now).key }
  };
}

module.exports = { hudView, coinsOf, inspirationStockOf };
