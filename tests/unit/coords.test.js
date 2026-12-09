// Координаты для игрока (GDD §15.2): «x, y» с началом в левом нижнем углу, обе от 1.

const coords = require('../../src/sim/coords');
const hex = require('../../src/sim/hex');
const { generateMezhdurechye } = require('../../src/worldgen/generate');

describe('координаты для игрока', () => {
  const cells = generateMezhdurechye().cells;

  test('все клетки Междуречья — положительные; левый столбец x = 1, нижний ряд y = 1', () => {
    const xy = cells.map((c) => coords.display(c.q, c.r));
    expect(Math.min(...xy.map((p) => p.x))).toBe(1);
    expect(Math.min(...xy.map((p) => p.y))).toBe(1);
    expect(xy.every((p) => Number.isInteger(p.x) && Number.isInteger(p.y))).toBe(true);
  });

  test('восток — x + 1, тот же ряд; север (ne/nw) — y + 1; разные клетки — разные «x, y»', () => {
    const c = { q: 3, r: -2 };
    const a = coords.display(c.q, c.r);
    const e = hex.neighbor(c.q, c.r, 'e');
    expect(coords.display(e.q, e.r)).toEqual({ x: a.x + 1, y: a.y });
    for (const dir of ['ne', 'nw']) expect(coords.display(hex.neighbor(c.q, c.r, dir).q, hex.neighbor(c.q, c.r, dir).r).y).toBe(a.y + 1);
    const seen = new Set(cells.map((x) => coords.text(x)));
    expect(seen.size).toBe(cells.length);
  });
});
