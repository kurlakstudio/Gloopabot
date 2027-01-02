'use strict';

// /admin_castle (GDD §3.9.3a): сколько земли добрать до графа — без базы.

const { territoriesToGrant, placeCastle } = require('../../src/services/adminCastleService');

describe('/admin_castle', () => {
  test('своих больше половины, одна ничья остаётся для выкупа', () => {
    expect(territoriesToGrant(5, 0, 5)).toBe(3);
    expect(territoriesToGrant(6, 1, 5)).toBe(3);
    expect(territoriesToGrant(5, 3, 2)).toBe(0); // уже граф — ничего не добавлять
    expect(territoriesToGrant(4, 0, 3)).toBe(null); // нужно 3, а ничья тогда не останется
    expect(territoriesToGrant(4, 0, 4)).toBe(3);
  });

  test('нет слайма или мёртв — отказ без правок', async () => {
    const db = (rows) => ({ query: jest.fn(async () => ({ rows })) });
    const none = db([]);
    expect(await placeCastle(none, 1)).toEqual({ ok: false, reason: 'no_slime' });
    expect(none.query).toHaveBeenCalledTimes(1);
    const dead = db([{ id: 1, house_id: 2, state: 'dead' }]);
    expect(await placeCastle(dead, 1)).toEqual({ ok: false, reason: 'dead' });
    expect(dead.query).toHaveBeenCalledTimes(1);
  });
});
