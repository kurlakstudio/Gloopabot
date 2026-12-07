'use strict';

const { TERRAINS } = require('../constants/terrain');

function getTerrain(key) {
  const terrain = TERRAINS[key];
  if (!terrain) throw new Error(`Unknown terrain: ${key}`);
  return terrain;
}

function isPassable(key) {
  return getTerrain(key).passable;
}

/** Время шага НА клетку с этим ландшафтом, в минутах. Непроходимая — null. */
function stepMinutes(key) {
  return getTerrain(key).stepMinutes;
}

module.exports = { isPassable, stepMinutes };
