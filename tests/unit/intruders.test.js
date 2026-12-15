'use strict';

// Чужие у твоих построек (GDD §6.3.3): чистые правила.

const { alertTargets, alertDue, etaMinutes, activityEndsAt } = require('../../src/sim/intruders');
const { parseIntruderArgs } = require('../../src/services/adminIntruderService');
const { minutesToMs } = require('../../src/sim/time');

const b = (id, kind, houseId, status = 'active') => ({ id, kind, house_id: houseId, status });

describe('alertTargets', () => {
  test('усадьба, склад рода, шалаш чужого рода — по одной на род, первая по порядку', () => {
    const here = [b(1, 'manor', 10), b(2, 'hut', 10), b(3, 'hut', 11)];
    expect(alertTargets(here, 99).map((x) => x.id)).toEqual([1, 3]);
  });
  test('свой род, недостроенное и разрушенное, прочие виды — не в счёт', () => {
    const here = [b(1, 'manor', 5), b(2, 'storage', 10, 'site'), b(3, 'hut', 11, 'ruined'), b(4, 'forestry', 12), b(5, 'storage', 13, 'neglected')];
    expect(alertTargets(here, 5).map((x) => x.id)).toEqual([5]);
  });
  test('постройка, где слайм работает или ночует, — исключена', () => {
    expect(alertTargets([b(1, 'manor', 10), b(2, 'hut', 10)], 99, new Set([1])).map((x) => x.id)).toEqual([2]);
  });
});

describe('alertDue / etaMinutes / activityEndsAt', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  test('раз в час на пару «слайм — род»', () => {
    expect(alertDue(null, now)).toBe(true);
    expect(alertDue(new Date(now.getTime() - 59 * 60000), now)).toBe(false);
    expect(alertDue(new Date(now.getTime() - 60 * 60000), now)).toBe(true);
  });
  test('минуты пути — вверх, не меньше 1', () => {
    expect(etaMinutes(0)).toBe(1);
    expect(etaMinutes(61000)).toBe(2);
    expect(etaMinutes(30 * 60000)).toBe(30);
  });
  test('конец разбоя: started_at + minutes', () => {
    expect(activityEndsAt({ started_at: now.toISOString(), minutes: 30 }).getTime()).toBe(now.getTime() + minutesToMs(30));
  });
});

describe('parseIntruderArgs', () => {
  test('пусто — go; go | raid; прочее — синтаксис', () => {
    expect(parseIntruderArgs('')).toBe('go');
    expect(parseIntruderArgs(' RAID ')).toBe('raid');
    expect(parseIntruderArgs('go')).toBe('go');
    expect(parseIntruderArgs('siege')).toBeNull();
  });
});
