'use strict';

const hex = require('./hex');
const { isPassable, stepMinutes } = require('./terrain');
const { MIN_STEP_MINUTES } = require('../constants/terrain');
const { ROADS } = require('../constants/roads');
const { roadFactor } = require('./roads');

const DEFAULT_MAX_NODES = 20000;

/** Минимальная двоичная куча по полю f. */
class MinHeap {
  constructor() { this.items = []; }
  get size() { return this.items.length; }
  push(item) {
    const a = this.items;
    a.push(item);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].f <= a[i].f) break;
      [a[p], a[i]] = [a[i], a[p]];
      i = p;
    }
  }
  pop() {
    const a = this.items;
    const top = a[0];
    const last = a.pop();
    if (a.length) {
      a[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < a.length && a[l].f < a[m].f) m = l;
        if (r < a.length && a[r].f < a[m].f) m = r;
        if (m === i) break;
        [a[m], a[i]] = [a[i], a[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Кратчайший по времени путь A* (GDD §15.2). Стоимость шага — время шага НА клетку.
 *
 * @param {{q,r}} from
 * @param {{q,r}} to
 * @param {(q:number, r:number) => string|null} terrainAt ландшафт клетки или null вне карты
 * @param {{ maxNodes?: number, roads?: Set<string>|null }} [opts] roads — действующие дороги (GDD §3.9.10)
 * @returns {{path: {q,r}[], minutes: number} | null} path без стартовой клетки; null — пути нет
 */
function findPath(from, to, terrainAt, { maxNodes = DEFAULT_MAX_NODES, roads = null } = {}) {
  // Нижняя оценка остатка: быстрее обычного можно пройти не больше шагов, чем есть дорог.
  const saved = 1 - ROADS.stepFactor;
  const rest = (c) => { const d = hex.distance(c, to); return (d - saved * Math.min(d, roads?.size || 0)) * MIN_STEP_MINUTES; };
  const goalTerrain = terrainAt(to.q, to.r);
  if (!goalTerrain || !isPassable(goalTerrain)) return null;
  if (from.q === to.q && from.r === to.r) return { path: [], minutes: 0 };

  const startKey = hex.key(from.q, from.r);
  const goalKey = hex.key(to.q, to.r);
  const g = new Map([[startKey, 0]]);
  const cameFrom = new Map();
  const open = new MinHeap();
  open.push({ k: startKey, q: from.q, r: from.r, f: rest(from) });
  let expanded = 0;

  while (open.size) {
    const cur = open.pop();
    if (cur.k === goalKey) {
      const path = [];
      let k = goalKey;
      while (k !== startKey) {
        path.push(hex.parseKey(k));
        k = cameFrom.get(k);
      }
      path.reverse();
      return { path, minutes: g.get(goalKey) };
    }
    if (++expanded > maxNodes) return null;
    const curG = g.get(cur.k);
    if (cur.f > curG + rest(cur)) continue; // устаревшая запись

    for (const n of hex.neighbors(cur.q, cur.r)) {
      const terrain = terrainAt(n.q, n.r);
      if (!terrain || !isPassable(terrain)) continue;
      const nk = hex.key(n.q, n.r);
      const ng = curG + stepMinutes(terrain) * roadFactor(roads, cur, n);
      if (!g.has(nk) || ng < g.get(nk)) {
        g.set(nk, ng);
        cameFrom.set(nk, cur.k);
        open.push({ k: nk, q: n.q, r: n.r, f: ng + rest(n) });
      }
    }
  }
  return null;
}

/**
 * Ближайшая по числу шагов проходимая клетка, где isGoal(q, r) истинно (поиск в ширину по
 * проходимым клеткам). Нужен выход из стартовой зоны (GDD §15.5).
 * @returns {{q, r, steps}|null} null — такой клетки не достать
 */
function nearestWhere(from, terrainAt, isGoal, { maxNodes = DEFAULT_MAX_NODES } = {}) {
  const seen = new Set([hex.key(from.q, from.r)]);
  let frontier = [{ q: from.q, r: from.r }];
  for (let steps = 1; frontier.length && seen.size <= maxNodes; steps += 1) {
    const next = [];
    for (const cur of frontier) {
      for (const n of hex.neighbors(cur.q, cur.r)) {
        const k = hex.key(n.q, n.r);
        if (seen.has(k)) continue;
        seen.add(k);
        const terrain = terrainAt(n.q, n.r);
        if (!terrain || !isPassable(terrain)) continue;
        if (isGoal(n.q, n.r)) return { q: n.q, r: n.r, steps };
        next.push(n);
      }
    }
    frontier = next;
  }
  return null;
}

module.exports = { findPath, nearestWhere };
