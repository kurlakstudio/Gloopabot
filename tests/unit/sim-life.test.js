const { createRng } = require('../../src/sim/rng');
const skills = require('../../src/sim/skills');
const needs = require('../../src/sim/needs');
const gathering = require('../../src/sim/gathering');
const { MILESTONES, MASTERY_SUCCESSES } = require('../../src/constants/skills');
const { FOOD } = require('../../src/constants/needs');

const T0 = new Date('2026-12-08T10:00:00Z');
const at = (minutes) => new Date(T0.getTime() + minutes * 60 * 1000);

describe('навыки (GDD §5.1, §3.4.2)', () => {
  const fresh = { practice: 0, manual_successes: 0, mastered_at: null };

  test('прирост убывает с практикой; неудача даёт половину', () => {
    expect(skills.practiceGain(0, true)).toBeCloseTo(1);
    expect(skills.practiceGain(100, true)).toBeCloseTo(0.5);
    expect(skills.practiceGain(0, false)).toBeCloseTo(0.5);
  });

  test('практика упирается в первую веху, пока не открыта книга', () => {
    const cap = skills.practiceCap(0);
    expect(cap).toBe(MILESTONES[0]);
    const res = skills.applyAction({ ...fresh, practice: cap - 0.1 }, { success: true, manual: false, now: T0 });
    expect(res.practice).toBe(cap);
    expect(res.atMilestone).toBe(true);
  });

  test(`освоение после ${MASTERY_SUCCESSES} удачных ручных действий; АФК и неудачи не считаются`, () => {
    let s = fresh;
    s = skills.applyAction(s, { success: true, manual: false, now: T0 });
    s = skills.applyAction(s, { success: false, manual: true, now: T0 });
    expect(s.manual_successes).toBe(0);
    for (let i = 0; i < MASTERY_SUCCESSES - 1; i++) s = skills.applyAction(s, { success: true, manual: true, now: T0 });
    expect(s.mastered_at).toBeNull();
    s = skills.applyAction(s, { success: true, manual: true, now: T0 });
    expect(s.justMastered).toBe(true);
    expect(s.mastered_at).toEqual(T0);
    const after = skills.applyAction(s, { success: true, manual: true, now: at(1) });
    expect(after.justMastered).toBe(false);
    expect(after.mastered_at).toEqual(T0);
  });
});

describe('еда (GDD §3.5.2)', () => {
  test('сила еды: полная 30 мин, потом линейно, через час — ноль', () => {
    const slot = { food: 'berries', eaten_at: T0.toISOString() };
    expect(needs.foodStrength(slot, at(10))).toBe(1);
    expect(needs.foodStrength(slot, at(45))).toBeCloseTo(0.5);
    expect(needs.foodStrength(slot, at(60))).toBe(0);
  });

  test('бонусы складываются по слотам и поднимают максимумы', () => {
    let slots = needs.eat([], 'berries', T0);
    slots = needs.eat(slots, 'fried_fish', T0);
    expect(needs.maxStats(slots, at(1))).toEqual({ hp: 75, stamina: 65 });
  });

  test('ту же еду в два слота нельзя; когда ослабла — можно освежить', () => {
    const slots = needs.eat([], 'berries', T0);
    expect(needs.eatRefusal(slots, 'berries', at(5))).toBe('same_food');
    expect(needs.eatRefusal(slots, 'berries', at(50))).toBeNull();
    expect(needs.eat(slots, 'berries', at(50))).toHaveLength(1);
  });

  test('отравился едой — сам (АФК, самоиграйка) её не ест, пока слот отравления держится; вручную — можно', () => {
    const { bestFood } = require('../../src/sim/behavior');
    const slots = [{ food: 'berries', quality: 1, eaten_at: T0.toISOString(), poison: 'diarrhea' }];
    expect(needs.poisonedBy(slots, 'berries', at(5))).toBe(true);
    expect(needs.eatRefusal(slots, 'berries', at(5))).toBeNull(); // вручную — как раньше
    const bag = [{ id: 1, type_key: 'berries', quantity: 1, quality: 1 }, { id: 2, type_key: 'fried_fish', quantity: 1, quality: 3 }];
    expect(bestFood(bag.slice(0, 1), slots, at(5))).toBeNull(); // не вторая диарея подряд
    expect(bestFood(bag, slots, at(5)).id).toBe(2); // другую еду — можно
    expect(needs.poisonedBy(slots, 'berries', at(61))).toBe(false); // слот освободился
  });

  test('три свежих слота — больше не съесть; не еда — отказ', () => {
    let slots = needs.eat([], 'berries', T0);
    slots = needs.eat(slots, 'fried_fish', T0);
    slots = needs.eat(slots, 'baked_mushrooms', T0);
    expect(needs.eatRefusal(slots, 'berry_mix', at(1))).toBe('slots_full');
    expect(needs.eatRefusal(slots, 'stone', at(1))).toBe('not_food');
  });

  test('голод: без еды — базовые значения; сытость ускоряет занятия', () => {
    expect(needs.maxStats([], T0)).toEqual({ hp: 50, stamina: 50 });
    expect(needs.durationMultiplier([], T0)).toBe(1);
    const slots = needs.eat(needs.eat([], 'berries', T0), 'fried_fish', T0);
    expect(needs.durationMultiplier(slots, at(1))).toBeCloseTo(1 - 2 * FOOD.speedBonusPerSlot);
  });
});

