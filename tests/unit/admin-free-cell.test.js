// /admin_free_cell (2027-01-02): слайм — на свободную проходимую клетку своей земли, ближайшую;
// с ландшафтом — только такого. Проверить «🏗 Заложить постройку» и выбор вида на стенде.

jest.mock('../../src/repositories/land', () => ({ cellOccupied: jest.fn() }));
const land = require('../../src/repositories/land');
const { moveToFreeOwnCell } = require('../../src/services/adminTerrainService');

function fakeDb(slime, cells) {
  const updates = [];
  return {
    updates,
    async query(sql, params) {
      if (sql.startsWith('SELECT id, q, r')) return { rows: slime ? [slime] : [] };
      if (sql.includes('FROM cells')) return { rows: cells };
      if (sql.startsWith('UPDATE slimes')) { updates.push(params); return { rows: [] }; }
      throw new Error(sql);
    }
  };
}

const SLIME = { id: 1, q: 0, r: 0, state: 'alive', activity: null, house_id: 7 };
const CELLS = [
  { q: 0, r: 0, terrain: 'meadow' }, // усадьба — занята
  { q: 1, r: 0, terrain: 'river' }, // непроходимо
  { q: 0, r: 1, terrain: 'meadow' },
  { q: 2, r: 0, terrain: 'hill' }
];

beforeEach(() => land.cellOccupied.mockImplementation(async (db, q, r) => q === 0 && r === 0));

describe('/admin_free_cell', () => {
  test('ближайшая свободная проходимая клетка своей земли; слайм туда', async () => {
    const db = fakeDb(SLIME, CELLS);
    expect(await moveToFreeOwnCell(db, 1)).toEqual({ ok: true, cell: { q: 0, r: 1, terrain: 'meadow' }, already: false });
    expect(db.updates).toEqual([[1, 0, 1]]);
  });

  test('с ландшафтом — только такого', async () => {
    const db = fakeDb(SLIME, CELLS);
    expect((await moveToFreeOwnCell(db, 1, 'hill')).cell).toEqual({ q: 2, r: 0, terrain: 'hill' });
    expect(await moveToFreeOwnCell(fakeDb(SLIME, CELLS), 1, 'marsh')).toEqual({ ok: false, reason: 'no_cell' });
  });

  test('уже на подходящей — не двигается (повтор идемпотентен)', async () => {
    const db = fakeDb({ ...SLIME, q: 0, r: 1 }, CELLS);
    expect(await moveToFreeOwnCell(db, 1)).toMatchObject({ ok: true, already: true });
    expect(db.updates).toEqual([]);
  });

  test('отказы: нет слайма, погиб, занят, нет земли', async () => {
    expect(await moveToFreeOwnCell(fakeDb(null, CELLS), 1)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await moveToFreeOwnCell(fakeDb({ ...SLIME, state: 'dead' }, CELLS), 1)).toEqual({ ok: false, reason: 'dead' });
    expect(await moveToFreeOwnCell(fakeDb({ ...SLIME, activity: { type: 'gather' } }, CELLS), 1)).toEqual({ ok: false, reason: 'busy' });
    expect(await moveToFreeOwnCell(fakeDb(SLIME, []), 1)).toEqual({ ok: false, reason: 'no_land' });
  });
});
