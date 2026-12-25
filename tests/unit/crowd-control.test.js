// Массовое управление слаймами: «Поесть со склада» (GDD §3.5.3), колокол (§3.5.11), отметки выбора.

const behavior = require('../../src/sim/behavior');
const autoplay = require('../../src/sim/autoplay');
const bell = require('../../src/sim/bell');
const mask = require('../../src/utils/pick-mask');
const { validateStep, STORE_FOODS } = require('../../src/sim/behaviorSteps');
const { BELL } = require('../../src/constants/bell');
const { DECREES } = require('../../src/constants/decrees');

const NOW = new Date('2026-12-25T12:00:00Z');
const at = (min) => new Date(NOW.getTime() + min * 60000);
const fed = ['berries', 'fried_fish', 'baked_mushrooms'].map((food) => ({ food, eaten_at: NOW.toISOString() }));
const step = (over) => ({ type: 'eat_store', food: 'any', minQuality: 1, slots: 3, ...over });
const world = (s, over = {}) => ({
  behavior: { scenarios: [{ id: 's1', name: 'Т', enabled: true, steps: [s], refine: {} }] }, afkState: null, hpPct: 100, fatigue: 0,
  foodSlots: [], q: 0, r: 0, cell: { terrain: 'meadow' }, inventory: [], counts: {}, equipped: [], mastered: new Set(), targets: {}, now: NOW,
  here: { storage: { id: 1, counts: {}, foods: [
    { id: 1, type_key: 'berries', quality: 1, quantity: 5 }, { id: 2, type_key: 'fried_fish', quality: 3, quantity: 5 }] } }, ...over
});
const act = (s, over) => behavior.decide(world(s, over)).action;

describe('шаг «Поесть со склада»', () => {
  test('любая еда: лучшая первой, вид уже в слоте — другая; слоты заняты — шаг сделан', () => {
    expect(act(step())).toEqual({ type: 'eat_store', itemId: 2 });
    expect(act(step(), { foodSlots: [fed[1]] })).toEqual({ type: 'eat_store', itemId: 1 });
    expect(act(step({ slots: 1 }), { foodSlots: [fed[1]] }).type).toBe('wait');
    expect(act(step(), { foodSlots: fed }).type).toBe('wait');
  });
  test('вид и качество; хуже выбранного не ест; склада здесь нет — не ест', () => {
    expect(act(step({ food: 'berries', slots: 1 }))).toEqual({ type: 'eat_store', itemId: 1 });
    expect(act(step({ food: 'berries', minQuality: 2, slots: 1 })).type).toBe('wait');
    expect(act(step(), { here: {} }).type).toBe('wait');
  });
  test('проверка шага: значения из списков', () => {
    expect(validateStep(step())).toEqual(step());
    expect(validateStep(step({ food: STORE_FOODS[0], slots: 3 })).slots).toBe(1);
    for (const bad of [{ food: 'wood' }, { minQuality: 9 }, { slots: 0 }]) expect(() => validateStep(step(bad))).toThrow();
  });
});

describe('колокол', () => {
  const called = { bell_until: at(60), bell_wait_until: null, bell_q: 2, bell_r: 0 };
  test('зов: идёт, на месте ждёт, срок вышел — свободен', () => {
    const call = bell.callOf(called, NOW);
    expect(bell.callAction(call, { q: 0, r: 0 }, NOW).action).toEqual({ type: 'move', to: { q: 2, r: 0 } });
    expect(bell.callAction(call, { q: 2, r: 0 }, NOW)).toMatchObject({ action: { type: 'wait' }, arrived: true });
    expect(bell.callOf({ ...called, bell_wait_until: at(-1) }, NOW)).toBeNull();
    expect(bell.callOf(called, at(61))).toBeNull();
  });
  test('кто не идёт; раз в 12 часов', () => {
    expect(bell.refusal({ state: 'dead' })).toBe('dead');
    expect(bell.refusal({ hold: true })).toBe('hold');
    expect(bell.refusal({ activity: { type: 'gather' } })).toBe('busy');
    expect(bell.refusal({ activity: { type: 'gather' }, afk: true })).toBeNull();
    expect(bell.readyAt(NOW, at(60))).toEqual(at(BELL.cooldownHours * 60));
    expect(bell.readyAt(NOW, at(BELL.cooldownHours * 60))).toBeNull();
  });
  test('выше сценария и характера, но ниже сна', () => {
    const call = bell.callOf(called, NOW);
    expect(behavior.decide(world(step(), { foodSlots: fed, call }))).toMatchObject({ bell: true, action: { type: 'move', to: { q: 2, r: 0 } } });
    expect(behavior.decide(world(step(), { foodSlots: fed, call, fatigue: 100 })).action.type).toBe('sleep');
    const w = { call, fatigue: 0, hpPct: 100, foodSlots: fed, inventory: [], counts: {}, here: { q: 0, r: 0 }, shelter: null, now: NOW, gatherHere: [], steps: [], rng: { next: () => 0 } };
    expect(autoplay.decide('glutton', w)).toMatchObject({ bell: true, action: { type: 'move', to: { q: 2, r: 0 } } });
  });
});

test('цены владельца 2026-12-25 (GDD §4.2)', () => {
  expect(DECREES.cost).toEqual({ coin: 'coin_copper', issue: 10, upkeep: 5, upkeepHours: 24 });
  expect(BELL.cost).toEqual({ coin: 'coin_copper', amount: 5 });
});

test('отметки: туда-обратно, 20 слаймов влезают в кнопку', () => {
  const ids = Array.from({ length: 20 }, (_, i) => 1000 + i);
  expect(mask.decode(ids, mask.encode(ids, [1000, 1019]))).toEqual([1000, 1019]);
  expect(mask.decode(ids, mask.toggle(ids, mask.encode(ids, ids), 1005))).not.toContain(1005);
  expect(mask.decode(ids, '0')).toEqual([]);
  expect(`bl:p:w1234567890:${mask.encode(ids, ids)}`.length).toBeLessThanOrEqual(64);
});
