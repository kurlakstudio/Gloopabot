const b = require('../../src/sim/building');

describe('лимит построек на территорию (GDD §3.9.1)', () => {
  test('пока снят; включить — усадьба + 3 и прибавка знания', () => {
    expect([b.buildingLimit(), b.buildingLimit(1)]).toEqual([Infinity, Infinity]);
    const on = { limitBuildings: true, extraBuildings: 3 };
    expect([b.buildingLimit(0, on), b.buildingLimit(1, on)]).toEqual([3, 4]);
  });
});

describe('стройка (GDD §3.9.2, техдизайн слоя 7, §4)', () => {
  test('сколько ещё снести: стоимость − вложено − на стройке', () => {
    expect(b.remainingNeed('manor', { wood: 50 }, { wood: 10, stone: 5 })).toEqual({ stone: 55, clay: 30 });
    expect(b.remainingNeed('manor', { wood: 60, stone: 60, clay: 30 }, {})).toEqual({});
  });

  test('прогресс — доля вложенного; лишнее не засчитывается', () => {
    expect(b.progress('manor', {})).toBe(0);
    expect(b.progress('manor', { wood: 60, stone: 60 })).toBeCloseTo(120 / 150);
    expect(b.progress('manor', { wood: 999 })).toBeCloseTo(60 / 150);
  });

  test('действие строителя: 5 единиц + 1 за 20 практики, берёт только снесённое', () => {
    expect(b.unitsPerStep(0)).toBe(5);
    expect(b.unitsPerStep(45)).toBe(7);
    const step = b.buildStep('manor', { wood: 58 }, { wood: 10, stone: 3 }, 0);
    expect(step.take).toEqual({ wood: 2, stone: 3 });
    expect(step.used).toEqual({ wood: 60, stone: 3 });
    expect(step.complete).toBe(false);
    expect(b.buildStep('manor', { wood: 60, stone: 60, clay: 28 }, { clay: 5 }, 0)).toMatchObject({ take: { clay: 2 }, complete: true });
  });

  test("перед новым шалашом: спросить, если у рода стройка шалаша или предел (GDD §3.9.4)", () => {
    const here = { q: 5, r: 5 };
    expect(b.hutPrompt([], here, 3)).toMatchObject({ ask: false, canNew: true });
    // Шалаш стоит — без вопроса (стройки нет, предел не достигнут).
    expect(b.hutPrompt([{ q: 1, r: 1, status: "active" }], here, 3)).toMatchObject({ ask: false, canNew: true });
    // Стройка шалаша на другой клетке — спросить, но новый здесь можно.
    const site = { q: 1, r: 1, status: "site" };
    expect(b.hutPrompt([site], here, 3)).toMatchObject({ ask: true, sites: [site], atLimit: false, here: false, canNew: true });
    // Стройка на этой клетке — второй здесь нельзя.
    expect(b.hutPrompt([{ q: "5", r: "5", status: "site" }], here, 3)).toMatchObject({ ask: true, here: true, canNew: false });
    // Предел — спросить даже без строек, нового нет.
    const three = [1, 2, 3].map((q) => ({ q, r: 0, status: "active" }));
    expect(b.hutPrompt(three, here, 3)).toMatchObject({ ask: true, sites: [], atLimit: true, canNew: false });
  });
});
