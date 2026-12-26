// Характер «Грибной плутала» (GDD §3.5.7, решение владельца 2026-12-26): решение — чистая функция.

const { decide } = require('../../src/sim/autoplay');
const { TEMPERAMENTS } = require('../../src/constants/autoplay');
const { FOODS } = require('../../src/constants/items');
const { AFK } = require('../../src/constants/afk');
const needs = require('../../src/sim/needs');
const digest = require('../../src/sim/digest');
const { diaryEntry, diaryText } = require('../../src/sim/diary');
const { translate } = require('../../src/locales');

const NOW = new Date('2026-12-26T12:00:00Z');
const at = (min) => new Date(NOW.getTime() + min * 60000);
const slot = (food, extra = {}) => ({ food, quality: 3, eaten_at: NOW.toISOString(), ...extra });
const mushrooms = (id, quality = 1) => ({ id, type_key: 'mushrooms', quantity: 5, quality });
const w = (over = {}) => ({
  fatigue: 0, hpPct: 100, foodSlots: [], inventory: [], counts: {}, gatherHere: [], gatherAll: [], steps: [{ q: 1, r: 0 }],
  shelter: null, here: { q: 0, r: 0 }, reactions: undefined, now: NOW, nextWanderAt: null, rng: { next: () => 0 }, ...over
});
const act = (over) => decide('rambler', w(over)).action;

describe('Грибной плутала', () => {
  test('гриб в сумке — ест сырым, следующий — через 30 мин', () => {
    const d = decide('rambler', w({ inventory: [mushrooms(7)] }));
    expect(d.action).toEqual({ type: 'eat_raw', itemId: 7 });
    expect(d.nextSnackAt).toEqual(at(TEMPERAMENTS.rambler.snackMinutes));
    expect(act({ inventory: [mushrooms(7)], nextSnackAt: at(1), gatherHere: ['mushrooms'] }).type).toBe('gather');
    expect(act({ inventory: [mushrooms(7)], nextSnackAt: at(-1) }).type).toBe('eat_raw');
  });

  test('не ест сырым: идут видения, слоты заняты, реакция «Несвежая еда»; первым — худший гриб', () => {
    const inventory = [mushrooms(7, 3), mushrooms(8, 1)];
    expect(act({ inventory }).itemId).toBe(8);
    expect(act({ inventory, foodSlots: [slot('mushrooms', { poison: 'visions' })] }).type).not.toBe('eat_raw');
    expect(act({ inventory, foodSlots: ['berries', 'fried_fish', 'flatbread'].map((f) => slot(f)) }).type).not.toBe('eat_raw');
    expect(act({ inventory, reactions: { badFood: { action: 'no_poor' } } }).itemId).toBe(7);
    expect(act({ inventory: [mushrooms(8, 1)], reactions: { badFood: { action: 'no_poor' } } }).type).not.toBe('eat_raw');
  });

  test('ищет грибы: на клетке — собирает, рядом — идёт к ним, нет нигде — бродит', () => {
    expect(act({ gatherHere: ['wood', 'mushrooms'] })).toEqual({ type: 'gather', resource: 'mushrooms' });
    expect(act({ gatherHere: ['wood'], mushroomTarget: { q: 4, r: 1 } })).toEqual({ type: 'move', to: { q: 4, r: 1 } });
    expect(decide('rambler', w())).toMatchObject({ action: { type: 'move', to: { q: 1, r: 0 } }, wander: true });
  });

  test('заплутал — уходит не туда раньше грибов, но сон, здоровье, зов, работа и указ — выше', () => {
    const stray = { strayTarget: { q: 3, r: 0 }, gatherHere: ['mushrooms'] };
    expect(decide('rambler', w(stray))).toMatchObject({ action: { type: 'move', to: { q: 3, r: 0 } }, strayed: true });
    for (const [over, type] of [
      [{ fatigue: AFK.sleepAtFatigue }, 'sleep'],
      [{ hpPct: 10 }, 'wait'],
      [{ work: { left: 5, q: 0, r: 0 } }, 'shift'],
      [{ decree: { action: { type: 'gather', resource: 'wood' } } }, 'gather']
    ]) {
      const d = decide('rambler', w({ ...stray, ...over }));
      expect(d.action.type).toBe(type);
      expect(d.strayed).toBeUndefined();
    }
  });

  test('регрессия: сырые грибы остаются ресурсом, а не едой; шанс обычного отравления прежний', () => {
    expect(FOODS.mushrooms).toBeUndefined();
    expect(needs.eatRefusal([], 'mushrooms', NOW)).toBe('not_food');
    expect(needs.poisonChance(1, 0, 'berries')).toBeCloseTo(0.2);
    expect(needs.poisonChance(1, 500, 'berries')).toBeCloseTo(0.1);
    expect(needs.healthFactor(100000)).toBe(0.25);
    // Другие характеры сырое не едят.
    for (const k of Object.keys(TEMPERAMENTS).filter((x) => x !== 'rambler')) {
      expect(decide(k, w({ inventory: [mushrooms(7)], counts: { mushrooms: 1 } })).action.type).not.toBe('eat_raw');
    }
  });

  test('слот видений от сырого гриба не ломает расчёты сытости', () => {
    const slots = needs.eat([slot('berries')], 'mushrooms', NOW, 1, 'visions');
    expect(needs.activeSlots(slots, NOW)).toHaveLength(2);
    expect(needs.poisonedBy(slots, 'mushrooms', NOW)).toBe(true);
    expect(needs.maxStats(slots, NOW)).toEqual(needs.maxStats([slot('berries')], NOW));
    expect(needs.activePoisons(slots, NOW)[0]).toMatchObject({ staminaZero: true });
    expect(needs.poisonedBy(slots, 'mushrooms', at(60))).toBe(false);
  });

  test.each(['ru', 'en'])('журнал, сводка и последние дела (%s): тексты есть, видения — в отравлениях', (lang) => {
    const t = (k, p) => translate(lang, k, p);
    for (const type of ['raw', 'visions', 'strayed']) {
      const e = { type: `autoplay.${type}`, params: { item: 'mushrooms', q: 1, r: 2 } };
      expect(digest.templateKey(e)).toBe(`autoplay_${type}`);
      const jokes = translate(lang, `journal.autoplay_${type}`);
      expect(new Set(jokes).size).toBe(jokes.length);
      expect(jokes.length).toBeGreaterThanOrEqual(30);
      const line = diaryText(t, diaryEntry(e));
      expect(line).not.toMatch(/\{\{|diary\./);
    }
    const { text } = digest.buildDigest({
      t, variants: (k) => translate(lang, `journal.${k}`), skillsNow: {}, skillsBefore: {}, since: at(-60), now: NOW, offsetMin: 0, random: () => 0,
      slimes: [{ id: 1, name: 'Буль', temperament: 'rambler' }],
      entries: [{ slime_id: 1, type: 'autoplay.visions', params: { item: 'mushrooms', poison: 'visions' } }]
    });
    expect(text).toContain(translate(lang, 'temperament.rambler'));
    expect(text).toContain(translate(lang, 'digest.autoplay_rambler'));
    expect(text).toContain(translate(lang, 'poison.visions'));
  });
});
