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

  test('одна порция на блюдо: лепёшка в слоте или в сумке — не готовит и не копит злаки, ищет другое', () => {
    const slot = [{ food: 'flatbread', quality: 3, eaten_at: NOW.toISOString() }];
    // Лепёшка уже съедена: злаков хватает, но вторую не печёт; злаки не собирает — идёт за другим.
    expect(decideGlutton(w({ foodSlots: slot, counts: { wild_grain: 3 } })).action.type).toBe('move');
    expect(decideGlutton(w({ foodSlots: slot, gatherHere: ['wild_grain'] })).action.type).toBe('move');
    expect(decideGlutton(w({ foodSlots: slot, gatherHere: ['wild_grain', 'berries'] })).action).toEqual({ type: 'gather', resource: 'berries' });
    // Лепёшка лежит в сумке (её съест, когда слот освободится) — ещё одну не печёт.
    expect(decideGlutton(w({ foodSlots: slot, counts: { wild_grain: 3, flatbread: 1 } })).action.type).toBe('move');
    // Лепёшки нет нигде — печёт одну.
    expect(decideGlutton(w({ counts: { wild_grain: 3 } })).action).toEqual({ type: 'craft', recipe: 'flatbread' });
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

describe('характеры второй волны (GDD §3.5.7)', () => {
  const { decide, DECIDERS } = require('../../src/sim/autoplay');
  const { TEMPERAMENT_KEYS } = require('../../src/constants/autoplay');
  const full = w({ foodSlots: fed });

  test('у каждого характера — своё решение', () => {
    expect(Object.keys(DECIDERS).sort()).toEqual([...TEMPERAMENT_KEYS].sort());
  });

  test('Соня: спит и без усталости, после сна — шаг', () => {
    expect(decide('sleepy', full)).toMatchObject({ action: { type: 'nap' }, lastNap: true });
    expect(decide('sleepy', { ...full, lastNap: true })).toMatchObject({ action: { type: 'move' }, lastNap: false });
  });

  test('Хомяк: тащит всё подряд до ×2 грузоподъёмности, потом бродит', () => {
    expect(decide('hamster', { ...full, gatherAll: ['stone'], loadRatio: 1.5 }).action).toEqual({ type: 'gather', resource: 'stone', overfill: true });
    expect(decide('hamster', { ...full, gatherAll: ['stone'], loadRatio: 2 }).action.type).toBe('move');
  });

  test('Рыбак: рыба здесь — рыбачит; нет — идёт к воде', () => {
    expect(decide('fisher', { ...full, gatherHere: ['fish'] }).action).toEqual({ type: 'gather', resource: 'fish' });
    expect(decide('fisher', { ...full, fishTarget: { q: 3, r: 0 } }).action).toEqual({ type: 'move', to: { q: 3, r: 0 } });
  });

  test('Задира: звери — охота, нет — пень; со здоровьем < 60 % не лезет', () => {
    expect(decide('brawler', { ...full, monstersHere: true }).action).toEqual({ type: 'hunt' });
    expect(decide('brawler', full).action).toEqual({ type: 'stump' });
    expect(decide('brawler', { ...full, hpPct: 50 }).action.type).not.toBe('stump');
  });

  test('Изобретатель: есть из чего — «опыт» в котелке', () => {
    expect(decide('inventor', { ...full, counts: { mushrooms: 2 } }).action).toEqual({ type: 'craft', recipe: 'baked_mushrooms', tinker: true });
  });

  test('Менестрель: слушатель рядом — поёт; далеко — идёт; никого — пню; петь рано — бродит', () => {
    expect(decide('minstrel', { ...full, canSing: true, audience: { q: 0, r: 0, slimeId: 5, here: true } }).action).toEqual({ type: 'sing', slimeId: 5 });
    expect(decide('minstrel', { ...full, canSing: true, audience: { q: 2, r: 0, slimeId: 5, here: false } }).action.type).toBe('move');
    expect(decide('minstrel', { ...full, canSing: true, audience: null }).action).toEqual({ type: 'sing_stump' });
    expect(decide('minstrel', { ...full, canSing: false }).action.type).toBe('move');
  });

  test('Обжора без еды ест хлам «со вкусом еды» (и отравится), другие — нет', () => {
    const junk = w({ inventory: [{ id: 9, type_key: 'seaweed', quantity: 1, quality: 1 }] });
    expect(decide('glutton', junk).action).toEqual({ type: 'eat', itemId: 9 });
    expect(decide('tourist', junk).action.type).not.toBe('eat');
  });

  test('Трусливый охотник: звери и есть дух — нападает; час после — не лезет; зверей нет — ищет', () => {
    const atk = decide('coward', { ...full, monstersHere: true });
    expect(atk.action).toEqual({ type: 'hunt', tactic: 'coward' });
    expect(new Date(atk.braveAt) - NOW).toBe(60 * 60000);
    const scared = decide('coward', { ...full, monstersHere: true, braveAt: new Date(NOW.getTime() + 30 * 60000) });
    expect(scared.action.type).not.toBe('hunt');
    expect(decide('coward', { ...full, monstersHere: true, braveAt: new Date(NOW.getTime() - 1) }).action.type).toBe('hunt');
    expect(decide('coward', full)).toMatchObject({ action: { type: 'move' }, wander: true });
  });
});


describe('самоиграйка на работе (GDD §3.14.6)', () => {
  const { decide } = require('../../src/sim/autoplay');
  const work = { q: 2, r: 0, left: 240, kind: 'smithy' };
  test('нанят, норма не выполнена — к постройке и на смену, до характера', () => {
    expect(decide('brawler', w({ foodSlots: fed, work }))).toMatchObject({ action: { type: 'move', to: { q: 2, r: 0 }, toWork: true }, work: true });
    expect(decide('sleepy', w({ foodSlots: fed, work, here: { q: 2, r: 0 } }))).toMatchObject({ action: { type: 'shift' }, work: true });
  });

  test('сон и еда — раньше смены; норма выполнена — по характеру', () => {
    expect(decide('glutton', w({ work, fatigue: AFK.sleepAtFatigue })).action).toEqual({ type: 'sleep' });
    expect(decide('glutton', w({ work, inventory: [{ id: 3, type_key: 'berries', quantity: 1, quality: 3 }] })).action).toEqual({ type: 'eat', itemId: 3 });
    expect(decide('brawler', w({ foodSlots: fed, work: { ...work, left: 0 } })).action.type).toBe('stump');
  });
});
