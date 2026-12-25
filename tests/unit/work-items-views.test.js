'use strict';

// Read-модели «Дела» и «Вещи» (GDD §13.8): действия с учётом занятости слайма и пути новичка —
// чистые функции, без базы.

const { workActions } = require('../../src/views/workView');
const { itemsActions, itemOf, foodOf, gearBonusOf } = require('../../src/views/itemsView');
const { slimeActions, unlockedFor } = require('../../src/views/slimeView');
const tutorialSim = require('../../src/sim/tutorial');

const now = new Date('2026-12-12T10:00:00Z');
const free = { id: 1, state: 'alive', activity: null, food_slots: [] };
const busy = { ...free, activity: { type: 'gather', resource: 'berries' } };
const resources = [{ resource: 'berries', minutes: 2, inSeason: true, depleted: false }, { resource: 'herbs', minutes: 3, inSeason: false, depleted: false }];

describe('workActions', () => {
  test('свободен — сбор каждого ресурса и сон; убежище на клетке — сон в нём', () => {
    const a = workActions(free, { resources, shelter: { kind: 'hut', here: true } });
    expect(a.map((x) => x.name)).toEqual(['gather', 'gather', 'sleep']);
    expect(a[1]).toMatchObject({ resource: 'herbs', inSeason: false });
    expect(a[2]).toMatchObject({ shelter: true, kind: 'hut', hasShelter: true });
    expect(workActions(free, { resources, shelter: { kind: 'hut', here: false } }).at(-1)).toMatchObject({ shelter: false, hasShelter: true });
    expect(workActions(free, { resources, shelter: null }).at(-1)).toMatchObject({ shelter: false, hasShelter: false, kind: null });
  });

  test('занят — только «Стоп» (как в боте); в бою — четыре хода, погибшему — ничего; в пути — «Стоп»', () => {
    expect(workActions(busy, { resources, shelter: null })).toEqual([{ name: 'stop' }]);
    expect(workActions({ ...free, activity: { type: 'fight' } }, { resources, shelter: null }).map((a) => `${a.name}:${a.action}`))
      .toEqual(['fight_turn:melee', 'fight_turn:ranged', 'fight_turn:block', 'fight_turn:flee']);
    expect(workActions({ ...free, state: 'dead', activity: { type: 'dead' } }, { resources, shelter: null })).toEqual([]);
    expect(workActions({ ...free, activity: { type: 'move' } }, { resources, shelter: null })).toEqual([{ name: 'stop' }]);
  });
});

