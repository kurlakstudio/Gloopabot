const b = require('../../src/sim/building');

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
});
