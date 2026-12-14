import { boltPath, fall, flashAt, seeded, waterCells, weatherPlan } from './weather';

describe('живая карта: погода и вода', () => {
  test('weatherPlan: дождь и гроза — струи, круги на воде; гроза — тучи и молния; без бликов в непогоду', () => {
    const rain = weatherPlan('rain', 'spring');
    const storm = weatherPlan('storm', 'summer');
    expect(rain.streaks?.count).toBeGreaterThan(0);
    expect(storm.streaks!.count).toBeGreaterThan(rain.streaks!.count);
    expect(storm.streaks!.speed).toBeGreaterThan(rain.streaks!.speed);
    expect(rain.water.rings).toBeGreaterThan(0);
    expect(rain.water.glints).toBe(0);
    expect(rain.clouds).toBe(0);
    expect(rain.lightning).toBeNull();
    expect(storm.clouds).toBeGreaterThan(0);
    expect(storm.lightning).toEqual([expect.any(Number), expect.any(Number)]);
    expect(storm.water.waves).toBeGreaterThan(rain.water.waves);
  });

  test('weatherPlan: ясно — лучи и то, что летит по сезону; зимой ясно — без лепестков', () => {
    expect(weatherPlan('clear', 'spring').drift?.kind).toBe('petal');
    expect(weatherPlan('clear', 'summer')).toMatchObject({ rays: { warm: true }, drift: { kind: 'pollen' } });
    expect(weatherPlan('clear', 'autumn')).toMatchObject({ rays: { warm: false }, drift: { kind: 'leaf' } });
    expect(weatherPlan('clear', 'winter').drift).toBeNull();
    expect(weatherPlan('clear', 'winter').streaks).toBeNull();
    expect(weatherPlan('clear', 'summer').water.glints).toBeGreaterThan(0);
  });

  test('weatherPlan: туман, жара, иней; неизвестная погода — спокойная вода без эффектов', () => {
    expect(weatherPlan('fog', 'autumn').fog).toMatchObject({ banks: expect.any(Number), veil: expect.any(Number) });
    expect(weatherPlan('heat', 'summer')).toMatchObject({ heat: true, rays: { warm: true } });
    expect(weatherPlan('frost', 'winter').frost?.sparkles).toBeGreaterThan(0);
    const odd = weatherPlan('snow', 'winter');   // снега в игре нет
    expect(odd).toMatchObject({ streaks: null, fog: null, rays: null, drift: null, heat: false, frost: null, clouds: 0 });
  });

  test('seeded: один seed — одна последовательность в [0, 1)', () => {
    const a = seeded(42);
    const b = seeded(42);
    const xs = Array.from({ length: 50 }, () => a());
    expect(Array.from({ length: 50 }, () => b())).toEqual(xs);
    for (const x of xs) { expect(x).toBeGreaterThanOrEqual(0); expect(x).toBeLessThan(1); }
    expect(seeded(43)()).not.toBe(xs[0]);
  });

  test('waterCells: река, море и затопленная пойма', () => {
    const cells = [{ terrain: 'river' }, { terrain: 'sea' }, { terrain: 'floodplain', flooded: true }, { terrain: 'floodplain' }, { terrain: 'meadow' }];
    expect(waterCells(cells)).toEqual([cells[0], cells[1], cells[2]]);
  });

  test('fall: струя падает вниз и вбок; ушла за низ — снова сверху', () => {
    const plan = { count: 1, speed: 1000, len: 20, alpha: 1, width: 1, slant: 0.5 };
    const p = { x: 300, y: 100, v: 1000, len: 20 };
    fall(p, 100, plan, 900, 860, () => 0.5);
    expect(p).toMatchObject({ x: 250, y: 200 });
    p.y = 900;
    fall(p, 0, plan, 900, 860, () => 0.5);
    expect(p.y).toBeLessThan(0);
    expect(p.x).toBe(0.5 * (900 + 300) - 50);
  });

  test('boltPath: сверху вниз, у края листа, а не через середину', () => {
    for (let s = 1; s < 30; s++) {
      const pts = boltPath(seeded(s), 900, 200, 400);
      expect(pts).toHaveLength(10);
      expect(pts[0].y).toBe(200);
      expect(pts[9].y).toBe(400);
      expect(pts[0].x < 900 * 0.2 || pts[0].x > 900 * 0.8).toBe(true);
    }
  });

  test('flashAt: вспышка — пик, мерцание, гаснет к 600 мс', () => {
    expect(flashAt(-1)).toBe(0);
    expect(flashAt(60)).toBe(1);
    expect(flashAt(140)).toBeLessThan(flashAt(190));
    expect(flashAt(600)).toBeCloseTo(0, 5);
    expect(flashAt(700)).toBe(0);
  });
});
