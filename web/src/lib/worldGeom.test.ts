import { fromWorld, hexDistance, hexRound, screenToWorld, toWorld, worldToScreen, zoomAt, ZOOM_MAX, ZOOM_MIN, S, SQ } from './worldGeom';

// Карта мира v2: геометрия гекса (как серверный рендер бота) и камера.
describe('worldGeom', () => {
  test('центр гекса → мировые координаты → обратно тот же гекс; точка у края — свой гекс', () => {
    for (const [q, r] of [[0, 0], [3, -2], [-5, 7], [12, 4]]) {
      const p = toWorld(q, r);
      expect(fromWorld(p.x, p.y)).toEqual({ q, r });
      expect(fromWorld(p.x + S * 0.4, p.y + S * SQ * 0.3)).toEqual({ q, r });
    }
    expect(toWorld(1, 0)).toEqual({ x: S * Math.sqrt(3), y: 0 });
    expect(toWorld(0, 1).y).toBeCloseTo(S * 1.5 * SQ);
  });

  test('округление и расстояние в гексах', () => {
    expect(hexRound(0.4, 0.4)).toEqual({ q: 0, r: 1 });
    expect(hexRound(-0.2, 0.1)).toEqual({ q: 0, r: 0 });
    expect(hexDistance({ q: 0, r: 0 }, { q: 2, r: -2 })).toBe(2);
    expect(hexDistance({ q: 0, r: 0 }, { q: 3, r: 1 })).toBe(4);
  });

  test('камера: экран ↔ мир обратимы; зум держит точку под курсором и упирается в пределы', () => {
    const cam = { x: 500, y: 200, zoom: 0.8 };
    const vp = { w: 1200, h: 800 };
    const s = worldToScreen(cam, vp, 640, 260);
    const back = screenToWorld(cam, vp, s.x, s.y);
    expect(back.x).toBeCloseTo(640);
    expect(back.y).toBeCloseTo(260);
    const z = zoomAt(cam, vp, 300, 300, 1.5);
    const before = screenToWorld(cam, vp, 300, 300);
    const after = screenToWorld(z, vp, 300, 300);
    expect(z.zoom).toBeCloseTo(1.2);
    expect(after.x).toBeCloseTo(before.x);
    expect(after.y).toBeCloseTo(before.y);
    expect(zoomAt(cam, vp, 0, 0, 100).zoom).toBe(ZOOM_MAX);
    expect(zoomAt(cam, vp, 0, 0, 0.001).zoom).toBe(ZOOM_MIN);
  });
});
