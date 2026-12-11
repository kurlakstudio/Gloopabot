'use strict';

const hex = require('./hex');
const { isPassable, stepMinutes } = require('./terrain');
const { MIN_STEP_MINUTES } = require('../constants/terrain');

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
 * @returns {{path: {q,r}[], minutes: number} | null} path без стартовой клетки; null — пути нет
 */
function findPath(from, to, terrainAt, { maxNodes = DEFAULT_MAX_NODES } = {}) {
  const goalTerrain = terrainAt(to.q, to.r);
  if (!goalTerrain || !isPassable(goalTerrain)) return null;
  if (from.q === to.q && from.r === to.r) return { path: [], minutes: 0 };

  const startKey = hex.key(from.q, from.r);
  const goalKey = hex.key(to.q, to.r);
  const g = new Map([[startKey, 0]]);
  const cameFrom = new Map();
  const open = new MinHeap();
  open.push({ k: startKey, q: from.q, r: from.r, f: hex.distance(from, to) * MIN_STEP_MINUTES });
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
    if (cur.f > curG + hex.distance(cur, to) * MIN_STEP_MINUTES) continue; // устаревшая запись

    for (const n of hex.neighbors(cur.q, cur.r)) {
      const terrain = terrainAt(n.q, n.r);
      if (!terrain || !isPassable(terrain)) continue;
      const nk = hex.key(n.q, n.r);
      const ng = curG + stepMinutes(terrain);
      if (!g.has(nk) || ng < g.get(nk)) {
        g.set(nk, ng);
        cameFrom.set(nk, cur.k);
        open.push({ k: nk, q: n.q, r: n.r, f: ng + hex.distance(n, to) * MIN_STEP_MINUTES });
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
