import {
  approach, clampCamera, fitZoom, followTarget, MAX_ZOOM, newRig, panBy, rectOf, sceneToView, SELF_OFFSET_Y, stepRig,
  VIEW, viewBoxOf, viewToScene, zoomAt
} from './camera';

const WIDE = { w: 1760, h: 1300 };

describe('камера живой карты', () => {
  test('масштаб 1 — окно размером с лист бота; fitZoom — сцена целиком без пустых полей', () => {
    expect(rectOf({ x: 880, y: 650, zoom: 1 })).toEqual({ x: 430, y: 220, w: VIEW.w, h: VIEW.h });
    expect(fitZoom(WIDE)).toBeCloseTo(Math.max(900 / 1760, 860 / 1300), 6);
    expect(fitZoom({ w: 900, h: 860 })).toBe(1);   // сцена бота: отдалить некуда
  });

  test('clampCamera: окно не выходит за сцену, масштаб в пределах', () => {
    expect(clampCamera({ x: 0, y: 0, zoom: 1 }, WIDE)).toEqual({ x: 450, y: 430, zoom: 1 });
    expect(clampCamera({ x: 5000, y: 5000, zoom: 1 }, WIDE)).toEqual({ x: 1760 - 450, y: 1300 - 430, zoom: 1 });
    expect(clampCamera({ x: 880, y: 650, zoom: 99 }, WIDE).zoom).toBe(MAX_ZOOM);
    const far = clampCamera({ x: 100, y: 100, zoom: 0.01 }, WIDE);
    expect(far.zoom).toBeCloseTo(fitZoom(WIDE), 6);
    const r = rectOf(far);
    expect(r.x).toBeGreaterThanOrEqual(-1e-6);
    expect(r.y).toBeGreaterThanOrEqual(-1e-6);
    expect(r.x + r.w).toBeLessThanOrEqual(WIDE.w + 1e-6);
    expect(r.y + r.h).toBeLessThanOrEqual(WIDE.h + 1e-6);
  });

  test('viewToScene и sceneToView — обратные друг другу', () => {
    const cam = { x: 700, y: 600, zoom: 1.6 };
    const p = { x: 123, y: 456 };
    const back = sceneToView(cam, viewToScene(cam, p));
    expect(back.x).toBeCloseTo(p.x, 6);
    expect(back.y).toBeCloseTo(p.y, 6);
  });

  test('panBy: карта едет за пальцем — при масштабе 2 вдвое медленнее в координатах сцены', () => {
    expect(panBy({ x: 800, y: 600, zoom: 2 }, 100, -40)).toEqual({ x: 750, y: 620, zoom: 2 });
  });

  test('zoomAt: точка сцены под курсором остаётся под курсором', () => {
    const cam = { x: 800, y: 600, zoom: 1 };
    const anchor = { x: 200, y: 700 };
    const before = viewToScene(cam, anchor);
    const next = zoomAt(cam, 1.5, anchor);
    expect(next.zoom).toBeCloseTo(1.5, 6);
    const after = viewToScene(next, anchor);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
  });

  test('followTarget и newRig: свой слайм — ниже середины окна, как на картинке бота', () => {
    expect(followTarget({ x: 880, y: 660 }, 1.3)).toEqual({ x: 880, y: 660 - SELF_OFFSET_Y, zoom: 1.3 });
    const rig = newRig({ x: 880, y: 660 }, WIDE);
    expect(rig).toMatchObject({ follow: true, zoom: 1, target: null, cam: { x: 880, y: 590, zoom: 1 } });
    expect(sceneToView(rig.cam, { x: 880, y: 660 })).toEqual({ x: 450, y: 500 });
  });

  test('approach: за большой dt — у цели, за 0 — на месте', () => {
    const a = { x: 0, y: 0, zoom: 1 };
    const b = { x: 100, y: 50, zoom: 2 };
    expect(approach(a, b, 0, 5)).toEqual(a);
    const near = approach(a, b, 60_000, 5);
    expect(near.x).toBeCloseTo(100, 6);
    expect(near.zoom).toBeCloseTo(2, 6);
  });

  test('stepRig: следует за слаймом; не следуя — едет к цели кнопки и забывает её у цели; reduced — сразу', () => {
    const rig = newRig({ x: 880, y: 660 }, WIDE);
    stepRig(rig, { x: 980, y: 700 }, WIDE, 60_000, false);
    expect(rig.cam.x).toBeCloseTo(980, 3);
    expect(rig.cam.y).toBeCloseTo(700 - SELF_OFFSET_Y, 3);
    rig.follow = false;
    rig.target = { x: 900, y: 650, zoom: 1.5 };
    stepRig(rig, { x: 980, y: 700 }, WIDE, 60_000, false);
    expect(rig.cam).toMatchObject({ zoom: 1.5 });
    expect(rig.target).toBeNull();
    const before = { ...rig.cam };
    stepRig(rig, { x: 100, y: 100 }, WIDE, 16, false);   // не следует и цели нет — стоит
    expect(rig.cam).toEqual(before);
    const quick = newRig({ x: 880, y: 660 }, WIDE);
    stepRig(quick, { x: 1000, y: 700 }, WIDE, 16, true);
    expect(quick.cam.x).toBe(1000);
  });

  test('viewBoxOf — окно камеры для SVG-гексов', () => {
    expect(viewBoxOf({ x: 880, y: 650, zoom: 2 })).toBe('655.00 435.00 450.00 430.00');
  });
});
