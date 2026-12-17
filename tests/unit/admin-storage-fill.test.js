'use strict';

// /admin_storage_fill (баг игрока 2026-12-16: склад усадьбы без кнопок действия) — без базы.

jest.mock('../../src/services/adminManorHutService', () => ({ activeManor: jest.fn() }));
const { activeManor } = require('../../src/services/adminManorHutService');
const { fillManorStorage, ADMIN_FILL_KINDS, ADMIN_FILL_QUALITIES, ADMIN_FILL_QTY } = require('../../src/services/adminStorageFillService');
const { ITEM_TYPES } = require('../../src/constants/items');

const dbWith = (slime, count = 0) => ({
  query: jest.fn(async (sql) => {
    if (sql.startsWith('SELECT house_id')) return { rows: slime ? [slime] : [] };
    if (sql.startsWith('SELECT count')) return { rows: [{ n: count }] };
    return { rows: [] };
  })
});

describe('/admin_storage_fill', () => {
  beforeEach(() => jest.clearAllMocks());

  test('виды — настоящие предметы; стопок больше, чем влезает кнопками в одну клавиатуру Telegram', () => {
    for (const k of ADMIN_FILL_KINDS) expect(ITEM_TYPES[k]).toBeDefined();
    expect(ADMIN_FILL_KINDS.length * ADMIN_FILL_QUALITIES.length * 3).toBeGreaterThan(100);
  });

  test('нет слайма или усадьбы — отказ, склад не трогает', async () => {
    let db = dbWith(null);
    expect(await fillManorStorage(db, 7)).toEqual({ ok: false, reason: 'no_slime' });
    activeManor.mockResolvedValue(null);
    db = dbWith({ house_id: 3 });
    expect(await fillManorStorage(db, 7)).toEqual({ ok: false, reason: 'no_manor' });
    expect(db.query.mock.calls.some(([sql]) => /INSERT|DELETE/.test(sql))).toBe(false);
  });

  test('каждая стопка: удалить такую же и положить ровно ADMIN_FILL_QTY — только на склад этой усадьбы', async () => {
    activeManor.mockResolvedValue({ id: 42 });
    const db = dbWith({ house_id: 3 }, 41);
    const filled = ADMIN_FILL_KINDS.length * ADMIN_FILL_QUALITIES.length;
    expect(await fillManorStorage(db, 7)).toEqual({ ok: true, manorId: 42, filled, stacks: 41 });
    expect(activeManor).toHaveBeenCalledWith(db, 3);
    const inserts = db.query.mock.calls.filter(([sql]) => sql.startsWith('INSERT'));
    const deletes = db.query.mock.calls.filter(([sql]) => sql.startsWith('DELETE'));
    expect(inserts).toHaveLength(filled);
    expect(deletes).toHaveLength(filled);
    for (const [, params] of [...inserts, ...deletes]) expect(params[0]).toBe(42);
    for (const [, params] of inserts) expect(params[3]).toBe(ADMIN_FILL_QTY);
    for (const [sql] of deletes) expect(sql).toContain('durability IS NULL'); // снаряжение не трогаем
  });
});
