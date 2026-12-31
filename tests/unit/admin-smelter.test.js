'use strict';

// /admin_smelter (GDD §3.9.9, 2026-12-31): ранние ветки — без базы.

jest.mock('../../src/services/adminManorHutService', () => ({ placeManorHut: jest.fn(), freeCell: jest.fn() }));
const adminManorHut = require('../../src/services/adminManorHutService');
const { placeSmelter, ADMIN_RAW, ADMIN_SMELTER_KIND } = require('../../src/services/adminSmelterService');
const { BUILDINGS } = require('../../src/constants/buildings');

const dbWith = (slime) => ({ query: jest.fn(async () => ({ rows: slime ? [slime] : [] })) });

describe('/admin_smelter', () => {
  beforeEach(() => jest.clearAllMocks());

  test('сырья хватает на два слитка плавильни', () => {
    expect(ADMIN_SMELTER_KIND).toBe('smelter');
    const { inputs } = BUILDINGS.smelter.process;
    expect(Math.min(...Object.entries(inputs).map(([t, n]) => Math.floor(ADMIN_RAW[t] / n)))).toBe(2);
  });

  test('нет слайма — отказ, ничего не строит', async () => {
    expect(await placeSmelter(dbWith(null), 7)).toEqual({ ok: false, reason: 'no_slime' });
    expect(adminManorHut.placeManorHut).not.toHaveBeenCalled();
  });

  test('усадьбу не поставить (занят, погиб, нет земли) — тот же отказ, плавильни нет', async () => {
    adminManorHut.placeManorHut.mockResolvedValue({ ok: false, reason: 'busy' });
    const db = dbWith({ id: 7, house_id: 3 });
    expect(await placeSmelter(db, 7)).toEqual({ ok: false, reason: 'busy' });
    expect(db.query).toHaveBeenCalledTimes(1);
    expect(adminManorHut.freeCell).not.toHaveBeenCalled();
  });
});
