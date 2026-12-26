'use strict';

// Пожелание игрока 2026-12-12: «🧠 В АФК ·» перед строкой занятия (GDD §8.2);
// оловянной руды в Междуречье нет (GDD §15), меч — медный, из 4 медной руды.

const { activityLine } = require('../../src/handlers/screens');
const { translate } = require('../../src/locales');
const { GATHERABLES } = require('../../src/constants/gathering');
const { ITEM_TYPES: ITEMS } = require('../../src/constants/items');
const { RECIPES } = require('../../src/constants/recipes');
const { RESERVE_PER_CELL, RAID_BOSS_OF } = require('../../src/constants/world');
const gathering = require('../../src/sim/gathering');
const { GEAR } = require('../../src/constants/equipment');
const { KNOWLEDGE } = require('../../src/constants/science');

const ctx = (lang) => ({ lang, t: (k, p) => translate(lang, k, p) });
const gather = { type: 'gather', resource: 'herbs', started_at: new Date().toISOString(), minutes: 3 };

describe('метка АФК в строке занятия (GDD §8.2)', () => {
  test('АФК включён — «🧠 В АФК · 🧺 Собирает…» в рамке', async () => {
    const line = await activityLine(null, ctx('ru'), { afk: true, activity: gather, fatigue: 0 }, {});
    expect(line).toMatch(/^<blockquote><b>🧠 В АФК · .*Травы/);
    const en = await activityLine(null, ctx('en'), { afk: true, activity: gather, fatigue: 0 }, {});
    expect(en).toContain('🧠 In AFK · ');
  });

  test('АФК включён, слайм стоит — метка тоже, без рамки', async () => {
    const line = await activityLine(null, ctx('ru'), { afk: true, activity: null, fatigue: 0 }, {});
    expect(line).toBe(`🧠 В АФК · ${translate('ru', 'slime.idle')}`);
  });

  test('регрессия: без АФК строка прежняя; самоиграйка — с подсказкой и без метки', async () => {
    const plain = await activityLine(null, ctx('ru'), { afk: false, activity: gather, fatigue: 0 }, {});
    expect(plain).not.toContain('АФК');
    expect(plain).toMatch(/^<blockquote><b>.*Травы.*<\/b><\/blockquote>$/);
    const auto = await activityLine(null, ctx('ru'), { afk: false, autoplay_since: new Date(), activity: gather, fatigue: 0 }, {});
    expect(auto).toContain('🌀 Это самоиграйка');
    expect(auto).not.toContain('🧠 В АФК');
    expect(await activityLine(null, ctx('ru'), { afk: false, activity: null, fatigue: 0 }, {})).toBe(translate('ru', 'slime.idle'));
  });
});

describe('оловянной руды нет (GDD §15)', () => {
  test('не добывается, нет запаса, босса и предмета', () => {
    expect(GATHERABLES.tin_ore).toBeUndefined();
    expect(ITEMS.tin_ore).toBeUndefined();
    expect(RESERVE_PER_CELL.tin_ore).toBeUndefined();
    expect(RAID_BOSS_OF.tin_ore).toBeUndefined();
    expect(gathering.gatherablesAt('hill')).toEqual(['stone', 'copper_ore']);
    expect(gathering.gatherablesAt('foothill')).toEqual(['stone', 'copper_ore']);
  });

  test('ни один рецепт не просит олово; бронзового меча нет — медный меч из 2 медных слитков по «Медному литью»', () => {
    for (const r of Object.values(RECIPES)) expect(Object.keys(r.inputs)).not.toContain('tin_ore');
    expect(RECIPES.bronze_sword).toBeUndefined();
    expect(ITEMS.bronze_sword).toBeUndefined();
    expect(RECIPES.copper_sword).toMatchObject({ skill: 'smithing', minutes: 30, inputs: { copper_ingot: 2 }, output: 'copper_sword', knowledge: 'copper_casting' });
    expect(GEAR.copper_sword).toEqual({ slot: 'weapon', durability: 120, damage: { melee: 6 }, repair: { material: 'coin_copper', full: 15, skill: 'smithing' } });
    expect(KNOWLEDGE.copper_casting).toEqual({ branch: 'craft', tier: 1 });
    expect(KNOWLEDGE.bronze_casting).toBeUndefined();
    expect(translate('ru', 'item.copper_sword')).toBe('🗡️ Медный меч');
    expect(translate('ru', 'science.k_copper_casting')).toBe('🔔 Медное литьё');
  });
});
