'use strict';

// /admin_shift (GDD §3.14.2, §8.6 п. 4): ранние ветки подготовки смены — без базы.

jest.mock('../../src/services/jobService', () => ({ jobOf: jest.fn(), liveJob: jest.fn(), hireOwn: jest.fn() }));
jest.mock('../../src/services/adminManorHutService', () => ({ placeManorHut: jest.fn() }));
const jobService = require('../../src/services/jobService');
const adminManorHut = require('../../src/services/adminManorHutService');
const { prepareShift } = require('../../src/services/adminShiftService');

const now = new Date('2026-12-16T12:00:00Z');
const dbWith = (slime) => ({ query: jest.fn(async () => ({ rows: slime ? [slime] : [] })) });
const slime = (over = {}) => ({ id: 7, house_id: 3, state: 'alive', activity: null, inspired_until: '2026-12-17T12:00:00Z', ...over });

describe('/admin_shift: подготовка смены', () => {
  beforeEach(() => jest.clearAllMocks());

  test('нет слайма, погиб, занят — отказ, ничего не строит и не нанимает', async () => {
    jobService.jobOf.mockResolvedValue(null);
    expect(await prepareShift(dbWith(null), 7, now)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await prepareShift(dbWith(slime({ state: 'dead' })), 7, now)).toEqual({ ok: false, reason: 'dead' });
    expect(await prepareShift(dbWith(slime({ activity: { type: 'gather' } })), 7, now)).toEqual({ ok: false, reason: 'busy' });
    expect(adminManorHut.placeManorHut).not.toHaveBeenCalled();
    expect(jobService.hireOwn).not.toHaveBeenCalled();
  });

  test('уже на смене — «уже», без изменений', async () => {
    jobService.jobOf.mockResolvedValue({ building_id: 11, kind: 'manor', q: 2, r: -1 });
    const db = dbWith(slime({ activity: { type: 'shift' } }));
    expect(await prepareShift(db, 7, now)).toEqual({ ok: true, already: true, buildingId: 11, kind: 'manor', q: 2, r: -1, inspired: false });
    expect(db.query).toHaveBeenCalledTimes(1); // только чтение слайма
  });

  test('уже нанят — только встаёт на клетку постройки; вдохновение есть — не трогает', async () => {
    jobService.jobOf.mockResolvedValue({ building_id: 11, kind: 'forge', q: 5, r: 4 });
    const db = dbWith(slime());
    expect(await prepareShift(db, 7, now)).toEqual({ ok: true, buildingId: 11, kind: 'forge', q: 5, r: 4, inspired: false });
    expect(adminManorHut.placeManorHut).not.toHaveBeenCalled();
    expect(db.query.mock.calls.at(-1)).toEqual(['UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [7, 5, 4]]);
  });

  test('нет вдохновения — пробное на сутки; усадьбы не поставить — отказ', async () => {
    jobService.jobOf.mockResolvedValue(null);
    adminManorHut.placeManorHut.mockResolvedValue({ ok: false, reason: 'no_land' });
    const db = dbWith(slime({ inspired_until: null }));
    expect(await prepareShift(db, 7, now)).toEqual({ ok: false, reason: 'no_land' });
    const upd = db.query.mock.calls.find(([sql]) => sql.includes('inspired_until'));
    expect(upd[1]).toEqual([7, new Date('2026-12-17T12:00:00Z')]);
  });
});
