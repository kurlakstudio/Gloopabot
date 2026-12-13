import { breath, clockOffset, dashSegments, depthAmong, follow, hopPose, HOP, sceneShift, stepTarget, stepTiming } from './motion';

describe('живая карта: математика анимации', () => {
  test('clockOffset: сервер впереди на 2 с — +2000; битое время — 0', () => {
    expect(clockOffset('2026-12-13T10:00:02.000Z', Date.parse('2026-12-13T10:00:00.000Z'))).toBe(2000);
    expect(clockOffset('nope', 1000)).toBe(0);
  });

  test('stepTiming: мс из ISO; конец раньше начала или нет шага — null', () => {
    expect(stepTiming({ startsAt: '2026-12-13T10:00:00Z', arrivesAt: '2026-12-13T10:00:09Z' }))
      .toEqual({ startsMs: Date.parse('2026-12-13T10:00:00Z'), arrivesMs: Date.parse('2026-12-13T10:00:09Z') });
    expect(stepTiming({ startsAt: '2026-12-13T10:00:09Z', arrivesAt: '2026-12-13T10:00:00Z' })).toBeNull();
    expect(stepTiming(null)).toBeNull();
  });

  test('hopPose: путь идёт только в полёте, на земле — сжатие; к приходу — в клетке', () => {
    const step = { startsMs: 0, arrivesMs: HOP.periodMs * 10 };   // 10 прыжков
    const air = hopPose(step, HOP.periodMs * (HOP.airShare / 2));   // середина первого полёта
    expect(air.lift).toBeCloseTo(HOP.height, 5);
    expect(air.along).toBeGreaterThan(0);
    expect(air.along).toBeLessThan(0.1);
    expect(air.sy).toBeGreaterThan(1);
    const ground = hopPose(step, HOP.periodMs * (HOP.airShare + 0.01));
    expect(ground.lift).toBe(0);
    expect(ground.along).toBeCloseTo(0.1, 5);
    expect(ground.sy).toBeLessThan(1);
    expect(ground.hop).toBe(air.hop + 1);                             // приземлился
    const end = hopPose(step, step.arrivesMs + 5000);
    expect(end).toMatchObject({ along: 1, lift: 0, sx: 1, sy: 1 });
    expect(hopPose(step, -100).along).toBe(0);
  });

  test('hopPose: доля пути не убывает со временем', () => {
    const step = { startsMs: 0, arrivesMs: 7300 };
    let last = -1;
    for (let t = 0; t <= 7300; t += 37) {
      const { along } = hopPose(step, t);
      expect(along).toBeGreaterThanOrEqual(last);
      last = along;
    }
    expect(last).toBe(1);
  });

  test('hopPose reduced: ровное скольжение без прыжков', () => {
    const p = hopPose({ startsMs: 0, arrivesMs: 1000 }, 250, true);
    expect(p).toEqual({ along: 0.25, lift: 0, sx: 1, sy: 1, hop: 0 });
  });

  test('breath: дышит вокруг 1, у монстра слабее', () => {
    const s = breath('slime', (Math.PI / 2 / 2.2) * 1000);
    expect(s.sy).toBeCloseTo(1.035, 3);
    expect(s.sx).toBeLessThan(1);
    expect(breath('monster', 1234).sy - 1).toBeLessThan(0.02);
  });

  test('follow: за большой dt догоняет цель, за 0 — стоит', () => {
    expect(follow({ x: 0, y: 0 }, { x: 10, y: 0 }, 0, 10)).toEqual({ x: 0, y: 0 });
    expect(follow({ x: 0, y: 0 }, { x: 10, y: 0 }, 10_000, 10).x).toBeCloseTo(10, 5);
  });

  const tiles = [{ q: 0, r: 0, x: 450, y: 400 }, { q: 1, r: 0, x: 550, y: 400 }, { q: 0, r: 1, x: 500, y: 470 }];

  test('stepTarget: в соседней клетке — с тем же сдвигом от центра, что у фигурки', () => {
    expect(stepTarget(tiles, { x: 455, y: 410 }, { q: 0, r: 0 }, { q: 1, r: 0 })).toEqual({ x: 555, y: 410 });
    expect(stepTarget(tiles, { x: 455, y: 410 }, { q: 0, r: 0 }, { q: 5, r: 5 })).toBeNull();
  });

  test('sceneShift: новая клетка была справа на 100 — сдвиг +100; та же сцена или клетки нет — null', () => {
    const next = [{ q: 1, r: 0, x: 450, y: 400 }, { q: 0, r: 0, x: 350, y: 400 }];
    expect(sceneShift(tiles, next, { q: 1, r: 0 })).toEqual({ x: 100, y: 0 });
    expect(sceneShift(tiles, tiles, { q: 0, r: 0 })).toBeNull();
    expect(sceneShift(tiles, next, { q: 9, r: 9 })).toBeNull();
  });

  test('dashSegments: штрихи и промежутки по ломаной, сдвиг двигает рисунок', () => {
    const line = [{ x: 0, y: 0 }, { x: 30, y: 0 }];
    expect(dashSegments(line, 10, 5)).toEqual([[{ x: 0, y: 0 }, { x: 10, y: 0 }], [{ x: 15, y: 0 }, { x: 25, y: 0 }]]);
    const shifted = dashSegments(line, 10, 5, 5);
    expect(shifted[0]).toEqual([{ x: 0, y: 0 }, { x: 5, y: 0 }]);
    // через излом — штрих переходит на следующий отрезок
    const bent = dashSegments([{ x: 0, y: 0 }, { x: 6, y: 0 }, { x: 6, y: 10 }], 10, 100);
    expect(bent).toEqual([[{ x: 0, y: 0 }, { x: 6, y: 0 }], [{ x: 6, y: 0 }, { x: 6, y: 4 }]]);
    expect(dashSegments([{ x: 0, y: 0 }], 10, 5)).toEqual([]);
  });

  test('depthAmong: движущаяся фигурка — после последнего объекта выше неё', () => {
    expect(depthAmong([100, 200, 300], 250)).toBe(1.5);
    expect(depthAmong([100, 200, 300], 50)).toBe(-0.5);
    expect(depthAmong([100, 200, 300], 999)).toBe(2.5);
  });
});

