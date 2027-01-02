'use strict';

const holdings = require('../../src/sim/holdings');
const { JOBS } = require('../../src/constants/jobs');

const HOUR = 60 * 60 * 1000;
const NOW = new Date('2026-12-10T12:00:00Z');

describe('владения рода (GDD §8.7)', () => {
  test('норма за сутки — часы, пока сутки идут; прошли или нет работника — 0', () => {
    const job = { slime_id: 5, day_started_at: new Date(NOW.getTime() - 3 * HOUR), day_minutes: 390 };
    expect(holdings.quotaHours(job, NOW)).toBe(6);
    expect(holdings.quotaHours({ ...job, day_started_at: new Date(NOW.getTime() - JOBS.dayHours * HOUR) }, NOW)).toBe(0);
    expect(holdings.quotaHours({ ...job, slime_id: null }, NOW)).toBe(0);
    expect(holdings.quotaHours(null, NOW)).toBe(0);
  });

  test('стройка стоит, если на площадке ничего не лежит; постройка — никогда', () => {
    expect(holdings.stalled({ status: 'site', site_units: 0 })).toBe(true);
    expect(holdings.stalled({ status: 'site', site_units: 3 })).toBe(false);
    expect(holdings.stalled({ status: 'active', site_units: 0 })).toBe(false);
  });

  test('содержание в неделю: сумма по действующим и в запустении; стройки, заброшенные и без содержания — нет', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const list = [{ kind: 'smelter', status: 'active' }, { kind: 'mint', status: 'neglected' }, { kind: 'smithy', status: 'site' }, { kind: 'smelter', status: 'abandoned' }, { kind: 'hut', status: 'active' }];
    expect(holdings.weeklyUpkeep(list)).toEqual({ wood: BUILDINGS.smelter.upkeep.wood + BUILDINGS.mint.upkeep.wood });
    expect(holdings.weeklyUpkeep([])).toEqual({});
  });

  test('содержание с дорогами: каждая действующая дорога рода — ROADS.upkeep (1 камень), после построек; без дорог — как раньше', () => {
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { ROADS } = require('../../src/constants/roads');
    expect(ROADS.upkeep).toEqual({ stone: 1 });
    const list = [{ kind: 'smelter', status: 'active' }];
    expect(holdings.weeklyUpkeep(list, 3)).toEqual({ wood: BUILDINGS.smelter.upkeep.wood, stone: 3 });
    expect(Object.keys(holdings.weeklyUpkeep(list, 3))).toEqual(['wood', 'stone']);
    expect(holdings.weeklyUpkeep([], 1)).toEqual({ stone: 1 });
    expect(holdings.weeklyUpkeep(list, 0)).toEqual(holdings.weeklyUpkeep(list));
  });

  test('что требует внимания: запустение, пустые стройки, заявки на вакансии, долг', () => {
    const buildings = [
      { status: 'neglected' }, { status: 'active' },
      { status: 'site', site_units: 0 }, { status: 'site', site_units: 2 }
    ];
    const jobs = [
      { slime_id: null, apps: 2, debt: 0 },
      { slime_id: 7, apps: 4, debt: 5 }, // заявки занятой должности не в счёт
      { slime_id: null, apps: 1, debt: 3 }
    ];
    expect(holdings.attention(buildings, jobs)).toEqual({ neglected: 1, stalled: 1, applications: 3, debt: 8 });
    expect(holdings.attention([], [])).toEqual({ neglected: 0, stalled: 0, applications: 0, debt: 0 });
  });

  test('по территориям — в порядке появления, постройки внутри — как пришли', () => {
    const out = holdings.byTerritory([
      { id: 1, territory_id: 4, territory_ru: 'А' }, { id: 2, territory_id: 9, territory_ru: 'Б' }, { id: 3, territory_id: 4, territory_ru: 'А' }
    ]);
    expect(out.map((t) => [t.territoryId, t.ru, t.buildings.map((b) => b.id)])).toEqual([[4, 'А', [1, 3]], [9, 'Б', [2]]]);
  });
});

describe('shiftMinutesBefore (GDD §3.14.2)', () => {
  const { shiftMinutesBefore } = require('../../src/sim/holdings');
  const { minutesToMs } = require('../../src/sim/time');
  const from = new Date('2026-12-16T12:00:00Z');
  const at = (m) => new Date(from.getTime() + minutesToMs(m));
  const act = { type: 'shift', jobId: 7, minutes: 60, started_at: from.toISOString() };
  test('часть круга до момента — от 0 до длины круга; другая работа или не смена — 0', () => {
    expect(shiftMinutesBefore(act, 7, at(-10))).toBe(0);
    expect(shiftMinutesBefore(act, '7', at(25))).toBe(25);
    expect(shiftMinutesBefore(act, 7, at(90))).toBe(60);
    expect(shiftMinutesBefore(act, 8, at(25))).toBe(0);
    expect(shiftMinutesBefore({ ...act, type: 'sleep' }, 7, at(25))).toBe(0);
    expect(shiftMinutesBefore(null, 7, at(25))).toBe(0);
  });
});
