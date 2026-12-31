'use strict';

// Указ «🐉 Боссы» (GDD §3.15.3, решение владельца 2026-12-21): шаги «надеть», «бой с боссом»,
// простое снаряжение без освоения, описание и запас на экране, разбор /admin_raid_boss. Без базы.

const behavior = require('../../src/sim/behavior');
const { decreeAbout, decreeProgress } = require('../../src/handlers/decree-view');
const { translate } = require('../../src/locales');
const { DECREES } = require('../../src/constants/decrees');
const { RECIPES } = require('../../src/constants/recipes');
const { GEAR } = require('../../src/constants/equipment');
const { parseRaidBossArgs, ADMIN_BOSS_HP_MAX } = require('../../src/services/adminRaidBossService');

const NOW = new Date('2026-12-21T12:00:00Z');
const fed = ['berries', 'fried_fish', 'baked_mushrooms'].map((food) => ({ food, eaten_at: NOW.toISOString() }));
const ctx = { t: (k, p) => translate('ru', k, p) };

function world(over = {}) {
  return {
    behavior: { scenarios: [] }, afkState: null, hpPct: 100, fatigue: 0, foodSlots: fed,
    q: 0, r: 0, cell: { terrain: 'meadow', is_starter_zone: false, region_key: 'mid' },
    inventory: [], counts: {}, equipped: [], mastered: new Set(), targets: {}, here: {}, now: NOW, ...over
  };
}

function bossDecree(steps, id = 'decree:boss:test') {
  return { kind: 'boss', scenario: { id, name: 'decree:boss', enabled: true, refine: { repeat: true }, steps }, targets: { [`${id}:0`]: { q: 0, r: 0 } } };
}

describe('указ «🐉 Боссы»: шаги', () => {
  test('простое снаряжение — рецепты без знаний и станка, нужного слота', () => {
    for (const [slot, recipe] of Object.entries(DECREES.bossGear)) {
      expect(RECIPES[recipe]).toBeDefined();
      expect(RECIPES[recipe].knowledge).toBeUndefined();
      expect(RECIPES[recipe].station).toBeUndefined();
      expect(GEAR[RECIPES[recipe].output].slot).toBe(slot);
    }
    expect(DECREES.kinds).toContain('boss');
    expect(DECREES.icons.boss).toBe('🐉');
  });

  test('сделать дубину по указу — без освоения «Плотничества»; шаг игрока — по-прежнему только освоенным (регрессия)', () => {
    const craft = { type: 'craft', recipe: 'club', until: { kind: 'times', n: 1 } };
    expect(behavior.stepSkill({ ...craft, anySkill: true })).toBeNull();
    expect(behavior.stepSkill(craft)).toBe('carpentry');
    const d = behavior.decide(world({ decree: bossDecree([{ ...craft, anySkill: true }, { type: 'equip', slot: 'weapon' }]), counts: { wood: 4 }, inventory: [{ id: 1, type_key: 'wood', quantity: 4 }] }));
    expect(d.action).toEqual({ type: 'craft', recipe: 'club' });
    expect(d.decree).toBe(true);
  });

  test('добыть материалы по указу — без освоения «Лесозаготовки» и «Охоты»; охота — пока не наберётся шкур (решение владельца 2026-12-25)', () => {
    const wood = { type: 'gather', resource: 'wood', until: { kind: 'count', n: 4 } };
    const hunt = { type: 'hunt', until: { kind: 'have', resource: 'hide', n: 3 } };
    for (const step of [wood, hunt]) {
      expect(behavior.stepSkill({ ...step, anySkill: true })).toBeNull();
      expect(behavior.stepSkill(step)).not.toBeNull(); // шаг игрока — только освоенным (регрессия)
    }
    const steps = [{ ...hunt, anySkill: true }, { type: 'craft', recipe: 'hide_armor', until: { kind: 'times', n: 1 }, anySkill: true }];
    const at = (n) => behavior.decide(world({
      decree: bossDecree(steps), monstersHere: ['biter_hare'], counts: { hide: n }, inventory: [{ id: 1, type_key: 'hide', quantity: n }]
    })).action;
    expect(at(2)).toMatchObject({ type: 'hunt' });
    expect(at(3)).toEqual({ type: 'craft', recipe: 'hide_armor' });
  });

  test('из двух дубин надевает лучшую по качеству, а не по остатку прочности', () => {
    const inventory = [
      { id: 7, type_key: 'club', quantity: 1, quality: 1, durability: 40 },
      { id: 8, type_key: 'club', quantity: 1, quality: 3, durability: 30 }
    ];
    expect(behavior.decide(world({ decree: bossDecree([{ type: 'equip', slot: 'weapon' }]), inventory })).action).toMatchObject({ itemId: 8 });
  });

  test('«надеть»: рабочее снаряжение слота из сумки, сломанное — нет', () => {
    const inventory = [
      { id: 7, type_key: 'club', quantity: 1, durability: 0 },
      { id: 8, type_key: 'club', quantity: 1, durability: 30 },
      { id: 9, type_key: 'hide_armor', quantity: 1, durability: 50 }
    ];
    const d = behavior.decide(world({ decree: bossDecree([{ type: 'equip', slot: 'weapon' }]), inventory }));
    expect(d.action).toEqual({ type: 'equip', itemId: 8, slot: 'weapon' });
    const none = behavior.decide(world({ decree: bossDecree([{ type: 'equip', slot: 'weapon' }]), inventory: [inventory[0]] }));
    expect(none.action.type).toBe('wait');
    expect(none.decreeFailed).toBe(true);
  });

  test('«бой с боссом»: босс на территории клетки — бой по повадке; босса нет — шаг выполнен', () => {
    const steps = [{ type: 'raid', bossId: 12, tactic: 'counter' }];
    const d = behavior.decide(world({ decree: bossDecree(steps), here: { bosses: [12] } }));
    expect(d.action).toEqual({ type: 'raid', bossId: 12, tactic: 'counter' });
    expect(d.decree).toBe(true);
    const gone = behavior.decide(world({ decree: bossDecree(steps), here: { bosses: [] } }));
    expect(gone.action.type).toBe('wait');
  });
});

