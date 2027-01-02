'use strict';

// /admin_mint (GDD §3.9.9, 2027-01-02): разбор аргумента и ранние ветки — без базы.

jest.mock('../../src/services/adminManorHutService', () => ({ placeManorHut: jest.fn(), freeCell: jest.fn() }));
const adminManorHut = require('../../src/services/adminManorHutService');
const { parseMintArgs, placeMint, ADMIN_MINT_KIND, ADMIN_MINT_RAW } = require('../../src/services/adminMintService');
const { BUILDINGS } = require('../../src/constants/buildings');

const dbWith = (slime) => ({ query: jest.fn(async () => ({ rows: slime ? [slime] : [] })) });

describe('/admin_mint', () => {
  beforeEach(() => jest.clearAllMocks());

  test('аргумент: пусто → 1, 1–5 → оно, иное → null', () => {
    expect([undefined, '', '  ', '1', '3', ' 5 '].map(parseMintArgs)).toEqual([1, 1, 1, 1, 3, 5]);
    expect(['0', '6', 'x', '2 3', '-1', '1.5'].map(parseMintArgs)).toEqual([null, null, null, null, null, null]);
  });

  test('сырья ровно на одну чеканку двора', () => {
    expect(ADMIN_MINT_KIND).toBe('mint');
    expect(ADMIN_MINT_RAW).toEqual(BUILDINGS.mint.process.inputs);
  });

  test('нет слайма — отказ, ничего не строит', async () => {
    expect(await placeMint(dbWith(null), 7, 1)).toEqual({ ok: false, reason: 'no_slime' });
    expect(adminManorHut.placeManorHut).not.toHaveBeenCalled();
  });

  test('усадьбу не поставить — тот же отказ, двора нет', async () => {
    adminManorHut.placeManorHut.mockResolvedValue({ ok: false, reason: 'busy' });
    const db = dbWith({ id: 7, house_id: 3 });
    expect(await placeMint(db, 7, 2)).toEqual({ ok: false, reason: 'busy' });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(adminManorHut.freeCell).not.toHaveBeenCalled();
  });
});
