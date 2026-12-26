// Геометрия карты мира v2 (docs/tech/web-client-v2.md §6): гекс с острой вершиной вверх, изометрия
// сжатием по вертикали — те же числа, что у серверного рендера бота (src/constants/map-render.js).
// Мировые координаты: центр гекса (q, r) — x = S·√3·(q + r/2), y = S·1.5·r·SQ. Экран — камера и зум.

export const S = 100;          // MAP_RENDER.hexSize: от центра до вершины, мировые px
export const SQ = 0.66;        // MAP_RENDER.squash: сжатие по вертикали
export const SIDE = 24;        // MAP_RENDER.sideDepth: боковая грань под плиткой
export const SQRT3 = Math.sqrt(3);
export const ZOOM_MIN = 0.3;
export const ZOOM_MAX = 1.6;

export interface Camera { x: number; y: number; zoom: number }
export interface Viewport { w: number; h: number }
export interface Axial { q: number; r: number }

export const key = (q: number, r: number) => `${q},${r}`;

/** Центр верха гекса в мировых координатах. */
export function toWorld(q: number, r: number): { x: number; y: number } {
  return { x: S * SQRT3 * (q + r / 2), y: S * 1.5 * r * SQ };
}

/** Округление дробных осевых координат до ближайшего гекса (кубические координаты). */
export function hexRound(q: number, r: number): Axial {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq + 0, r: rr + 0 };
}

/** Гекс под мировой точкой (верх плиток; боковые грани не учитываются). */
export function fromWorld(x: number, y: number): Axial {
  const yy = y / SQ;
  const q = (SQRT3 / 3 * x - yy / 3) / S;
  const r = (2 / 3 * yy) / S;
  return hexRound(q, r);
}

export function worldToScreen(cam: Camera, vp: Viewport, x: number, y: number): { x: number; y: number } {
  return { x: (x - cam.x) * cam.zoom + vp.w / 2, y: (y - cam.y) * cam.zoom + vp.h / 2 };
}

export function screenToWorld(cam: Camera, vp: Viewport, sx: number, sy: number): { x: number; y: number } {
  return { x: (sx - vp.w / 2) / cam.zoom + cam.x, y: (sy - vp.h / 2) / cam.zoom + cam.y };
}

/** Зум вокруг экранной точки: точка под курсором остаётся на месте. */
export function zoomAt(cam: Camera, vp: Viewport, sx: number, sy: number, factor: number): Camera {
  const zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, cam.zoom * factor));
  const before = screenToWorld(cam, vp, sx, sy);
  const next = { ...cam, zoom };
  const after = screenToWorld(next, vp, sx, sy);
  return { x: cam.x + before.x - after.x, y: cam.y + before.y - after.y, zoom };
}

export function hexDistance(a: Axial, b: Axial): number {
  return (Math.abs(a.q - b.q) + Math.abs(a.q + a.r - b.q - b.r) + Math.abs(a.r - b.r)) / 2;
}

/** Вершины верха гекса относительно центра (по часовой от верхней), уже сжатые. */
export function hexCorners(size = S): { x: number; y: number }[] {
  return [-90, -30, 30, 90, 150, 210].map((deg) => {
    const a = (deg * Math.PI) / 180;
    return { x: size * Math.cos(a), y: size * Math.sin(a) * SQ };
  });
}

/** Соседи и ребро к ним (пара вершин hexCorners) — для границ территорий. */
export const NEIGHBOURS: { dq: number; dr: number; edge: [number, number] }[] = [
  { dq: 1, dr: -1, edge: [0, 1] },  // ne
  { dq: 1, dr: 0, edge: [1, 2] },   // e
  { dq: 0, dr: 1, edge: [2, 3] },   // se
  { dq: -1, dr: 1, edge: [3, 4] },  // sw
  { dq: -1, dr: 0, edge: [4, 5] },  // w
  { dq: 0, dr: -1, edge: [5, 0] }   // nw
];

/** Холм и предгорье — купол на клетке. Зеркало MOUND сервера (src/constants/map-render.js). */
export const MOUND: Record<string, { variants: number; width: number; height: number; tint: number }> = {
  hill: { variants: 2, width: 1.32, height: 26, tint: 0.85 },
  foothill: { variants: 2, width: 1.3, height: 46, tint: 0.45 }
};

/** Подъём точки (dx, dy от центра клетки) на холме: в середине — height, к краю — 0; на равнине — 0. */
export function moundLift(terrain: string | undefined, dx: number, dy: number): number {
  const m = terrain ? MOUND[terrain] : undefined;
  if (!m) return 0;
  return m.height * Math.max(0, 1 - (dx / (S * 0.85)) ** 2 - (dy / (S * SQ * 0.85)) ** 2);
}

/** Вариант картинки холма клетки (1…variants) — тот же, что у сервера (mapScene.cellHash, соль 60). */
export function moundVariant(q: number, r: number, variants: number): number {
  let h = (Math.imul(q, 73856093) ^ Math.imul(r, 19349663) ^ Math.imul(61, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return (((h ^ (h >>> 16)) >>> 0) % variants) + 1;
}

const HALF_STEPS = 6;
/** Линия по земле между центрами соседних клеток: на холме идёт по его куполу. */
export function groundLine(a: Axial, b: Axial, terrainAt: (q: number, r: number) => string | undefined): { x: number; y: number }[] {
  const from = toWorld(a.q, a.r);
  const to = toWorld(b.q, b.r);
  return Array.from({ length: 2 * HALF_STEPS + 1 }, (_, i) => {
    const k = i / (2 * HALF_STEPS);
    const x = from.x + (to.x - from.x) * k;
    const y = from.y + (to.y - from.y) * k;
    const [cell, c] = k <= 0.5 ? [a, from] : [b, to];
    return { x, y: y - moundLift(terrainAt(cell.q, cell.r), x - c.x, y - c.y) };
  });
}

/** Гексы, видимые на экране (с запасом на объекты), — диапазон для отрисовки. */
export function visibleRange(cam: Camera, vp: Viewport): { minR: number; maxR: number; minX: number; maxX: number } {
  const tl = screenToWorld(cam, vp, -S * cam.zoom, -2 * S * cam.zoom);
  const br = screenToWorld(cam, vp, vp.w + S * cam.zoom, vp.h + 2 * S * cam.zoom);
  return { minR: Math.floor(tl.y / (S * 1.5 * SQ)), maxR: Math.ceil(br.y / (S * 1.5 * SQ)), minX: tl.x, maxX: br.x };
}
