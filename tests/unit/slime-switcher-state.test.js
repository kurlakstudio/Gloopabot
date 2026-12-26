'use strict';

const { switcherMark } = require('../../src/handlers/screens');
const { slimeMarks, activityMark, markOf, MARKS } = require('../../src/views/slimeMark');
const { BASE_STATS } = require('../../src/constants/needs');
const { GATHERABLES } = require('../../src/constants/gathering');
const { translate } = require('../../src/locales');

// Переключатель слаймов (GDD §8.6 п. 4): режим и занятие после значка слайма.
describe('отметка слайма в переключателе', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  const since = now.toISOString();
  const slime = (over = {}) => ({ state: 'alive', hp: 100, hp_at: since, food_slots: [], activity: null, afk: false, ...over });
  const mark = (over) => markOf(slime(over), now).mark;

  test('у любого занятия есть свой значок (пожелание владельца 2026-12-26)', () => {
    const acts = {
      '🪓': { type: 'gather', resource: 'wood' }, '⛏': { type: 'gather', resource: 'stone' }, '🎣': { type: 'gather', resource: 'fish' },
      '🧺': { type: 'gather', resource: 'berries' }, '🍳': { type: 'craft', recipe: 'fried_meat' }, '🔨': { type: 'craft', recipe: 'club' },
      '🔧': { type: 'repair' }, '🏹': { type: 'hunt_search' }, '🏗': { type: 'build' }, '🛤': { type: 'road' }, '🌾': { type: 'farm' },
      '📖': { type: 'book' }, '📚': { type: 'research' }, '🏙': { type: 'city' }, '🏰': { type: 'siege' }, '🗡': { type: 'banditry' },
      '🚶': { type: 'move' }, '💤': { type: 'sleep' }, '💼': { type: 'shift' }, '⚔️': { type: 'fight' }
    };
    for (const [icon, activity] of Object.entries(acts)) expect(mark({ activity })).toBe(icon);
    for (const r of Object.keys(GATHERABLES)) expect(activityMark({ type: 'gather', resource: r })).not.toBe('busy');
    expect(mark({ activity: { type: 'pvp' } })).toBe('⚔️');
    expect(mark({ activity: { type: 'новое' } })).toBe('⏳'); // забыли значок — всё равно не пусто
  });

  test('для каждого значка есть слова на обоих языках (режим для незрячих)', () => {
    for (const lang of ['ru', 'en']) {
      for (const [k, icon] of Object.entries(MARKS)) expect(translate(lang, `slimes.switch_${k}`)).toContain(icon);
    }
  });

  test('погиб — 💀, бой — ⚔️; здоровье < 30 % — ⚠️ и занятие', () => {
    expect(mark({ state: 'dead', activity: { type: 'dead' }, afk: true })).toBe('💀');
    expect(mark({ activity: { type: 'fight' }, afk: true })).toBe('⚔️');
    expect(mark({ hp: 1 })).toBe('⚠️');
    expect(mark({ hp: 1, activity: { type: 'sleep' } })).toBe('⚠️💤');
    expect(mark({ hp: Math.ceil(BASE_STATS.hp * 0.3) })).toBe('😌');
  });

  test('режим перед занятием: 🧠 АФК, 🌀 самоиграйка (и при простое в АФК), 📜 указ, ⚓ стоит здесь', () => {
    const chop = { type: 'gather', resource: 'wood' };
    expect(mark({ afk: true, activity: chop })).toBe('🧠🪓');
    expect(mark({ autoplay_since: since, activity: chop })).toBe('🌀🪓');
    expect(mark({ afk: true, autoplay_since: since, activity: chop })).toBe('🌀🪓');
    expect(mark({ afk: true, afk_state: { scenario_id: 'decree:food:x' }, activity: chop })).toBe('📜🪓');
    expect(mark({ hold: true, autoplay_since: since, activity: { type: 'move' } })).toBe('⚓🚶');
  });

  test('регрессия: сон и смена — одним значком в любом режиме; без занятия — 😌, 🌀 или ⚓', () => {
    for (const mode of [{}, { afk: true }, { autoplay_since: since }, { hold: true }]) {
      expect(mark({ ...mode, activity: { type: 'sleep' } })).toBe('💤');
      expect(mark({ ...mode, activity: { type: 'shift' } })).toBe('💼');
    }
    expect(mark()).toBe('😌');
    expect(mark({ afk: true })).toBe('😌');
    expect(mark({ autoplay_since: since })).toBe('🌀');
    expect(mark({ hold: true })).toBe('⚓');
  });

  test('в кнопке — через «·» (пожелание игрока 2026-12-15)', () => {
    expect(switcherMark(slimeMarks(slime({ afk: true, activity: { type: 'move' } }), now))).toBe('·🧠🚶');
  });
});
