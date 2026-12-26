'use strict';

// Мощёные дороги (GDD §3.9.10): дорога — ребро между двумя соседними клетками, в обе стороны.
// Чистые правила; действующие дороги — множество ключей ребра (Set).

const { ROADS } = require('../constants/roads');

/** Концы дороги в постоянном порядке — так ребро хранится в базе один раз. */
function edgeOf(a, b) {
  const first = a.q < b.q || (a.q === b.q && a.r < b.r);
  const [x, y] = first ? [a, b] : [b, a];
  return { aq: x.q, ar: x.r, bq: y.q, br: y.r };
}

function edgeKey(a, b) {
  const e = edgeOf(a, b);
  return `${e.aq},${e.ar}|${e.bq},${e.br}`;
}

/** Множитель времени шага a → b: по действующей дороге быстрее, иначе 1. */
function roadFactor(roads, a, b) {
  return roads?.size && roads.has(edgeKey(a, b)) ? ROADS.stepFactor : 1;
}

/** Ресурсы на занятие: стройка — полная цена, починка — доля (вверх), ломать — даром. */
function roadCost(op) {
  if (op === 'build') return { ...ROADS.cost };
  if (op === 'repair') return Object.fromEntries(Object.entries(ROADS.cost).map(([k, n]) => [k, Math.ceil(n * ROADS.repairShare)]));
  return {};
}

module.exports = { edgeOf, edgeKey, roadFactor, roadCost };