describe('айдл монстров', () => {
  test('monsterIdle: дышит и качается в своих пределах; вздрог зверя — подскок, у босса — раздувание без подскока', async () => {
    const { monsterIdle, MONSTER_IDLE } = await import('./motion');
    let maxLift = 0;
    let maxPuff = 0;
    for (let t = 0; t < 20000; t += 16) {
      const m = monsterIdle('monster', t, 3);
      expect(Math.abs(m.rot)).toBeLessThanOrEqual(MONSTER_IDLE.monster.sway + 1e-9);
      expect(m.sy).toBeGreaterThan(0.9);
      expect(m.sy).toBeLessThan(1.2);
      maxLift = Math.max(maxLift, m.lift);
      const b = monsterIdle('boss', t, 3);
      expect(b.lift).toBe(0);
      expect(b.aura).toBeGreaterThanOrEqual(0);
      expect(b.aura).toBeLessThanOrEqual(1);
      maxPuff = Math.max(maxPuff, b.sx);
    }
    expect(maxLift).toBeGreaterThan(MONSTER_IDLE.monster.lift * 0.9);   // за 20 с зверь хотя бы раз подскочил
    expect(maxPuff).toBeGreaterThan(1.05);                              // босс раздувался
    expect(monsterIdle('monster', 0, 0).aura).toBe(0);
  });

  test('monsterIdle: разные seed — вразнобой', async () => {
    const { monsterIdle } = await import('./motion');
    expect(monsterIdle('monster', 1000, 1).sy).not.toBeCloseTo(monsterIdle('monster', 1000, 2).sy, 4);
  });
});