describe('выносливость, усталость, сон', () => {
  test('выносливость восстанавливается со временем до максимума, во сне вдвое быстрее', () => {
    expect(needs.currentStamina({ stamina: 10, staminaAt: T0, max: 50, now: at(15) })).toBe(25);
    expect(needs.currentStamina({ stamina: 10, staminaAt: T0, max: 50, now: at(15), sleeping: true })).toBe(40);
    expect(needs.currentStamina({ stamina: 40, staminaAt: T0, max: 50, now: at(60) })).toBe(50);
  });

  test('усталость растёт от работы до 100; сон снимает её за fatigue/20 часов', () => {
    expect(needs.fatigueAfter(0, 'work', 60)).toBe(15);
    expect(needs.fatigueAfter(95, 'fight', 60)).toBe(100);
    expect(needs.isExhausted(100)).toBe(true);
    expect(needs.sleepMinutes(100)).toBe(300);
  });

  test('сон в убежище быстрее: шалаш −25/ч, остальные −30/ч (GDD §3.5.1)', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    expect(needs.sleepMinutes(90)).toBe(270);
    expect(needs.sleepMinutes(90, BUILDINGS.hut.shelter)).toBeCloseTo(216);
    expect(needs.sleepMinutes(90, BUILDINGS.manor.shelter)).toBeCloseTo(180);
    expect(needs.sleepMinutes(90, BUILDINGS.tavern.shelter)).toBeCloseTo(180);
  });
});

describe('добыча (техдизайн слоя 2, §4)', () => {
  test('ресурсы зависят от ландшафта', () => {
    expect(gathering.gatherablesAt('meadow')).toEqual(['berries', 'herbs']);
    expect(gathering.gatherablesAt('grove')).toEqual(['mushrooms', 'wood']);
    expect(gathering.gatherablesAt('river')).toEqual([]);
    expect(gathering.gatherablesAt('field')).toEqual(['wild_grain', 'flax']);
  });

  test('шанс успеха растёт с практикой и упирается в 95 %', () => {
    expect(gathering.successChance(0)).toBeCloseTo(0.7);
    expect(gathering.successChance(1000)).toBeCloseTo(0.95);
  });

  test('тяжёлая добыча без инструмента и выносливости — дольше; еда ускоряет', () => {
    expect(gathering.gatherMinutes({ resource: 'berries', staminaEnough: true })).toBe(2);
    expect(gathering.gatherMinutes({ resource: 'wood', staminaEnough: true, hasTool: true })).toBe(8);
    expect(gathering.gatherMinutes({ resource: 'wood', staminaEnough: true })).toBe(16);
    expect(gathering.gatherMinutes({ resource: 'wood', staminaEnough: false })).toBe(32);
    expect(gathering.gatherMinutes({ resource: 'berries', staminaEnough: true, foodMultiplier: 0.9 })).toBeCloseTo(1.8);
  });

  test('исход детерминирован по seed', () => {
    const a = gathering.rollGather(createRng(5), 50);
    const b = gathering.rollGather(createRng(5), 50);
    expect(a).toEqual(b);
  });

  test('инвентарь: вес и ячейки', () => {
    const items = [{ type_key: 'stone', quantity: 9 }];
    expect(gathering.inventoryFits(items, 'stone', 1)).toBeNull();      // 30 кг ровно
    expect(gathering.inventoryFits(items, 'stone', 2)).toBe('too_heavy');
    const twelve = ['berries', 'herbs', 'wild_grain', 'mushrooms', 'reed', 'fish', 'baked_mushrooms',
      'fried_fish', 'berry_mix', 'stone', 'copper_ore', 'clay'].map((k) => ({ type_key: k, quantity: 1 }));
    expect(gathering.inventoryFits(twelve, 'wood', 1)).toBe('no_slots');
    expect(gathering.inventoryFits(twelve, 'herbs', 1)).toBeNull();
  });

  test('inventoryRoom: сколько ещё влезет — по весу, новому виду нужна ячейка (пожелание игрока 2026-12-13)', () => {
    expect(gathering.inventoryRoom([], 'stone')).toBe(10);                                   // 30 кг / 3
    expect(gathering.inventoryRoom([{ type_key: 'stone', quantity: 9 }], 'stone')).toBe(1);
    expect(gathering.inventoryRoom([{ type_key: 'stone', quantity: 10 }], 'stone')).toBe(0);
    expect(gathering.inventoryRoom([{ type_key: 'clay', quantity: 1 }], 'stone')).toBe(9);    // 29 кг / 3
    expect(gathering.inventoryRoom([{ type_key: 'berries', quantity: 3 }], 'herbs')).toBe(297); // 0,1 кг, без ошибки округления
    expect(gathering.inventoryRoom([], 'stone', { baseSlots: 12, baseWeightKg: 33 })).toBe(11); // бонус носильщика
    const twelve = ['berries', 'herbs', 'wild_grain', 'mushrooms', 'reed', 'fish', 'baked_mushrooms',
      'fried_fish', 'berry_mix', 'stone', 'copper_ore', 'clay'].map((k) => ({ type_key: k, quantity: 1 }));
    expect(gathering.inventoryRoom(twelve, 'wood')).toBe(0);
    expect(gathering.inventoryRoom(twelve, 'clay')).toBeGreaterThan(0);
  });
});

