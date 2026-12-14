'use strict';

const { switcherState, SWITCHER_MARKS } = require('../../src/handlers/screens');
const { BASE_STATS } = require('../../src/constants/needs');

// Переключатель слаймов (GDD §8.6 п. 4): одна отметка состояния после значка слайма.
describe('отметка состояния в переключателе слаймов', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const slime = (over = {}) => ({ state: 'alive', hp: 100, hp_at: now.toISOString(), food_slots: [], activity: null, afk: false, ...over });

  test('значки: ⚠️ в беде, 💤 спит, 😌 без дела', () => {
    expect(SWITCHER_MARKS).toEqual({ trouble: '⚠️', sleep: '💤', idle: '😌' });
  });

  test('регрессия: в беде — гибель, бой, ПК, здоровье < 30 % (как было)', () => {
    expect(switcherState(slime({ state: 'dead' }), now)).toBe('trouble');
    expect(switcherState(slime({ activity: { type: 'fight' } }), now)).toBe('trouble');
    expect(switcherState(slime({ activity: { type: 'pvp' } }), now)).toBe('trouble');
    expect(switcherState(slime({ hp: 1 }), now)).toBe('trouble');
  });

  test('беда важнее сна: спит с малым здоровьем — ⚠️', () => {
    expect(switcherState(slime({ hp: 1, activity: { type: 'sleep' } }), now)).toBe('trouble');
  });

  test('спит — 💤 (и в АФК)', () => {
    expect(switcherState(slime({ activity: { type: 'sleep' } }), now)).toBe('sleep');
    expect(switcherState(slime({ activity: { type: 'sleep' }, afk: true }), now)).toBe('sleep');
  });

  test('без занятия и без АФК — 😌; без занятия в АФК — без отметки', () => {
    expect(switcherState(slime(), now)).toBe('idle');
    expect(switcherState(slime({ afk: true }), now)).toBeNull();
  });

  test('занят делом или в пути — без отметки', () => {
    expect(switcherState(slime({ activity: { type: 'gather' } }), now)).toBeNull();
    expect(switcherState(slime({ activity: { type: 'move' } }), now)).toBeNull();
  });

  test('порог 30 % — по максимуму здоровья', () => {
    expect(switcherState(slime({ hp: Math.ceil(BASE_STATS.hp * 0.3) }), now)).toBe('idle');
  });
});
