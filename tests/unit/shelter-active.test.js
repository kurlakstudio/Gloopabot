'use strict';

// Действующее убежище (GDD §3.3, §3.5.1): от него зависит, где воскреснет погибший слайм.
const { shelterActive } = require('../../src/services/houseService');

describe('shelterActive: действует ли убежище', () => {
  const now = new Date('2026-12-14T12:00:00Z');

  test('своё убежище (без аренды) у стоящей постройки — действует', () => {
    expect(shelterActive({ status: 'active', paid_until: null }, now)).toBe(true);
  });

  test('оплаченная комната — действует до конца оплаты, после — нет', () => {
    expect(shelterActive({ status: 'active', paid_until: '2026-12-14T13:00:00Z' }, now)).toBe(true);
    expect(shelterActive({ status: 'active', paid_until: '2026-12-14T12:00:00Z' }, now)).toBe(false);
    expect(shelterActive({ status: 'active', paid_until: '2026-12-14T11:00:00Z' }, now)).toBe(false);
  });

  test('разрушенная или недостроенная постройка, нет убежища — не действует', () => {
    expect(shelterActive({ status: 'ruined', paid_until: null }, now)).toBe(false);
    expect(shelterActive({ status: 'site', paid_until: null }, now)).toBe(false);
    expect(shelterActive(null, now)).toBe(false);
  });
});
