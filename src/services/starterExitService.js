'use strict';

// Выход из стартовой зоны (GDD §15.5, §3.8.1, §8.4): ближайшая по шагам проходимая клетка
// территории за краем зоны — там можно заложить усадьбу.

const world = require('../repositories/world');
const { nearestWhere } = require('../sim/pathfind');

/**
 * @returns {Promise<{q, r, steps}|null>} null — слайм не в стартовой зоне (или выхода нет)
 */
async function starterExit(db, slime) {
  const zone = await world.loadZoneMap(db);
  if (zone(slime.q, slime.r) !== 'starter') return null;
  const terrainAt = await world.loadTerrainMap(db);
  return nearestWhere(slime, terrainAt, (q, r) => zone(q, r) === 'land');
}

module.exports = { starterExit };
