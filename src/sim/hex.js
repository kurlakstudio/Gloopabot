'use strict';

// Гексы с «острой» вершиной вверх, осевые координаты (q, r). r растёт на юг.
// GDD §15.2: одна непрерывная сетка мира, (0, 0) — центр Междуречья.

const DIRECTIONS = Object.freeze({
  e:  { dq: 1,  dr: 0 },
  ne: { dq: 1,  dr: -1 },
  nw: { dq: 0,  dr: -1 },
  w:  { dq: -1, dr: 0 },
  sw: { dq: -1, dr: 1 },
  se: { dq: 0,  dr: 1 }
});

const DIRECTION_KEYS = Object.freeze(Object.keys(DIRECTIONS));

function key(q, r) {
  return `${q},${r}`;
}

function parseKey(k) {
  const [q, r] = k.split(',').map(Number);
  return { q, r };
}

function neighbor(q, r, dir) {
  const d = DIRECTIONS[dir];
  if (!d) throw new Error(`Unknown direction: ${dir}`);
  return { q: q + d.dq, r: r + d.dr };
}

function neighbors(q, r) {
  return DIRECTION_KEYS.map((dir) => neighbor(q, r, dir));
}

function distance(a, b) {
  const dq = a.q - b.q;
  const dr = a.r - b.r;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

/** Направление от a к соседней клетке b или null, если они не соседи. */
function directionTo(a, b) {
  return DIRECTION_KEYS.find((dir) => {
    const d = DIRECTIONS[dir];
    return a.q + d.dq === b.q && a.r + d.dr === b.r;
  }) || null;
}

/** Осевые координаты из смещённых (odd-r): удобно для прямоугольной раскладки карты. */
function fromOffset(col, row) {
  return { q: col - (row - (row & 1)) / 2, r: row };
}

function toOffset(q, r) {
  return { col: q + (r - (r & 1)) / 2, row: r };
}

module.exports = {
  DIRECTIONS, DIRECTION_KEYS, key, parseKey, neighbor, neighbors, distance, directionTo,
  fromOffset, toOffset
};
