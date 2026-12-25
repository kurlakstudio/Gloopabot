'use strict';

// Отношение рода к роду — цвет слайма на картах (GDD §15.5 «Цвета слаймов»). Чистые правила, без БД.
//   own      — свой род (синий, вид по характеру);
//   enemy    — воюет против нас или носит метку «преступник» (красный);
//   ally     — наша страна (общий правитель) или союз родов либо их правителей (зелёный);
//   stranger — все остальные (жёлтый).

const DOTS = Object.freeze({ own: '🔵', ally: '🟢', stranger: '🟡', enemy: '🔴' });

/** Правитель рода: верх пирамиды сюзеренов. liege — Map(род → сюзерен | null). */
function rulerOf(liege, houseId) {
  const seen = new Set();
  let id = Number(houseId);
  while (liege.get(id) && !seen.has(id)) { seen.add(id); id = liege.get(id); }
  return id;
}

/**
 * Отношение к другому роду без учёта метки «преступник».
 * @param {{ liege: Map<number, number|null>, allies: Set<string>, enemies: Set<number> }} ctx
 *   allies — пары «a:b» (a < b), enemies — роды другой стороны активных войн
 */
function houseRelation(selfHouseId, otherHouseId, { liege, allies, enemies }) {
  const [a, b] = [Number(selfHouseId), Number(otherHouseId)];
  if (a === b) return 'own';
  if (enemies.has(b)) return 'enemy';   // война важнее общей страны (мятеж) и союза
  const [ra, rb] = [rulerOf(liege, a), rulerOf(liege, b)];
  if (ra === rb) return 'ally';
  return allies.has(pairKey(a, b)) || allies.has(pairKey(ra, rb)) ? 'ally' : 'stranger';
}

const pairKey = (a, b) => `${Math.min(a, b)}:${Math.max(a, b)}`;

/** Отношение к слайму: «преступник» чужого рода — всегда враг, свой остаётся своим. */
function slimeRelation(relation, outlaw) {
  return relation !== 'own' && outlaw ? 'enemy' : relation;
}

/** Картинка слайма на карте: свой — по характеру, чужой — по отношению. */
function slimeAsset(relation, temperament) {
  if (relation !== 'own') return `slimes/${relation}`;
  return temperament ? `slimes/own_${temperament}` : 'slimes/house';
}

module.exports = { DOTS, houseRelation, slimeRelation, slimeAsset, pairKey, rulerOf };
