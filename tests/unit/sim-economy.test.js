const equipment = require('../../src/sim/equipment');
const combat = require('../../src/sim/combat');

describe('починка (GDD §4.2; слой 6b)', () => {
  test('материал — тот же, из чего сделано; цена — по доле недостающей прочности', () => {
    expect(equipment.repairPlan({ type_key: 'copper_pick', durability: 100, attrs: {} }))
      .toEqual({ material: 'coin_copper', cost: 7, skill: 'smithing', newMax: 142 });
    expect(equipment.repairPlan({ type_key: 'club', durability: 0, attrs: {} }))
      .toMatchObject({ material: 'wood', cost: 4, skill: 'carpentry' });
    expect(equipment.repairPlan({ type_key: 'hide_armor', durability: 49, attrs: {} })).toMatchObject({ material: 'hide', cost: 1 });
  });

  test('целое не чинится; каждая починка снижает максимум', () => {
    expect(equipment.repairPlan({ type_key: 'copper_pick', durability: 150, attrs: {} })).toBeNull();
    const once = { type_key: 'copper_pick', durability: 142, attrs: { max_durability: 142 } };
    expect(equipment.repairPlan(once)).toBeNull();
    expect(equipment.repairPlan({ ...once, durability: 10 }).newMax).toBe(134);
    expect(equipment.maxDurability(once)).toBe(142);
  });
});

describe('монетный голем (GDD §4.1)', () => {
  test('редкий: при равных шансах встречается в разы реже', () => {
    const pool = ['stone_crab', 'coin_golem'];
    let golems = 0;
    for (let i = 0; i < 1000; i++) if (combat.pickMonster({ next: () => i / 1000 }, pool) === 'coin_golem') golems++;
    expect(golems).toBeGreaterThan(100);
    expect(golems).toBeLessThan(150);
  });

  test('только вне стартовой зоны, в холмах; лут — монеты', () => {
    expect(combat.monstersAt({ terrain: 'hill', isStarterZone: false, regionKey: 'foothills' })).toContain('coin_golem');
    expect(combat.monstersAt({ terrain: 'hill', isStarterZone: true, regionKey: 'mid' })).not.toContain('coin_golem');
    const loot = combat.rollLoot({ next: () => 0.99 }, 'coin_golem');
    expect(loot.map((l) => l.typeKey)).toEqual(['coin_copper']); // пока только медь (GDD §4.1)
    expect(loot[0].quantity).toBe(8);
  });
});