describe('указ «🐉 Боссы»: экран', () => {
  test('описание с алгоритмом и запас «боссов на земле страны»', () => {
    const text = decreeAbout(ctx, 'boss', { bosses: 2 });
    expect(text).toContain('Что делают:');
    expect(text).toContain('Дубина');
    expect(text).toContain('живых боссов на земле страны — 2');
    expect(decreeProgress(ctx, { bosses: 0 })).toContain('— 0');
    // Регрессия: прочие указы — как раньше.
    expect(decreeProgress(ctx, { sites: 3 })).toContain('стройплощадок у рода — 3');
  });
});

describe('/admin_raid_boss: аргументы', () => {
  test('пусто, здоровье, veteran, off; мусор — null', () => {
    expect(parseRaidBossArgs('')).toEqual({ hp: null, veteran: false, near: false });
    expect(parseRaidBossArgs('40')).toEqual({ hp: 40, veteran: false, near: false });
    expect(parseRaidBossArgs('veteran 40')).toEqual({ hp: 40, veteran: true, near: false });
    // near — босс на ближайшей территории вне страны (карта района, GDD §15.5)
    expect(parseRaidBossArgs('near')).toEqual({ hp: null, veteran: false, near: true });
    expect(parseRaidBossArgs('near 30 veteran')).toEqual({ hp: 30, veteran: true, near: true });
    expect(parseRaidBossArgs('near near')).toBeNull();
    expect(parseRaidBossArgs('off near')).toEqual({ off: true, near: true });
    expect(parseRaidBossArgs('near off')).toEqual({ off: true, near: true });
    expect(parseRaidBossArgs('off near 5')).toBeNull();
    expect(parseRaidBossArgs('OFF')).toEqual({ off: true });
    expect(parseRaidBossArgs('0')).toBeNull();
    expect(parseRaidBossArgs(String(ADMIN_BOSS_HP_MAX + 1))).toBeNull();
    expect(parseRaidBossArgs('off 5')).toBeNull();
    expect(parseRaidBossArgs('abc')).toBeNull();
    expect(parseRaidBossArgs('5 5')).toBeNull();
  });
});
