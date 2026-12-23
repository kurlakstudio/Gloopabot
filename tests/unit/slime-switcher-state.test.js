'use strict';

const { switcherState, switcherMark, SWITCHER_MARKS } = require('../../src/handlers/screens');
const { BASE_STATS } = require('../../src/constants/needs');

// Переключатель слаймов (GDD §8.6 п. 4): одна отметка состояния после значка слайма.
describe('отметка состояния в переключателе слаймов', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const slime = (over = {}) => ({ state: 'alive', hp: 100, hp_at: now.toISOString(), food_slots: [], activity: null, afk: false, ...over });

  test('значки: ⚠️ в беде, 💤 спит, 🧠 в АФК, 🌀 самоиграйка, 🚶 в пути, 😌 без дела', () => {
    expect(SWITCHER_MARKS).toEqual({ trouble: '⚠️', sleep: '💤', shift: '💼', decree: '📜', afk: '🧠', autoplay: '🌀', move: '🚶', idle: '😌', hold: '⚓' });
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

  test('регрессия: без занятия и без АФК — 😌', () => {
    expect(switcherState(slime(), now)).toBe('idle');
  });

  test('в АФК: занят — 🧠, стоит без занятия — 😌 (пожелание владельца 2026-12-15)', () => {
    expect(switcherState(slime({ afk: true, activity: { type: 'gather' } }), now)).toBe('afk');
    expect(switcherState(slime({ afk: true, activity: { type: 'move' } }), now)).toBe('afk');
    expect(switcherState(slime({ afk: true }), now)).toBe('idle');
  });

  test('в самоиграйке — 🌀 (и в пути, и без занятия); сон и беда важнее', () => {
    const since = now.toISOString();
    expect(switcherState(slime({ autoplay_since: since, activity: { type: 'move' } }), now)).toBe('autoplay');
    expect(switcherState(slime({ autoplay_since: since }), now)).toBe('autoplay');
    expect(switcherState(slime({ autoplay_since: since, activity: { type: 'sleep' } }), now)).toBe('sleep');
    expect(switcherState(slime({ autoplay_since: since, hp: 1 }), now)).toBe('trouble');
  });

  test('стоит здесь — ⚓ (GDD §3.5.9); беда, сон и смена важнее', () => {
    const hold = (over) => switcherState(slime({ hold: true, autoplay_since: now.toISOString(), ...over }), now);
    expect(hold()).toBe('hold');
    expect(hold({ activity: { type: 'move' } })).toBe('hold');
    expect(hold({ activity: { type: 'sleep' } })).toBe('sleep');
    expect(hold({ activity: { type: 'shift' } })).toBe('shift');
    expect(hold({ hp: 1 })).toBe('trouble');
  });

  test('регрессия: занят делом руками игрока — без отметки', () => {
    expect(switcherState(slime({ activity: { type: 'gather' } }), now)).toBeNull();
  });

  test('в пути руками игрока — 🚶 (пожелание игрока 2026-12-15); АФК, самоиграйка и беда важнее', () => {
    expect(switcherState(slime({ activity: { type: 'move' } }), now)).toBe('move');
    expect(switcherState(slime({ afk: true, activity: { type: 'move' } }), now)).toBe('afk');
    expect(switcherState(slime({ autoplay_since: now.toISOString(), activity: { type: 'move' } }), now)).toBe('autoplay');
    expect(switcherState(slime({ hp: 1, activity: { type: 'move' } }), now)).toBe('trouble');
  });

  test('на смене — 💼 и руками, и в АФК, и в самоиграйке (пожелание владельца 2026-12-16); беда важнее', () => {
    const shift = { type: 'shift', round: 1, rounds: 4 };
    expect(switcherState(slime({ activity: shift }), now)).toBe('shift');
    expect(switcherState(slime({ afk: true, activity: shift }), now)).toBe('shift');
    expect(switcherState(slime({ autoplay_since: now.toISOString(), activity: shift }), now)).toBe('shift');
    expect(switcherState(slime({ hp: 1, activity: shift }), now)).toBe('trouble');
    expect(switcherMark('shift')).toBe('·💼');
  });

  test('порог 30 % — по максимуму здоровья', () => {
    expect(switcherState(slime({ hp: Math.ceil(BASE_STATS.hp * 0.3) }), now)).toBe('idle');
  });

  test('отметка в кнопке — через «·» (пожелание игрока 2026-12-15); нет состояния — ни отметки, ни точки', () => {
    expect(switcherMark('sleep')).toBe('·💤');
    expect(switcherMark('trouble')).toBe('·⚠️');
    expect(switcherMark('afk')).toBe('·🧠');
    expect(switcherMark(null)).toBe('');
  });
});
