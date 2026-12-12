const w = require('../../src/sim/world');

describe('сезоны (GDD §3.11.1, техдизайн слоя 6, §3)', () => {
  test('сезон начинается в понедельник 00:00 МСК и длится неделю', () => {
    expect(w.seasonAt(new Date('2026-12-06T21:00:00Z')).key).toBe('spring'); // пн 00:00 МСК
    expect(w.seasonAt(new Date('2026-12-06T20:59:59Z')).key).toBe('winter'); // вс 23:59 МСК — прошлая зима
    expect(w.seasonAt(new Date('2026-12-13T21:00:00Z')).key).toBe('summer');
    expect(w.seasonAt(new Date('2026-12-28T00:00:00Z')).key).toBe('winter');
    expect(w.seasonAt(new Date('2027-01-04T00:00:00Z'))).toMatchObject({ key: 'spring', year: 2 });
    const s = w.seasonAt(new Date('2026-12-10T12:00:00Z'));
    expect(s.startsAt.toISOString()).toBe('2026-12-06T21:00:00.000Z');
    expect(new Date(s.startsAt).getUTCDay()).toBe(0); // вс 21:00 UTC = пн 00:00 МСК
  });

  test('погода одна для всех, отрезки по 4–6 часов, весовые таблицы сезона', () => {
    const t = new Date('2026-12-08T10:00:00Z');
    const a = w.weatherAt(t);
    expect(w.weatherAt(t)).toEqual(a);
    const hours = (a.to - a.from) / w.HOUR;
    expect(hours).toBeGreaterThanOrEqual(4);
    expect(hours).toBeLessThanOrEqual(6);
    expect(['clear', 'rain', 'storm', 'fog', 'frost']).toContain(a.key); // весенние виды
    const f = w.forecast(t);
    expect(f.now.weather).toBe(a.key);
    expect(f.next).toHaveLength(3);
    expect(f.nextSeason.key).toBe('summer');
  });

  test('эффекты: весной поймы затоплены, зимой нет ягод, летом усталость выше', () => {
    const spring = w.effectsAt(new Date('2026-12-08T10:00:00Z'));
    expect(spring.flooded).toEqual(['floodplain']);
    expect(spring.yieldMultiplier('fish')).toBe(1.5);
    const winter = w.effectsAt(new Date('2026-12-30T10:00:00Z'));
    expect(winter.inSeason('berries')).toBe(false);
    expect(winter.monsterHere('steppe_wolf', 'steppe_bank')).toBe(true);
    expect(winter.monsterHere('steppe_wolf', 'foothills')).toBe(false);
    expect(winter.monsterHere('slug_beetle', 'foothills')).toBe(true); // не мигрирует
    const summer = w.effectsAt(new Date('2026-12-16T10:00:00Z'));
    expect(summer.fatigueMultiplier).toBeGreaterThanOrEqual(1.2);
  });

  test('затопленная пойма проходима, но шаг вдвое дольше (решение 2026-12-08)', () => {
    const { isPassable, stepMinutes } = require('../../src/sim/terrain');
    const base = (q) => (q === 1 ? 'floodplain' : 'field');
    const t = w.seasonalTerrain(base, ['floodplain']);
    expect(t(1, 0)).toBe('floodplain_flooded');
    expect(t(2, 0)).toBe('field');
    expect(isPassable(t(1, 0))).toBe(true);
    expect(stepMinutes(t(1, 0))).toBe(2 * stepMinutes('floodplain'));
  });
});

