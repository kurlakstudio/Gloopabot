'use strict';

// Замок, цитадель, дворец и выкуп земли (GDD §3.9.3a) — чистые правила и тексты.

const { BUILDINGS } = require('../../src/constants/buildings');
const { SEAT_KIND, SEAT_TITLE, BUYOUT } = require('../../src/constants/seats');
const { RECIPES } = require('../../src/constants/recipes');
const buildingSim = require('../../src/sim/building');
const { dayKey, nextDayAt } = require('../../src/services/seatService');
const { buildingAssets } = require('../../src/services/mapScene');
const { buildingActions } = require('../../src/views/houseView');
const { realmActions } = require('../../src/views/realmView');
const { buildingLines, offLines } = require('../../src/views/guideView');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const manor = (level, extra = {}) => ({ id: 1, kind: 'manor', status: 'active', state: level ? { level } : {}, ...extra });

describe('ступени усадьбы', () => {
  test('вид, прочность и цена ступеней', () => {
    expect(SEAT_KIND).toEqual({ 2: 'castle', 3: 'citadel', 4: 'royal_palace' });
    expect(SEAT_TITLE).toEqual({ 2: 'county', 3: 'duchy', 4: 'kingdom' });
    expect([null, 2, 3, 4].map((l) => buildingSim.shownKind(manor(l)))).toEqual(['manor', 'castle', 'citadel', 'royal_palace']);
    expect([2, 3, 4].map((l) => buildingSim.maxDurability(manor(l)))).toEqual([1000, 2000, 4000]);
    expect(buildingSim.maxDurability(manor())).toBe(BUILDINGS.manor.durability);
    expect(BUILDINGS.castle.cost).toEqual({ stone: 150, wood: 100, clay: 50 });
  });

  test('регрессия: у ратуши и прочих построек ступень вида не меняет', () => {
    expect(buildingSim.shownKind({ kind: 'town_hall', state: { level: 3 } })).toBe('town_hall');
    expect(buildingSim.shownKind({ kind: 'hut' })).toBe('hut');
    expect(buildingSim.maxDurability({ kind: 'smithy' })).toBe(BUILDINGS.smithy.durability);
  });

  test('на карте — картинка ступени, руины — свои, стройка улучшения не рисуется', () => {
    expect(buildingAssets(manor()).asset).toBe('buildings/manor');
    expect(buildingAssets(manor(3)).asset).toBe('buildings/citadel');
    expect(buildingAssets(manor(4, { status: 'abandoned' })).asset).toBe('buildings/ruins/royal_palace');
    expect(buildingAssets({ kind: 'castle', status: 'site', upgrade_of: 1 })).toBeNull();
  });
});

describe('день выкупа — сутки МСК', () => {
  test('граница в 00:00 МСК', () => {
    expect(dayKey(new Date('2026-12-26T20:59:59Z'))).toBe('2026-12-26');
    expect(dayKey(new Date('2026-12-26T21:00:00Z'))).toBe('2026-12-27');
    expect(nextDayAt(new Date('2026-12-26T12:00:00Z')).toISOString()).toBe('2026-12-26T21:00:00.000Z');
    expect(nextDayAt(new Date('2026-12-26T21:00:00Z')).toISOString()).toBe('2026-12-27T21:00:00.000Z');
    expect(BUYOUT).toEqual({ coin: 'coin_copper', price: 100 }); // срока закрепления у выкупа нет (GDD §3.9.3a)
  });
});

describe('кнопки сайта', () => {
  const all = () => true;
  const names = (a) => a.map((x) => x.name);
  const slime = { id: 1, state: 'idle', activity: null };

  test('перестройка: на месте и без препятствий', () => {
    const m = (seat, here = true) => ({ id: 7, kind: 'manor', status: 'active', own: true, here, seat, actions: [] });
    const act = (x) => { try { return names(buildingActions(slime, x, all)); } catch (e) { return e; } };
    const ok = act(m({ kind: 'castle', title: 'county', blocked: null }));
    expect(ok).toContain('seat_upgrade');
    expect(act(m({ kind: 'castle', title: 'county', blocked: 'need_title' }))).not.toContain('seat_upgrade');
    expect(act(m({ kind: 'castle', title: 'county', blocked: null }, false))).not.toContain('seat_upgrade');
    expect(act(m(null))).not.toContain('seat_upgrade');
  });

  test('выкуп: только с правом, раз в день и с деньгами', () => {
    const buyout = { seat: { id: 1, kind: 'castle', status: 'active' }, active: true, nextAt: null, price: 100, have: 100, lands: [{ id: 5 }, { id: 6 }] };
    const buy = (b) => realmActions({ ...slime }, { realm: { hasRealm: true, hasTitle: true, vassals: [], allies: [], pending: [], titles: [], taxRates: [], buyout: b } }, all).filter((x) => x.name === 'land_buy');
    expect(buy(buyout)).toEqual([{ name: 'land_buy', id: 5 }, { name: 'land_buy', id: 6 }]);
    for (const no of [null, { ...buyout, active: false }, { ...buyout, nextAt: '2026-12-26T21:00:00Z' }, { ...buyout, have: 99 }]) expect(buy(no)).toEqual([]);
  });
});

describe('тексты', () => {
  const codes = ['no_manor', 'not_owner', 'not_here', 'max', 'upgrading', 'other_seat', 'need_title', 'no_seat', 'bought_today', 'not_available', 'no_money'];
  test.each([['ru', ru], ['en', en]])('%s: отказы, названия, летопись', (_, d) => {
    for (const c of codes) expect(d.seat[`error_${c}`]).toBeTruthy();
    for (const k of Object.values(SEAT_KIND)) expect(d.building[k] && d.building[`desc_${k}`]).toBeTruthy();
    for (const k of Object.values(SEAT_TITLE)) expect(d.seat[`title_${k}`]).toBeTruthy();
    expect(d.feed.land_bought).toContain('{{territory}}');
    expect(new Set(d.feed_joke.land_bought).size).toBe(33);
  });

  test('справочник: улучшения усадьбы — своей строкой, ратуши — по-прежнему нет', () => {
    const out = buildingLines((k, p) => (p?.list ? `${k}|${p.list}` : k), () => true);
    const text = [out].flat().join('\n');
    expect(text).toContain('guide.b_seats|building.castle');
    expect(text).not.toContain('guide.b_upgrades');
    expect(offLines((k) => k)).not.toContain('building.castle');
  });
});

test('блюда трактира готовят только на клетке трактира (GDD §3.9.9)', () => {
  const only = Object.keys(RECIPES).filter((k) => RECIPES[k].station === 'eatery').sort();
  expect(only).toEqual(['berry_pie', 'bread', 'cheese', 'chicken_soup', 'fried_eggs', 'herbal_tea', 'meat_pie', 'primitive_beer', 'stew', 'vital_juice']);
  expect(BUILDINGS.eatery.station).toBe('eatery');
  for (const k of ['fried_meat', 'fried_fish', 'flatbread', 'baked_mushrooms', 'berry_mix', 'sugar']) expect(RECIPES[k].station).toBeUndefined();
});