describe('теория: вехи открываются книгами (слой 8a)', () => {
  const skillsSim = require('../../src/sim/skills');
  const { MILESTONES } = require('../../src/constants/skills');
  test('практика упирается в первую веху; прочитанная книга (теория 1) пускает до второй', () => {
    const near = { practice: MILESTONES[0] - 0.01, manual_successes: 0, mastered_at: null, theory: 0 };
    expect(skillsSim.applyAction(near, { success: true, manual: true, now: new Date() }).practice).toBe(MILESTONES[0]);
    const capped = { ...near, practice: MILESTONES[0] };
    expect(skillsSim.applyAction(capped, { success: true, manual: true, now: new Date() }).practice).toBe(MILESTONES[0]);
    expect(skillsSim.applyAction({ ...capped, theory: 1 }, { success: true, manual: true, now: new Date() }).practice).toBeGreaterThan(MILESTONES[0]);
  });
});

describe('рост практики не уменьшает набранное (регрессия, слой 9b)', () => {
  const skillsSim = require('../../src/sim/skills');
  test('практика выше открытой вехи остаётся прежней', () => {
    const high = { practice: 500, manual_successes: 0, mastered_at: null, theory: 0 };
    expect(skillsSim.applyAction(high, { success: true, manual: true, now: new Date() }).practice).toBe(500);
  });
});

describe('еда — в реальном времени, без ускорения (тест на SIM_TIME_SCALE=60)', () => {
  test('съедено 2 минуты назад — бонус в полную силу, а не истёк', () => {
    const prev = process.env.SIM_TIME_SCALE;
    process.env.SIM_TIME_SCALE = '60';
    jest.isolateModules(() => {
      const fast = require('../../src/sim/needs');
      const now = new Date('2026-12-08T12:00:00Z');
      const slot = { food: 'berries', eaten_at: new Date(now.getTime() - 2 * 60000).toISOString() };
      expect(fast.foodStrength(slot, now)).toBe(1);
      expect(fast.foodStrength({ ...slot, eaten_at: new Date(now.getTime() - 61 * 60000).toISOString() }, now)).toBe(0);
    });
    if (prev === undefined) delete process.env.SIM_TIME_SCALE; else process.env.SIM_TIME_SCALE = prev;
  });
});

