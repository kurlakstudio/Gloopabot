// Самоиграйка, характер «Обжора» (GDD §3.5.7): решение — чистая функция.

const { decideGlutton, isAuto, FOOD_SOURCES } = require('../../src/sim/autoplay');
const { AUTOPLAY } = require('../../src/constants/autoplay');
const { AFK } = require('../../src/constants/afk');

const NOW = new Date('2026-12-09T12:00:00Z');
const fed = [0, 1, 2].map((i) => ({ food: ['berries', 'fried_fish', 'flatbread'][i], quality: 3, eaten_at: NOW.toISOString() }));
const w = (over = {}) => ({
  fatigue: 0, hpPct: 100, foodSlots: [], inventory: [], counts: {}, gatherHere: [], steps: [{ q: 1, r: 0 }, { q: 0, r: 1 }],
  shelter: null, here: { q: 0, r: 0 }, reactions: undefined, now: NOW, nextWanderAt: null, rng: { next: () => 0 }, ...over
});

describe('Обжора', () => {
  test('голоден: ест → готовит → добывает съестное (еда первой) → идёт искать', () => {
    expect(decideGlutton(w({ inventory: [{ id: 7, type_key: 'berries', quantity: 1, quality: 3 }] })).action).toEqual({ type: 'eat', itemId: 7 });
    expect(decideGlutton(w({ counts: { mushrooms: 2 } })).action).toEqual({ type: 'craft', recipe: 'baked_mushrooms' });
    expect(decideGlutton(w({ gatherHere: ['wood', 'herbs', 'berries'] })).action).toEqual({ type: 'gather', resource: 'berries' });
    expect(decideGlutton(w({ gatherHere: ['wood', 'mushrooms'] })).action).toEqual({ type: 'gather', resource: 'mushrooms' });
    const search = decideGlutton(w({ gatherHere: ['wood', 'stone'] }));
    expect(search).toMatchObject({ action: { type: 'move', to: { q: 1, r: 0 } }, wander: true });
    expect(FOOD_SOURCES.has('wood')).toBe(false);
    // Травы — только для ягодной смеси: без ягод (ни в сумке, ни здесь) не копит; с ягодами — 1 траву.
    expect(decideGlutton(w({ gatherHere: ['herbs'] })).action.type).toBe('move');
    expect(decideGlutton(w({ gatherHere: ['herbs'], counts: { berries: 3 } })).action).toEqual({ type: 'gather', resource: 'herbs' });
    expect(decideGlutton(w({ gatherHere: ['herbs'], counts: { berries: 2, herbs: 1 } })).action.type).toBe('move');
  });

  test('сыт (3 слота): шаг раз в 30 мин, иначе ждёт', () => {
    const first = decideGlutton(w({ foodSlots: fed }));
    expect(first.action.type).toBe('move');
    expect(first.nextWanderAt.getTime() - NOW.getTime()).toBe(AUTOPLAY.wanderMinutes * 60000);
    const wait = decideGlutton(w({ foodSlots: fed, nextWanderAt: first.nextWanderAt }));
    expect(wait.action).toEqual({ type: 'wait_until', at: first.nextWanderAt });
  });

  test('основа как в АФК: спит на усталости (в убежище, если рядом), малое здоровье — отдых', () => {
    expect(decideGlutton(w({ fatigue: AFK.sleepAtFatigue })).action).toEqual({ type: 'sleep' });
    expect(decideGlutton(w({ fatigue: AFK.sleepAtFatigue, shelter: { q: 2, r: 0 } })).action).toEqual({ type: 'move', to: { q: 2, r: 0 }, toShelter: true });
    expect(decideGlutton(w({ hpPct: 10, foodSlots: fed })).action).toEqual({ type: 'wait', minutes: AFK.restMinutes });
  });

  test('isAuto: АФК или самоиграйка', () => {
    expect(isAuto({ afk: true })).toBe(true);
    expect(isAuto({ afk: false, autoplay_since: NOW })).toBe(true);
    expect(isAuto({ afk: false, autoplay_since: null })).toBe(false);
  });
});
