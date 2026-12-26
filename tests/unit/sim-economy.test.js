const equipment = require('../../src/sim/equipment');
const combat = require('../../src/sim/combat');
const { GEAR } = require('../../src/constants/equipment');

describe('починка (GDD §4.2; слой 6b)', () => {
  test('материал — тот же, из чего сделано; цена — по доле недостающей прочности', () => {
    expect(equipment.repairPlan({ type_key: 'copper_pick', durability: 100, attrs: {} }))
      .toEqual({ material: 'coin_copper', cost: 7, skill: 'smithing', newMax: 142, newBase: 142 });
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

  test('полная починка стоит одинаково при любом качестве, максимум — с качеством; прошлые починки сохраняются', () => {
    for (const quality of [1, 2, 3]) {
      expect(equipment.repairPlan({ type_key: 'club', quality, durability: 0, attrs: {} })).toMatchObject({ cost: 4, newBase: 38 });
    }
    expect(equipment.repairPlan({ type_key: 'club', quality: 3, durability: 0, attrs: {} }).newMax).toBe(57);
    expect(equipment.maxDurability({ type_key: 'club', quality: 3, attrs: { max_durability: 38 } })).toBe(57);
  });
});

describe('качество снаряжения (GDD §3.13.3, 2026-12-25)', () => {
  const worn = (type_key, quality) => ({ type_key, quality, durability: 10, attrs: {} });

  test('прочность новой вещи: ⚪ — базовая, 🟢 ×1,25, 🔵 ×1,5; не снаряжение — нет прочности', () => {
    expect([1, 2, 3].map((q) => equipment.fullDurability('club', q))).toEqual([40, 50, 60]);
    expect([1, 2, 3].map((q) => equipment.fullDurability('copper_sword', q))).toEqual([120, 150, 180]);
    expect([1, 2, 3].map((q) => equipment.fullDurability('hide_armor', q))).toEqual([50, 63, 75]);
    expect(equipment.fullDurability('berries', 3)).toBeNull();
  });

  test('сила: урон, броня, скорость добычи и шага; ⚪ — прежние числа (регрессия)', () => {
    const club = GEAR.club.damage.melee;
    expect(equipment.combatBonuses([worn('club', 1)]).damage.melee).toBe(club);
    expect(equipment.combatBonuses([worn('club', 3)]).damage.melee).toBeCloseTo(club * 1.25);
    expect(equipment.combatBonuses([worn('hide_armor', 2)]).armor).toBeCloseTo(GEAR.hide_armor.armor * 1.1);
    expect(equipment.effects('copper_pick', 1).gatherSpeed.mining).toBeCloseTo(0.75);
    expect(equipment.effects('copper_pick', 3).gatherSpeed.mining).toBeCloseTo(0.6875);
    expect(equipment.effects('chitin_shoes', 3).moveSpeed).toBeCloseTo(0.875);
    expect(equipment.effects('copper_pick', 3).tool).toBe('mining');
  });

  test('🔵 вещь полезнее такой же ⚪', () => {
    expect(equipment.power(worn('club', 3))).toBeGreaterThan(equipment.power(worn('club', 2)));
    expect(equipment.power(worn('club', 2))).toBeGreaterThan(equipment.power(worn('club', 1)));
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

describe('свойства снаряжения (GDD §3.13.1)', () => {
  const equipment = require('../../src/sim/equipment');
  const { GEAR, GEAR_PROPS } = require('../../src/constants/equipment');
  const { translate } = require('../../src/locales');

  test('«неразрушимое» — ровно у вещей с боссов; подпись есть на обоих языках; видно в бонусах', () => {
    for (const [key, g] of Object.entries(GEAR)) {
      expect(equipment.hasProp(key, 'indestructible')).toBe(Boolean(g.fixedDurability));
      for (const p of g.props || []) expect(GEAR_PROPS).toContain(p);
    }
    for (const lang of ['ru', 'en']) for (const p of GEAR_PROPS) expect(translate(lang, `gear.prop_${p}`)).not.toBe(`gear.prop_${p}`);
    expect(equipment.effects('ore_pick', 3).props).toEqual(['indestructible']);
    expect(equipment.effects('copper_pick', 3).props).toEqual([]);
  });

  test('миграция 0065 не трогает неразрушимое, что было до неё (вещи новых шести боссов появились позже)', () => {
    const sql = require('fs').readFileSync(require('path').join(__dirname, '../../sql/migrations/0065_broken_gear.sql'), 'utf8');
    const kept = sql.match(/type_key NOT IN \(([^)]*)\)/)[1].match(/[a-z_]+/g).sort();
    const later = ['berry_amulet', 'straw_wings', 'linen_wraps', 'baron_cap', 'reed_boat', 'boulder_boots'];
    expect(kept).toEqual(Object.keys(GEAR).filter((k) => equipment.hasProp(k, 'indestructible') && !later.includes(k)).sort());
  });
});
