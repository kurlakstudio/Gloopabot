// Геометрия гексов сцены карты (та же, что hexPoints в src/services/mapRenderer.js): острая вершина
// вверх, сжатие по вертикали. Координаты — экранные из read-модели (viewBox = размер картинки).

const VERTEX_ANGLES = [-90, -30, 30, 90, 150, 210];

/** Вершины гекса с центром (x, y): [[x, y], …] — 6 точек. */
export function hexPoints(x: number, y: number, size: number, squash: number): [number, number][] {
  return VERTEX_ANGLES.map((a) => {
    const rad = (a * Math.PI) / 180;
    return [x + size * Math.cos(rad), y + size * Math.sin(rad) * squash];
  });
}

/** Атрибут points для <polygon>. */
export function hexPointsAttr(x: number, y: number, size: number, squash: number): string {
  return hexPoints(x, y, size, squash).map(([px, py]) => `${px.toFixed(1)},${py.toFixed(1)}`).join(' ');
}

/** Клетка под точкой (px, py) в координатах сцены — ближайший центр, если точка внутри эллипса гекса. */
export function hitTile<T extends { x: number; y: number }>(tiles: T[], px: number, py: number, size: number, squash: number): T | null {
  let best: T | null = null;
  let bestD = Infinity;
  for (const t of tiles) {
    const dx = (px - t.x) / (size * 0.87);
    const dy = (py - t.y) / (size * squash * 0.87);
    const d = dx * dx + dy * dy;
    if (d <= 1 && d < bestD) { best = t; bestD = d; }
  }
  return best;
}
