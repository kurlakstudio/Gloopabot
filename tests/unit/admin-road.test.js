'use strict';

// /admin_road (GDD §3.9.10, §8.7): роду выбранного слайма дорога от его клетки — без базы.

jest.mock('../../src/repositories/roads', () => ({
  listAround: jest.fn(), cellsWithOwners: jest.fn(), createRoad: jest.fn(), countOfHouse: jest.fn()
}));
const roads = require('../../src/repositories/roads');
const hex = require('../../src/sim/hex');
const { grantRoad } = require('../../src/services/adminRoadService');

const me = { id: 1, house_id: 3, q: 2, r: 4, state: 'alive' };
const dbWith = (slime) => ({ query: jest.fn(async () => ({ rows: slime ? [slime] : [] })) });
const around = (terrainOf) => [{ q: me.q, r: me.r, terrain: 'meadow' }, ...hex.neighbors(me.q, me.r).map((c, i) => ({ ...c, terrain: terrainOf(i) }))];

describe('/admin_road', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    roads.listAround.mockResolvedValue([]);
    roads.cellsWithOwners.mockResolvedValue(around(() => 'meadow'));
    roads.createRoad.mockImplementation(async (db, a, b, houseId) => ({ id: 9, house_id: houseId }));
    roads.countOfHouse.mockResolvedValue(1);
  });

  test('нет слайма или мёртв — отказ без правок', async () => {
    expect(await grantRoad(dbWith(null), 1)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await grantRoad(dbWith({ ...me, state: 'dead' }), 1)).toEqual({ ok: false, reason: 'no_slime' });
    expect(roads.createRoad).not.toHaveBeenCalled();
  });

  test('дорога роду к первой проходимой соседней без дороги', async () => {
    roads.cellsWithOwners.mockResolvedValue(around((i) => (i === 0 ? 'river' : 'meadow')));
    const taken = hex.neighbor(me.q, me.r, hex.DIRECTION_KEYS[1]);
    roads.listAround.mockResolvedValue([{ aq: me.q, ar: me.r, bq: taken.q, br: taken.r, status: 'broken', house_id: 7 }]);
    const to = hex.neighbor(me.q, me.r, hex.DIRECTION_KEYS[2]);
    expect(await grantRoad(dbWith(me), 1)).toEqual({ ok: true, already: false, q: to.q, r: to.r, count: 1 });
    expect(roads.createRoad).toHaveBeenCalledTimes(1);
    expect(roads.createRoad.mock.calls[0].slice(2)).toEqual([to, 3]);
  });

  test('повтор: у рода уже есть действующая дорога от клетки — «уже», без правок', async () => {
    const to = hex.neighbor(me.q, me.r, hex.DIRECTION_KEYS[3]);
    roads.listAround.mockResolvedValue([{ aq: to.q, ar: to.r, bq: me.q, br: me.r, status: 'active', house_id: 3 }]);
    roads.countOfHouse.mockResolvedValue(4);
    expect(await grantRoad(dbWith(me), 1)).toEqual({ ok: true, already: true, q: to.q, r: to.r, count: 4 });
    expect(roads.createRoad).not.toHaveBeenCalled();
  });

  test('вокруг одна вода — no_cell', async () => {
    roads.cellsWithOwners.mockResolvedValue(around(() => 'river'));
    expect(await grantRoad(dbWith(me), 1)).toEqual({ ok: false, reason: 'no_cell' });
    expect(roads.createRoad).not.toHaveBeenCalled();
  });
});
