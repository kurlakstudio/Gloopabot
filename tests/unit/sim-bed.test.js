'use strict';

// Дорога домой и «Стоять здесь» (GDD §3.5.8–3.5.9): чистые правила.
const { bedAction, strengthLeft } = require('../../src/sim/bed');
const { decideHold } = require('../../src/sim/autoplay');

const here = { q: 0, r: 0 };
const home = (n, over = {}) => ({ q: n, r: 0, steps: n, fatigue: n * 1.5, ...over });
const act = (fatigue, shelter, place) => bedAction({ fatigue, here, shelter, reactions: place ? { sleepPlace: { action: place } } : undefined });
const go = (n) => ({ type: 'move', to: { q: n, r: 0 }, toShelter: true });
const SLEEP = { type: 'sleep' };

test('запас последних сил: 6 клеток до сна, каждая — +1 усталости сверх 100', () => {
  expect([100, 103, 105.5, 106, 150].map(strengthLeft)).toEqual([6, 3, 0, 0, 0]);
});

describe('пора ли спать и где', () => {
  test('порог — 90 минус дорога: до дома 6 клеток — на 81', () => {
    expect(act(80.9, home(6))).toBeNull();
    expect(act(81, home(6))).toEqual(go(6));
  });
  test('без убежища или в нём — на 90, на месте', () => {
    expect(act(89, null)).toBeNull();
    expect(act(90, null)).toEqual(SLEEP);
    expect(act(89, home(0))).toBeNull();
    expect(act(90, home(0))).toEqual(SLEEP);
  });
  test('по умолчанию — не дальше 6 клеток; «всегда дома» — пока порог не ниже 60; «где стоит» — никогда', () => {
    expect(act(90, home(7))).toEqual(SLEEP);
    expect(act(79.5, home(7), 'home')).toEqual(go(7));
    expect(act(60, home(20), 'home')).toEqual(go(20));
    expect(act(75, home(21), 'home')).toBeNull();
    expect(act(90, home(21), 'home')).toEqual(SLEEP);
    expect(act(90, home(2), 'here')).toEqual(SLEEP);
  });
  test('последние силы: на 100 — домой не дальше 6 клеток пути, иначе спать на месте', () => {
    expect(act(100, home(6))).toEqual(go(6));
    expect(act(100, home(6, { steps: 8 }))).toEqual(SLEEP); // по прямой 6, в обход — 8
    expect(act(100, home(7), 'home')).toEqual(SLEEP);
    expect(act(100, home(2), 'here')).toEqual(SLEEP);
  });
});

describe('«⚓ Стоять здесь»', () => {
  const w = (over = {}) => ({ fatigue: 0, hpPct: 100, foodSlots: [], inventory: [], here, shelter: null, reactions: {}, work: null, back: null, now: new Date('2026-12-23T12:00:00Z'), ...over });
  test('стоит; устал — спит на месте; мало здоровья — отдыхает', () => {
    expect(decideHold(w())).toEqual({ action: { type: 'wait', minutes: 15 }, back: null });
    expect(decideHold(w({ fatigue: 90 })).action).toEqual(SLEEP);
    expect(decideHold(w({ hpPct: 20 })).action.type).toBe('wait');
  });
  test('нанятый: на смену — и помнит место; норма выполнена — возвращается', () => {
    const work = { q: 3, r: 0, left: 600 };
    expect(decideHold(w({ work }))).toMatchObject({ action: { type: 'move', to: { q: 3, r: 0 } }, back: here });
    const at = { q: 3, r: 0 };
    expect(decideHold(w({ work, here: at, back: here }))).toEqual({ action: { type: 'shift' }, back: here });
    expect(decideHold(w({ work: { ...work, left: 0 }, here: at, back: here }))).toEqual({ action: { type: 'move', to: here }, back: here });
    expect(decideHold(w({ work: { ...work, left: 0 }, back: here }))).toEqual({ action: { type: 'wait', minutes: 15 }, back: null });
  });
});