describe('itemsActions', () => {
  const club = itemOf({ id: 10, type_key: 'club', quantity: 1, quality: 1, durability: 20 });
  const hat = itemOf({ id: 11, type_key: 'reed_hat', quantity: 1, quality: 1, durability: 50, equipped_slot: 'hat' });
  const berries = { id: 12, type_key: 'berries', quantity: 3, quality: 3 };
  const food = foodOf([berries], free, now);
  const recipes = [{ key: 'berry_jam', available: true, output: 'berry_jam', quantity: 1, minutes: 5 }, { key: 'x', available: false }];
  const all = () => true;

  test('свободному и всё открыто: еда, надеть, снять, починка, ремесло', () => {
    const a = itemsActions(free, { inventory: [club], equipped: [hat], food, recipes }, all);
    expect(a.map((x) => x.name)).toEqual(['eat', 'equip', 'unequip', 'equip_best', 'repair', 'craft']);
    expect(a.find((x) => x.name === 'repair')).toMatchObject({ itemId: 10, material: 'wood', cost: 2 });
    expect(a.find((x) => x.name === 'unequip')).toMatchObject({ slot: 'hat', itemId: 11 });
    expect(a.find((x) => x.name === 'craft')).toMatchObject({ recipe: 'berry_jam' });
  });

  test('занят: еда и снаряжение остаются, починка и ремесло — нет; в бою — только еда и «Стоп»; во сне не ест', () => {
    const a = itemsActions(busy, { inventory: [club], equipped: [hat], food, recipes }, all);
    expect(a.map((x) => x.name)).toEqual(['stop', 'eat', 'equip', 'unequip', 'equip_best']);
    // «Снять всё» — когда надето больше одной вещи.
    expect(itemsActions(busy, { inventory: [], equipped: [hat, club], food: [], recipes }, all).map((x) => x.name)).toContain('unequip_all');
    const fight = itemsActions({ ...free, activity: { type: 'fight' } }, { inventory: [club], equipped: [hat], food, recipes }, all);
    expect(fight.map((x) => x.name)).toEqual(['eat']);
    const asleep = { ...free, activity: { type: 'sleep' } };
    expect(foodOf([berries], asleep, now)[0].refusal).toBe('sleeping');
    expect(itemsActions(asleep, { inventory: [], equipped: [], food: foodOf([berries], asleep, now), recipes: [] }, all)).toEqual([{ name: 'stop' }]);
  });

  test('путь новичка: на первом шаге нет ремесла, починки и снаряжения; после пути — всё', () => {
    const fresh = unlockedFor({ tutorial: null });
    const a = itemsActions(free, { inventory: [club], equipped: [hat], food, recipes }, fresh);
    expect(a.map((x) => x.name)).toEqual(['eat']);
    const done = unlockedFor({ tutorial: { skipped: '2026-12-12T00:00:00Z' } });
    expect(itemsActions(free, { inventory: [club], equipped: [hat], food, recipes }, done)).toHaveLength(6);
    // Шаг «освоить навык» открывает ремесло, но не снаряжение (sim/tutorial.js UNLOCK).
    let t = { steps: {} };
    for (const step of ['name', 'gather', 'eat']) t = tutorialSim.complete(t, step, now).tutorial;
    const master = unlockedFor({ tutorial: t });
    expect(itemsActions(free, { inventory: [club], equipped: [hat], food, recipes }, master).map((x) => x.name)).toEqual(['eat', 'craft']);
  });

  test('itemOf: виды, прочность, бонус и план починки; еда — лучшая стопка вида', () => {
    expect(club).toMatchObject({ kind: 'gear', slot: 'weapon', durability: 20, durMax: 40, bonus: { damage: { melee: 3 }, armor: 0, tool: null }, repair: { material: 'wood', cost: 2, skill: 'carpentry' } });
    expect(itemOf({ id: 1, type_key: 'book', quantity: 1, attrs: { skill: 'foraging', milestone: 0, author: 'A' } })).toMatchObject({ kind: 'book', book: { skill: 'foraging', author: 'A' } });
    expect(itemOf({ id: 2, type_key: 'berries', quantity: 3, quality: 2 })).toMatchObject({ kind: 'food', quantity: 3, quality: 2 });
    expect(gearBonusOf('copper_pick')).toMatchObject({ tool: 'mining', gatherSpeed: { mining: 25 }, moveSpeed: 0 });
    expect(itemOf({ id: 3, type_key: 'club', quantity: 1, quality: 3, durability: 20 })).toMatchObject({ durMax: 60, bonus: { damage: { melee: 3.75 } } });
    expect(gearBonusOf('copper_pick', 3)).toMatchObject({ gatherSpeed: { mining: 31 } });
    expect(gearBonusOf('chitin_shoes')).toMatchObject({ moveSpeed: 10 }); // баг: на сайте бонус был пуст
    const best = foodOf([{ id: 1, type_key: 'berries', quality: 2 }, { id: 2, type_key: 'berries', quality: 4 }], free, now);
    expect(best).toEqual([{ itemId: 2, typeKey: 'berries', quality: 4, refusal: null }]);
  });
});

describe('slimeActions', () => {
  test('«Стоп» занятому; бой, ПК и гибель не прерываются', () => {
    const hold = { name: 'hold', on: true }; // «⚓ Стоять здесь» (GDD §3.5.9)
    expect(slimeActions(free)).toEqual([hold]);
    expect(slimeActions({ ...free, hold: true })).toEqual([{ name: 'hold', on: false }]);
    expect(slimeActions(free, () => false)).toEqual([]);
    expect(slimeActions(busy)).toEqual([{ name: 'stop' }, hold]);
    for (const type of ['fight', 'pvp', 'dead']) expect(slimeActions({ ...free, activity: { type } })).toEqual([hold]);
  });
});