describe('качество еды (GDD §3.5.2)', () => {
  test('множитель бонуса ⚪ ×0,6 … 🟠 ×1,5; слот помнит качество; без качества — 🔵', () => {
    const { FOOD_QUALITY, BASE_STATS } = require('../../src/constants/needs');
    expect(FOOD_QUALITY).toEqual({ 1: 0.6, 2: 0.8, 3: 1, 4: 1.25, 5: 1.5 });
    expect(needs.foodBonus('fried_meat', 1)).toEqual({ hp: 15, stamina: 0 });
    expect(needs.foodBonus('fried_meat', 5).hp).toBeCloseTo(37.5);
    const slots = needs.eat([], 'fried_meat', T0, 1);
    expect(slots[0]).toMatchObject({ food: 'fried_meat', quality: 1 });
    expect(needs.maxStats(slots, T0).hp).toBe(BASE_STATS.hp + 15);
    // Старый слот без качества — как 🔵.
    expect(needs.maxStats([{ food: 'fried_meat', eaten_at: T0.toISOString() }], T0).hp).toBe(BASE_STATS.hp + 25);
    // Доел ту же еду при силе < 50 % — слот обновился на новое качество.
    const later = at(FOOD.durationMinutes * 0.8);
    expect(needs.eatRefusal(slots, 'fried_meat', later)).toBeNull();
    const again = needs.eat(slots, 'fried_meat', later, 5);
    expect(again).toHaveLength(1);
    expect(needs.maxStats(again, later).hp).toBeCloseTo(BASE_STATS.hp + 37.5);
    // Длительность и ускорение от качества не зависят.
    expect(needs.durationMultiplier(slots, T0)).toBe(needs.durationMultiplier(again, later));
  });
});

describe('отравление несвежей едой (GDD §3.5.2)', () => {
  const { FOOD_POISON, BASE_STATS } = require('../../src/constants/needs');
  test('шанс: ⚪ 20 %, 🟢 5 %, 🔵 0; «Здоровье» снижает до ×0,25', () => {
    expect(needs.poisonChance(1)).toBeCloseTo(0.2);
    expect(needs.poisonChance(2)).toBeCloseTo(0.05);
    expect(needs.poisonChance(3)).toBe(0);
    expect(needs.poisonChance(1, 500)).toBeCloseTo(0.1);
    expect(needs.poisonChance(1, 5000)).toBeCloseTo(0.2 * FOOD_POISON.minFactor);
  });

  test('вид отравления: обычно своё у еды, в 10 % — случайное другое', () => {
    const seq = (xs) => { let i = 0; return { next: () => xs[i++] }; };
    expect(needs.rollPoisonKind(seq([0.5]), 'berries').key).toBe('diarrhea');
    const other = needs.rollPoisonKind(seq([0.95, 0]), 'berries');
    expect(other.key).not.toBe('diarrhea');
    // Слот «чужого» отравления действует по своему виду: рвота от ягод — без замедления, плесень от ягод — −10 ⚡.
    const mold = needs.eat([], 'berries', T0, 1, 'mold_cough');
    expect(needs.maxStats(mold, T0).stamina).toBe(BASE_STATS.stamina - 10);
    let n = 0;
    const r = createRng(7);
    for (let i = 0; i < 20000; i++) if (needs.rollPoisonKind(r, 'berries').key !== 'diarrhea') n++;
    expect(n / 20000).toBeCloseTo(FOOD_POISON.otherChance, 1);
  });

  test('слот отравления: без бонуса, держит слот 60 мин, ту же еду можно сразу; несварение замедляет, плесень режет ⚡', () => {
    let slots = needs.eat([], 'berries', T0, 1, 'diarrhea');
    expect(slots[0]).toMatchObject({ food: 'berries', poison: 'diarrhea' });
    expect(needs.maxStats(slots, T0)).toEqual({ hp: BASE_STATS.hp, stamina: BASE_STATS.stamina });
    expect(needs.durationMultiplier(slots, T0)).toBe(1); // не ускоряет
    expect(needs.eatRefusal(slots, 'berries', T0)).toBeNull(); // та же еда — можно
    slots = needs.eat(slots, 'berries', T0, 3);
    expect(slots).toHaveLength(2); // отравление не вытеснено
    // Через 45 мин слот отравления всё ещё занят (без угасания), через 61 — свободен.
    expect(needs.activePoisons(slots, at(45))).toHaveLength(1);
    expect(needs.activePoisons(slots, at(61))).toHaveLength(0);
    // Три слота: два отравления + еда — больше не съесть.
    let full = needs.eat([], 'fried_meat', T0, 1, 'indigestion');
    full = needs.eat(full, 'flatbread', T0, 1, 'mold_cough');
    full = needs.eat(full, 'berries', T0, 3);
    expect(needs.eatRefusal(full, 'fried_fish', T0)).toBe('slots_full');
    expect(needs.durationMultiplier(full, T0)).toBeCloseTo((1 - FOOD.speedBonusPerSlot) * 1.2);
    expect(needs.maxStats(full, T0).stamina).toBeCloseTo(BASE_STATS.stamina - 10 + 10);
  });
});

