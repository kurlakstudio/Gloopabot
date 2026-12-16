// Стопка без подписи мастера и класса (баг «не стакается», GDD §3.13.3, решение владельца 2026-12-16).

const items = require('../../src/repositories/items');
const jobService = require('../../src/services/jobService');
const adminStack = require('../../src/services/adminStackService');

/** Фальшивая база: запоминает запросы, на UPDATE … RETURNING отвечает «стопки нет». */
function fakeDb(found = false) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (/^\s*UPDATE items SET quantity/.test(sql)) return { rows: found ? [{ id: 7 }] : [] };
      if (/INSERT INTO items/.test(sql)) return { rows: [{ id: 8 }] };
      if (/FROM buildings/.test(sql)) return { rows: [{ id: 42 }] };
      return { rows: [] };
    }
  };
}

describe('стопка: вид + качество', () => {
  test('addToInventory: подпись мастера и класс не хранятся и не делят стопку', async () => {
    const db = fakeDb();
    await items.addToInventory(db, 5, { typeKey: 'fried_meat', quantity: 3, quality: 2, rarity: 2, makerSlimeId: 9, makerName: 'Буль' });
    const [find, insert] = db.calls;
    // поиск стопки: rarity = 1, мастера нет
    expect(find.params).toEqual(['slime', 5, 'fried_meat', 2, 1, null, 3]);
    expect(insert.params).toEqual(['fried_meat', 3, 2, 1, null, null, 'slime', 5]);
  });

  test('регрессия addToInventory: стопка того же вида и качества найдена — только прибавка', async () => {
    const db = fakeDb(true);
    expect(await items.addToInventory(db, 5, { typeKey: 'berries', quantity: 4 })).toBe(7);
    expect(db.calls).toHaveLength(1);
    expect(db.calls[0].params).toEqual(['slime', 5, 'berries', 3, 1, null, 4]);
  });

  test('регрессия addGear: снаряжение — поштучно, с классом и подписью мастера', async () => {
    const db = fakeDb();
    await items.addGear(db, 5, { typeKey: 'stone_axe', durability: 60, quality: 2, rarity: 2, makerSlimeId: 9, makerName: 'Буль' });
    expect(db.calls[0].params).toEqual(['stone_axe', 2, 2, 60, 9, 'Буль', 'slime', 5]);
  });

  test('deposit работника: еда — в стопку склада без подписи, снаряжение — отдельной строкой с подписью', async () => {
    const food = fakeDb();
    await jobService.deposit(food, 1, 2, { typeKey: 'fried_meat', quantity: 1, quality: 2, rarity: 2, makerSlimeId: 9, makerName: 'Буль', durability: null });
    const merge = food.calls.find((c) => /UPDATE items SET quantity/.test(c.sql));
    expect(merge.sql).toMatch(/maker_slime_id IS NULL/);
    expect(merge.params).toEqual(['storage', 42, 'fried_meat', 1, 2]);
    const ins = food.calls.find((c) => /INSERT INTO items/.test(c.sql));
    expect(ins.params).toEqual(['fried_meat', 1, 2, 'storage', 42]);

    const gear = fakeDb();
    await jobService.deposit(gear, 1, 2, { typeKey: 'stone_axe', quality: 2, rarity: 2, makerSlimeId: 9, makerName: 'Буль', durability: 60 });
    const g = gear.calls.find((c) => /INSERT INTO items/.test(c.sql));
    expect(g.params).toEqual(['stone_axe', 1, 2, 2, 9, 'Буль', 60, 42]);
  });

  test('adminStack: в списке только еда, по умолчанию — жареное мясо', () => {
    const foods = adminStack.stackableFoods();
    expect(foods).toContain(adminStack.ADMIN_STACKS_DEFAULT);
    expect(foods).not.toContain('wood');
    expect(foods).not.toContain('stone_axe');
  });
});
