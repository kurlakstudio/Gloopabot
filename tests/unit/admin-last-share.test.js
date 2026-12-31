'use strict';

// /admin_last_share (GDD §3.6.1 «последнее не делят»): подготовка — без базы.

jest.mock('../../src/repositories/world', () => ({ getCellInfo: jest.fn() }));
jest.mock('../../src/repositories/reserves', () => ({ lockReserve: jest.fn() }));
const world = require('../../src/repositories/world');
const reserves = require('../../src/repositories/reserves');
const { prepare, parseResource } = require('../../src/services/adminLastShareService');

const SUMMER = new Date('2026-12-08T09:00:00Z'); // весна: ягоды есть
const meadow = { terrain: 'meadow', is_town: false, spoiled: [], territory_id: 5 };
const me = { id: 1, house_id: 3, q: 2, r: 4, state: 'alive' };

/** db: первый запрос — выбранный слайм, второй — второй слайм рода, дальше — правки. */
function dbWith(mate) {
  const query = jest.fn(async (sql) => {
    if (sql.startsWith('SELECT id, house_id')) return { rows: [me] };
    if (sql.startsWith('SELECT id, name')) return { rows: mate ? [mate] : [] };
    return { rows: [] };
  });
  return { query };
}
const writes = (db) => db.query.mock.calls.filter(([sql]) => sql.startsWith('UPDATE'));

describe('/admin_last_share', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    world.getCellInfo.mockResolvedValue(meadow);
    reserves.lockReserve.mockResolvedValue({ amount: 40, max: 120 });
  });

  test('аргумент — ключ добываемого ресурса', () => {
    expect(parseResource(' Berries ')).toBe('berries');
    expect(parseResource('')).toBeNull();
    expect(parseResource('coin_copper')).toBeNull();
  });

  test('отказы без правок: не здесь, нет второго, второй занят, истощено', async () => {
    let db = dbWith(null);
    expect(await prepare(db, 1, 'stone', SUMMER)).toEqual({ ok: false, reason: 'not_here' });
    expect(await prepare(db, 1, 'berries', SUMMER)).toEqual({ ok: false, reason: 'no_mate' });
    db = dbWith({ id: 2, name: 'Б', q: 0, r: 0, activity: { type: 'move' } });
    expect(await prepare(db, 1, 'berries', SUMMER)).toEqual({ ok: false, reason: 'mate_busy' });
    db = dbWith({ id: 2, name: 'Б', q: 0, r: 0, activity: null });
    reserves.lockReserve.mockResolvedValue({ amount: 0, max: 120 });
    expect(await prepare(db, 1, 'berries', SUMMER)).toEqual({ ok: false, reason: 'depleted' });
    expect(writes(db)).toHaveLength(0);
  });

  test('зимой ягоды не по сезону', async () => {
    expect(await prepare(dbWith(null), 1, 'berries', new Date('2026-12-30T09:00:00Z'))).toEqual({ ok: false, reason: 'out_of_season' });
  });

  test('готово: запас 1, второй — на клетку выбранного, добычу запустить', async () => {
    const db = dbWith({ id: 2, name: 'Б', q: 0, r: 0, activity: null });
    expect(await prepare(db, 1, 'berries', SUMMER)).toEqual({ ok: true, already: false, startMate: true, mateId: 2, mateName: 'Б', q: 2, r: 4 });
    const w = writes(db);
    expect(w[0][1]).toEqual([5, 'berries']);
    expect(w[1]).toEqual(['UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [2, 2, 4]]);
  });

  test('повтор — «уже», без правок', async () => {
    const db = dbWith({ id: 2, name: 'Б', q: 2, r: 4, activity: { type: 'gather', resource: 'berries' } });
    reserves.lockReserve.mockResolvedValue({ amount: 1, max: 120 });
    expect(await prepare(db, 1, 'berries', SUMMER)).toMatchObject({ ok: true, already: true, startMate: false });
    expect(writes(db)).toHaveLength(0);
  });
});