describe('запасы и рейд (GDD §3.6.1)', () => {
  test('запас — клетки × норма; уровни словами', () => {
    expect(w.reserveMax('copper_ore', { hill: 2, foothill: 1, field: 5 })).toBe(45);
    expect(w.reserveMax('tin_ore', { hill: 2, foothill: 1 })).toBe(0); // олова нет (2026-12-12)
    expect(w.reserveMax('berries', { field: 5 })).toBe(0);
    expect(w.reserveLevel(0, 100)).toBe('depleted');
    expect(w.reserveLevel(20, 100)).toBe('low');
    expect(w.reserveLevel(50, 100)).toBe('medium');
    expect(w.reserveLevel(90, 100)).toBe('plenty');
  });

  test('босс стартовой зоны слабее; награда по доле урона, минимум 1', () => {
    expect(w.raidBossFor('copper_ore', false)).toMatchObject({ key: 'ore_golem', hp: 1000 });
    expect(w.raidBossFor('copper_ore', true).hp).toBe(250);
    expect(w.raidRewards([{ slime_id: 1, damage: 90 }, { slime_id: 2, damage: 10 }, { slime_id: 3, damage: 0 }], 20))
      .toEqual([{ slimeId: 1, quantity: 18 }, { slimeId: 2, quantity: 2 }]);
    expect(w.raidRewards([{ slime_id: 1, damage: 999 }, { slime_id: 2, damage: 1 }], 10)[1].quantity).toBe(1);
  });
});

describe('нейтральное время тестов (tests/utils/world-time.js)', () => {
  test('осень, весь день ясно или туман — эффекты ×1', () => {
    const { NEUTRAL_TIME } = require('../utils/world-time');
    for (let h = 0; h < 15; h++) {
      const fx = w.effectsAt(new Date(new Date(NEUTRAL_TIME).getTime() + h * w.HOUR));
      expect(fx.season).toBe('autumn');
      expect([fx.stepMultiplier, fx.gatherMultiplier, fx.fatigueMultiplier]).toEqual([1, 1, 1]);
    }
  });
});

describe('поведение: сезоны и истощение (слой 6)', () => {
  const behavior = require('../../src/sim/behavior');
  test('условие «сезон» в запуске сценария', () => {
    const autumn = new Date('2026-12-24T06:00:00Z');
    expect(behavior.checkCondition({ field: 'season', seasons: ['autumn'] }, { now: autumn })).toBe(true);
    expect(behavior.checkCondition({ field: 'season', seasons: ['spring', 'summer'] }, { now: autumn })).toBe(false);
    expect(behavior.checkCondition({ field: 'season', seasons: [] }, { now: autumn })).toBe(true);
  });
});

describe('поселение: цена плотности за сутки (слой 9d)', () => {
  const { nextProblems } = require('../../src/services/settlementService');
  test('грязь растёт от построек и жителей, болезни — от грязи ≥ 50, преступность — минус размер', () => {
    expect(nextProblems({ filth: 0, disease: 0, crime: 0 }, { buildings: 6, residents: 3, size: 1 }))
      .toEqual({ filth: 6, disease: 0, crime: 2 });
    expect(nextProblems({ filth: 50, disease: 10, crime: 99 }, { buildings: 0, residents: 0, size: 4 }))
      .toEqual({ filth: 51, disease: 15, crime: 95 });
    expect(nextProblems({ filth: 100, disease: 98, crime: 0 }, { buildings: 20, residents: 20, size: 0 }).disease).toBe(100);
  });
});

describe('дефицит и дичь (GDD §3.6.1)', () => {
  test('уровень запаса — время и прибавка к провалу', () => {
    expect(w.scarcity(null)).toMatchObject({ time: 1, fail: 0 });
    expect(w.scarcity({ amount: 70, max: 100 })).toMatchObject({ level: 'plenty', time: 1, fail: 0 });
    expect(w.scarcity({ amount: 40, max: 100 })).toMatchObject({ level: 'medium', time: 1.25, fail: 0.1 });
    expect(w.scarcity({ amount: 10, max: 100 })).toMatchObject({ level: 'low', time: 1.6, fail: 0.25 });
  });

  test('дичь — запас по клеткам угодий; вожак стаи', () => {
    expect(w.reserveMax('game', { meadow: 3, grove: 2, field: 1 })).toBe(4 * 8);
    expect(w.raidBossFor('game', false).key).toBe('pack_leader');
  });

  test('провал сбора чаще при дефиците, но не реже 5 % успеха', () => {
    const gathering = require('../../src/sim/gathering');
    const at = (x) => ({ next: () => x });
    expect(gathering.rollGather(at(0.6), 0).success).toBe(true);        // 70 % успеха
    expect(gathering.rollGather(at(0.6), 0, 0.25).success).toBe(false); // 45 %
    expect(gathering.rollGather(at(0.04), 0, 0.9).success).toBe(true);  // пол 5 %
  });
});
