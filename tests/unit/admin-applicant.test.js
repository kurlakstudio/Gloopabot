'use strict';

// /admin_applicant (GDD §3.14.1): синтаксис и ранние отказы — без базы.

jest.mock('../../src/services/adminManorHutService', () => ({ placeManorHut: jest.fn() }));
jest.mock('../../src/services/adminBanditService', () => ({ ensureTargetHouse: jest.fn() }));
const adminManorHut = require('../../src/services/adminManorHutService');
const { ensureTargetHouse } = require('../../src/services/adminBanditService');
const { parseApplicantArgs, placeApplicant } = require('../../src/services/adminApplicantService');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

describe('/admin_applicant', () => {
  beforeEach(() => jest.clearAllMocks());

  test('аргументы: пусто — со страной, none — без; прочее — подсказка синтаксиса', () => {
    expect(parseApplicantArgs('')).toBe('realm');
    expect(parseApplicantArgs(undefined)).toBe('realm');
    expect(parseApplicantArgs(' NONE ')).toBe('none');
    expect(parseApplicantArgs('raid')).toBeNull();
    for (const d of [ru, en]) expect(d.admin.applicant_usage).toContain('/admin_applicant none');
  });

  test('усадьбу не поставить (занят, погиб, нет земли) — отказ той же причиной, Мишень не трогает', async () => {
    const db = { query: jest.fn() };
    for (const reason of ['no_slime', 'dead', 'busy', 'no_land', 'hut_limit']) {
      adminManorHut.placeManorHut.mockResolvedValueOnce({ ok: false, reason });
      expect(await placeApplicant(db, 42, 7, 'realm')).toEqual({ ok: false, reason });
      expect(ru.admin[`manor_hut_${reason}`] || reason === 'no_slime').toBeTruthy();
    }
    expect(ensureTargetHouse).not.toHaveBeenCalled();
    expect(db.query).not.toHaveBeenCalled();
  });

  test('Мишень в бою — target_busy, заявки нет', async () => {
    adminManorHut.placeManorHut.mockResolvedValue({ ok: true, cell: { q: 1, r: 2 }, manorId: 5 });
    ensureTargetHouse.mockResolvedValue(9);
    const db = { query: jest.fn(async (sql) => ({ rows: /house_id = \$1 ORDER BY id/.test(sql) ? [{ id: 70, activity: { type: 'pvp' } }] : [{ house_id: 3 }] })) };
    expect(await placeApplicant(db, 42, 7, 'realm')).toEqual({ ok: false, reason: 'target_busy' });
  });
});
