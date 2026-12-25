const combat = require('../../src/sim/combat');
const equipment = require('../../src/sim/equipment');
const needs = require('../../src/sim/needs');
const { MONSTERS, COMBAT } = require('../../src/constants/monsters');

const fixedRng = (values) => { let i = 0; return { next: () => values[i++ % values.length] }; };

describe('бой (GDD §3.12)', () => {
  test('треугольник: натиск > защита > плевок > натиск', () => {
    expect(combat.matchupMultiplier('melee', 'block')).toBe(COMBAT.winMultiplier);
    expect(combat.matchupMultiplier('block', 'ranged')).toBe(COMBAT.winMultiplier);
    expect(combat.matchupMultiplier('ranged', 'melee')).toBe(COMBAT.winMultiplier);
    expect(combat.matchupMultiplier('block', 'melee')).toBe(COMBAT.loseMultiplier);
    expect(combat.matchupMultiplier('melee', 'melee')).toBe(1);
  });

  test('раунд: победитель пары бьёт сильнее, броня снижает урон, минимум 1', () => {
    const r = combat.resolveRound({
      slime: { action: 'ranged', practice: 0, weaponBonus: 0, armor: 0, stamina: 50 },
      monster: { key: 'biter_hare', action: 'melee' }
    });
    expect(r.damageToMonster).toBe(Math.round(5 * 1.5));
    expect(r.damageToSlime).toBe(Math.round(MONSTERS.biter_hare.damage * 0.5));
    const armored = combat.resolveRound({
      slime: { action: 'melee', practice: 0, armor: 100, stamina: 50 },
      monster: { key: 'biter_hare', action: 'melee' }
    });
    expect(armored.damageToSlime).toBe(1);
  });

  test('без выносливости — только защита', () => {
    expect(combat.affordableAction('melee', 3)).toBe('block');
    const r = combat.resolveRound({
      slime: { action: 'melee', practice: 0, stamina: 0 }, monster: { key: 'slug_beetle', action: 'ranged' }
    });
    expect(r.slimeAction).toBe('block');
    expect(r.wanted).toBe('melee'); // экран боя скажет, что натиск заменён блоком
    expect(r.staminaSpent).toBe(-COMBAT.tiredBlockRestore); // передышка: следующим ходом снова можно бить
  });

  test('регрессия: хватает выносливости — ход как выбран, без пометки wanted', () => {
    const r = combat.resolveRound({
      slime: { action: 'ranged', practice: 0, stamina: COMBAT.staminaCost.ranged }, monster: { key: 'slug_beetle', action: 'melee' }
    });
    expect(r.slimeAction).toBe('ranged');
    expect(r.staminaSpent).toBe(COMBAT.staminaCost.ranged);
    expect(r).not.toHaveProperty('wanted');
    const b = combat.resolveRound({ slime: { action: 'block', practice: 0, stamina: 0 }, monster: { key: 'slug_beetle', action: 'melee' } });
    expect(b).not.toHaveProperty('wanted');
    expect(b.staminaSpent).toBe(-COMBAT.tiredBlockRestore);
    // Силы на атаку есть — блок стоит как раньше.
    expect(combat.staminaSpent('block', COMBAT.staminaCost.melee)).toBe(COMBAT.staminaCost.block);
  });

  test('повадка: при броске ниже 60 % монстр выбирает любимое действие', () => {
    expect(combat.monsterAction(fixedRng([0.1]), 'marsh_toad')).toBe('ranged');
    expect(combat.monsterAction(fixedRng([0.9, 0.0]), 'marsh_toad')).toBe('melee');
  });

  test('где водятся: волк только на лугу Восточного поречья вне стартовой зоны', () => {
    expect(combat.monstersAt({ terrain: 'meadow', isStarterZone: true, regionKey: 'mid' })).toEqual(['slug_beetle', 'biter_hare', 'meadow_wasp']);
    expect(combat.monstersAt({ terrain: 'field', isStarterZone: true, regionKey: 'mid' })).toContain('field_mouse');
    expect(combat.monstersAt({ terrain: 'meadow', isStarterZone: false, regionKey: 'steppe_bank' })).toContain('steppe_wolf');
    expect(combat.monstersAt({ terrain: 'grove', isStarterZone: false, regionKey: 'forest_bank' })).toEqual([]);
  });

  test('добыча в пределах min..max', () => {
    const loot = combat.rollLoot(fixedRng([0.99]), 'steppe_wolf');
    expect(loot).toEqual([{ typeKey: 'meat', quantity: 2 }, { typeKey: 'hide', quantity: 2 }]);
  });
});

