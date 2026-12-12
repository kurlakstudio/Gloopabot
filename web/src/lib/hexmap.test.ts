import { hexPoints, hexPointsAttr, hitTile } from './hexmap';

describe('hexmap', () => {
  test('вершины: острая вверху, сжатие по вертикали', () => {
    const pts = hexPoints(100, 200, 100, 0.66);
    expect(pts).toHaveLength(6);
    expect(pts[0][0]).toBeCloseTo(100);
    expect(pts[0][1]).toBeCloseTo(200 - 66);
    expect(pts[3][1]).toBeCloseTo(200 + 66);
    expect(hexPointsAttr(0, 0, 10, 1)).toMatch(/^0\.0,-10\.0 /);
  });

  test('клетка под курсором — ближайшая внутри гекса; между клетками — null', () => {
    const tiles = [{ x: 100, y: 100, q: 0, r: 0 }, { x: 273, y: 100, q: 1, r: 0 }];
    expect(hitTile(tiles, 110, 95, 100, 0.66)?.q).toBe(0);
    expect(hitTile(tiles, 260, 110, 100, 0.66)?.q).toBe(1);
    expect(hitTile(tiles, 500, 500, 100, 0.66)).toBeNull();
  });
});
