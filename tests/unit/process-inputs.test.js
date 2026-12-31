// Сырьё работника перерабатывающей постройки (GDD §3.9.9): свой склад первым, недостающее — с других складов рода.
const { takeProcessInputs } = require('../../src/services/houseService');

function fakeDb(stores, items) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push([sql, params]);
      if (sql.includes('FROM buildings')) return { rows: stores };
      if (sql.trim().startsWith('SELECT') && sql.includes('FROM items')) return { rows: items.filter((i) => params[1].includes(i.container_id) && params[2].includes(i.type_key)) };
      return { rows: [] };
    }
  };
}

describe('takeProcessInputs', () => {
  const smelter = { id: 1, house_id: 7, territory_id: 3, kind: 'smelter' };
  const stores = [{ id: 2, kind: 'storage', state: null }, { id: 3, kind: 'smithy', state: null }];

  test('всё на своём складе — fetched false, чужие склады не трогает', async () => {
    const db = fakeDb(stores, [
      { id: 10, container_id: 1, type_key: 'copper_ore', quantity: 2, quality: 3 },
      { id: 11, container_id: 1, type_key: 'wood', quantity: 1, quality: 3 },
      { id: 5, container_id: 2, type_key: 'wood', quantity: 5, quality: 3 }
    ]);
    const taken = {};
    expect(await takeProcessInputs(db, smelter, { copper_ore: 2, wood: 1 }, taken)).toEqual({ fetched: false });
    expect(taken.wood).toEqual([{ quality: 3, quantity: 1 }]);
    expect(db.calls.filter(([s]) => s.startsWith('DELETE')).map(([, p]) => p[0])).toEqual([10, 11]);
  });

  test('недостающее — со «Склада»; дерево кузницы (её сырьё) не берёт', async () => {
    const items = [
      { id: 10, container_id: 1, type_key: 'copper_ore', quantity: 2, quality: 3 },
      { id: 4, container_id: 3, type_key: 'wood', quantity: 9, quality: 3 }
    ];
    expect(await takeProcessInputs(fakeDb(stores, items), smelter, { copper_ore: 2, wood: 1 }, {}, { check: true })).toBeNull();
    items.push({ id: 20, container_id: 2, type_key: 'wood', quantity: 3, quality: 2 });
    const db = fakeDb(stores, items);
    expect(await takeProcessInputs(db, smelter, { copper_ore: 2, wood: 1 }, {}, { check: true })).toEqual({ fetched: true });
    expect(db.calls.some(([s]) => /^(DELETE|UPDATE)/.test(s))).toBe(false); // проверка ничего не списывает
    const taken = {};
    await takeProcessInputs(db, smelter, { copper_ore: 2, wood: 1 }, taken);
    expect(taken.wood).toEqual([{ quality: 2, quantity: 1 }]);
    expect(db.calls.find(([s]) => s.startsWith('UPDATE'))[1]).toEqual([20, 1]);
  });
});