describe('снаряжение (GDD §3.13)', () => {
  const axe = { type_key: 'stone_axe', durability: 10 };
  const brokenAxe = { type_key: 'stone_axe', durability: 0 };
  const hat = { type_key: 'reed_hat', durability: 5 };
  const club = { type_key: 'club', durability: 5 };
  const armor = { type_key: 'hide_armor', durability: 5 };

  test('инструмент работает, только пока не сломан', () => {
    expect(equipment.hasToolFor([axe], 'woodcutting')).toBe(true);
    expect(equipment.hasToolFor([brokenAxe], 'woodcutting')).toBe(false);
    expect(equipment.hasToolFor([axe], 'mining')).toBe(false);
  });

  test('шляпа ускоряет собирательство; боевые бонусы складываются', () => {
    expect(equipment.gatherSpeedMultiplier([hat], 'foraging')).toBeCloseTo(0.9);
    expect(equipment.gatherSpeedMultiplier([hat], 'mining')).toBe(1);
    expect(equipment.combatBonuses([club, armor])).toEqual({ damage: { melee: 3, ranged: 0, block: 0 }, armor: 3 });
  });

  test('износ сборщика — по времени работы: 1 за 10 минут, но не больше 1 за попытку', () => {
    expect([2, 5, 10, 15, 30].map(equipment.gatherWear)).toEqual([0.2, 0.5, 1, 1, 1]);
  });

  test('что изнашивается: инструмент — от добычи, оружие и доспех — от боя', () => {
    expect(equipment.itemsWornBy([axe, club, hat], { gatherSkill: 'woodcutting' })).toEqual([axe]);
    expect(equipment.itemsWornBy([axe, club, armor], { combat: true })).toEqual([club, armor]);
  });

  test('хитиновые черевички: шаг ×0,9, пока не сломаны; изнашиваются только в пути (GDD §3.13.1)', () => {
    const shoes = { type_key: 'chitin_shoes', durability: 3 };
    const brokenShoes = { type_key: 'chitin_shoes', durability: 0 };
    expect(equipment.moveSpeedMultiplier([shoes, hat, axe])).toBeCloseTo(0.9);
    expect(equipment.moveSpeedMultiplier([brokenShoes])).toBe(1);
    expect(equipment.moveSpeedMultiplier([])).toBe(1);
    expect(equipment.itemsWornBy([axe, club, hat, shoes], { move: true })).toEqual([shoes]);
    // Регресс: добыча и бой обувь не изнашивают, старые правила износа не меняются.
    expect(equipment.itemsWornBy([axe, club, shoes], { gatherSkill: 'woodcutting' })).toEqual([axe]);
    expect(equipment.itemsWornBy([club, armor, shoes], { combat: true })).toEqual([club, armor]);
    expect(equipment.itemsWornBy([axe, shoes], {})).toEqual([]);
  });

  test('черевички — рецепт выделки из хитина, слот «Обувь», подпись бонуса', () => {
    const { RECIPES } = require('../../src/constants/recipes');
    const { GEAR, SLOTS } = require('../../src/constants/equipment');
    const { gearBonus } = require('../../src/handlers/item-view');
    expect(RECIPES.chitin_shoes).toMatchObject({ skill: 'tanning', inputs: { chitin: 4 }, output: 'chitin_shoes' });
    expect(SLOTS.civil).toContain(GEAR.chitin_shoes.slot);
    const t = (k, p) => (k === 'gear.bonus_move' ? `шаг −${p.pct} %` : k);
    expect(gearBonus({ t }, 'chitin_shoes')).toBe('шаг −10 %');
    // Регресс: у шляпы подпись прежняя — только собирательство.
    const t2 = (k, p) => (k === 'gear.bonus_speed' ? `${p.skill} −${p.pct} %` : k);
    expect(gearBonus({ t: t2 }, 'reed_hat')).toBe('skill.foraging −10 %');
  });
});

describe('здоровье', () => {
  test('восстанавливается со временем до максимума, во сне вдвое быстрее', () => {
    const t0 = new Date('2026-12-08T10:00:00Z');
    const t20 = new Date(t0.getTime() + 20 * 60000);
    expect(needs.currentHp({ hp: 10, hpAt: t0, max: 50, now: t20 })).toBe(20);
    expect(needs.currentHp({ hp: 10, hpAt: t0, max: 50, now: t20, sleeping: true })).toBe(30);
    expect(needs.currentHp({ hp: 45, hpAt: t0, max: 50, now: t20 })).toBe(50);
  });
});
