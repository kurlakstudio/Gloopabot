'use strict';

// Перерабатывающие постройки и загрязнение (GDD §3.9.9): чистые правила и числа.

const { BUILDINGS, PROCESSING_KINDS } = require('../../src/constants/buildings');
const { ITEM_TYPES, QUALITY_CAP } = require('../../src/constants/items');
const { JOB_POSTS } = require('../../src/constants/jobs');
const { SKILLS } = require('../../src/constants/skills');
const { RECIPES } = require('../../src/constants/recipes');
const { MONSTERS } = require('../../src/constants/monsters');
const { TERRAINS } = require('../../src/constants/terrain');
const { RESERVE_PER_CELL } = require('../../src/constants/world');
const combat = require('../../src/sim/combat');
const gathering = require('../../src/sim/gathering');
const worldSim = require('../../src/sim/world');
const processing = require('../../src/sim/processing');
const extractionSim = require('../../src/sim/extraction');
const { quarterKind } = require('../../src/services/landService');
const houseService = require('../../src/services/houseService');
const { kindsFor } = require('../../src/views/houseView');
const { guideView } = require('../../src/views/guideView');
const { translate } = require('../../src/locales');

const seq = (...xs) => ({ next: () => { if (!xs.length) throw new Error('лишний бросок'); return xs.shift(); } });

describe('плавильня: числа и правила', () => {
  test('2 медной руды + 1 дерево → слиток; склад — ровно сырьё и продукция', () => {
    expect(PROCESSING_KINDS).toEqual(['smelter', 'potter_workshop']);
    const def = BUILDINGS.smelter;
    expect(def.process).toEqual({ inputs: { copper_ore: 2, wood: 1 }, output: 'copper_ingot' });
    expect(def.pollution).toEqual({ monster: 'soot_imp', radius: 1, share: 0.25 });
    expect(ITEM_TYPES.copper_ingot).toMatchObject({ kind: 'resource' });
  });

  test('гончарная: 2 глины + 1 дерево → керамика, гончар с навыком «Гончарное дело», грязевик', () => {
    const def = BUILDINGS.potter_workshop;
    expect(def.process).toEqual({ inputs: { clay: 2, wood: 1 }, output: 'ceramics' });
    expect(def.pollution).toEqual({ monster: 'mudling', radius: 1, share: 0.25 });
    expect(JOB_POSTS.potter_workshop).toEqual({ post: 'potter', skill: 'pottery', minPractice: 0, process: true });
    expect(ITEM_TYPES.ceramics).toMatchObject({ kind: 'resource' });
    for (const r of Object.values(RECIPES)) expect(Object.keys(r.inputs)).not.toContain('ceramics'); // пока только товар
  });

  test('у каждой переработки: склад — ровно сырьё и продукция, должность с известным навыком, свой монстр без добычи', () => {
    for (const kind of PROCESSING_KINDS) {
      const def = BUILDINGS[kind];
      expect([...def.storage.only].sort()).toEqual([...Object.keys(def.process.inputs), def.process.output].sort());
      expect(def.storage.slots).toBe(def.storage.only.length);
      expect(JOB_POSTS[kind]).toMatchObject({ process: true });
      expect(SKILLS).toHaveProperty(JOB_POSTS[kind].skill);
      expect(MONSTERS[def.pollution.monster]).toMatchObject({ pollution: true, loot: [], where: { terrains: [] } });
      expect(quarterKind(kind)).toBe(false);
      for (const terrain of Object.keys(TERRAINS)) expect(extractionSim.fitsTerrain(kind, terrain)).toBe(true);
    }
    expect(new Set(PROCESSING_KINDS.map((k) => BUILDINGS[k].pollution.monster)).size).toBe(PROCESSING_KINDS.length);
  });

  test('медные вещи — из слитков, не из руды', () => {
    expect(RECIPES.copper_pick.inputs).toEqual({ copper_ingot: 2, wood: 1 });
    expect(RECIPES.copper_axe.inputs).toEqual({ copper_ingot: 2, wood: 2 });
    expect(RECIPES.copper_sword.inputs).toEqual({ copper_ingot: 2 });
  });

  test('любая местность, но не квартал города', () => {
    for (const terrain of Object.keys(TERRAINS)) expect(extractionSim.fitsTerrain('smelter', terrain)).toBe(true);
    expect(quarterKind('smelter')).toBe(false);
    expect(kindsFor({ quarters: null, terrain: 'meadow' }).map((k) => k.kind)).toContain('smelter');
  });

  test('уничтоженный ресурс: добывающую постройку под него не предлагаем', () => {
    const kinds = kindsFor({ quarters: null, terrain: 'hill', spoiled: ['stone'] }).map((k) => k.kind);
    expect(kinds).not.toContain('quarry');
    expect(kinds).toContain('copper_mine');
  });

  test('склад: свои виды — массивом; добывающая — один; усадьба — для всего', () => {
    expect(houseService.storageOnly({ kind: 'smelter' })).toEqual(['wood', 'copper_ore', 'copper_ingot']);
    expect(houseService.storageOnly({ kind: 'quarry' })).toEqual(['stone']);
    expect(houseService.storageOnly({ kind: 'manor' })).toBeNull();
    expect(houseService.storageFits({ kind: 'smelter' }, 'wood')).toBe(true);
    expect(houseService.storageFits({ kind: 'smelter' }, 'stone')).toBe(false);
    expect(houseService.storageFits({ kind: 'manor' }, 'stone')).toBe(true);
  });

  test('попытка: шанс как у добычи, переутомление снижает; качество не выше потолка ремесла', () => {
    const p = gathering.successChance(0);
    expect(processing.rollProcessing(seq(p), 0)).toEqual({ success: false, quality: null });
    expect(processing.rollProcessing({ next: () => p - 0.01 }, 0).success).toBe(true);
    expect(processing.rollProcessing(seq(p - 0.01), 0, 0.5).success).toBe(false);
    for (const x of [0, 0.3, 0.69]) expect(processing.rollProcessing({ next: () => x }, 100).quality).toBeLessThanOrEqual(QUALITY_CAP);
  });
});

describe('уничтоженный ресурс клетки', () => {
  test('его больше не добыть, остальные — можно', () => {
    expect(gathering.gatherablesAt('hill')).toEqual(['stone', 'copper_ore']);
    expect(gathering.gatherablesAt('hill', { spoiled: ['stone'] })).toEqual(['copper_ore']);
    expect(gathering.gatherablesAt('hill', { spoiled: [] })).toEqual(['stone', 'copper_ore']);
  });

  test('выбор случайный из живых; губить нечего — null', () => {
    expect(processing.pickSpoiled(() => 0, 'hill')).toBe('stone');
    expect(processing.pickSpoiled(() => 0.999, 'hill')).toBe('copper_ore');
    expect(processing.pickSpoiled(() => 0, 'hill', ['stone'])).toBe('copper_ore');
    expect(processing.pickSpoiled(() => 0, 'hill', ['stone', 'copper_ore'])).toBeNull();
  });

  test('запас территории меньше на норму клетки, не ниже нуля; ×2 — после вычета', () => {
    const n = RESERVE_PER_CELL.stone;
    expect(worldSim.reserveMax('stone', { hill: 3 })).toBe(3 * n);
    expect(worldSim.reserveMax('stone', { hill: 3, spoiled: { stone: 1 } })).toBe(2 * n);
    expect(worldSim.reserveMax('copper_ore', { hill: 3, spoiled: { stone: 1 } })).toBe(3 * RESERVE_PER_CELL.copper_ore);
    expect(worldSim.reserveMax('stone', { hill: 1, spoiled: { stone: 1 } })).toBe(0);
    expect(worldSim.reserveMax('stone', { hill: 3, spoiled: { stone: 1 } }, true)).toBe(2 * worldSim.reserveMax('stone', { hill: 2 }));
  });
});

describe('загрязнение', () => {
  const meadow = { terrain: 'meadow', isStarterZone: false, regionKey: 'x' };

  test('копотник: без добычи и не дичь', () => {
    expect(combat.isPollution('soot_imp')).toBe(true);
    expect(combat.isPollution('slug_beetle')).toBe(false);
    expect(MONSTERS.soot_imp).toMatchObject({ loot: [], where: { terrains: [] } });
    expect(combat.rollLoot({ next: () => 0 }, 'soot_imp')).toEqual([]);
  });

  test('доля встреч — копотник, остальное — дичь; без загрязнения лишнего броска нет', () => {
    const pool = ['slug_beetle'];
    expect(combat.pickMonster(seq(0.24, 0), pool, { soot_imp: 0.25 })).toBe('soot_imp');
    expect(combat.pickMonster(seq(0.25, 0), pool, { soot_imp: 0.25 })).toBe('slug_beetle');
    expect(combat.pickMonster(seq(0), pool)).toBe('slug_beetle');
    expect(combat.pickMonster(seq(0), pool, {})).toBe('slug_beetle');
  });

  test('две постройки рядом: доли складываются по монстрам; больше 100 % — пропорционально, дичи нет', () => {
    const pool = ['slug_beetle'];
    const both = { soot_imp: 0.25, mudling: 0.25 };
    expect(combat.pickMonster(seq(0.24), pool, both)).toBe('mudling');
    expect(combat.pickMonster(seq(0.49), pool, both)).toBe('soot_imp');
    expect(combat.pickMonster(seq(0.5, 0), pool, both)).toBe('slug_beetle');
    const over = { soot_imp: 0.5, mudling: 1.5 };
    expect(combat.pickMonster(seq(0.74), pool, over)).toBe('mudling');
    expect(combat.pickMonster(seq(0.76), pool, over)).toBe('soot_imp');
    expect(combat.pickMonster(seq(0.999), pool, over)).toBe('soot_imp');
  });

  test('показ: копотник — рядом с дичью; где дичи нет, его тоже нет', () => {
    const game = combat.monstersAt(meadow);
    expect(game.length).toBeGreaterThan(0);
    expect(game).not.toContain('soot_imp');
    expect(combat.monstersAt({ ...meadow, pollution: { soot_imp: 0.25, mudling: 0.25 } })).toEqual([...game, 'mudling', 'soot_imp']);
    expect(combat.monstersAt({ ...meadow, pollution: {} })).toEqual(game);
    expect(combat.monstersAt({ ...meadow, town: true, pollution: { soot_imp: 0.25 } })).toEqual([]);
  });

  test('справочник и тексты — на обоих языках', () => {
    for (const lang of ['ru', 'en']) {
      const t = (k, p) => translate(lang, k, p);
      for (const key of ['building.smelter', 'building.desc_smelter', 'item.copper_ingot', 'monster.soot_imp', 'job.post_founder', 'job.duty_founder',
        'building.potter_workshop', 'building.desc_potter_workshop', 'item.ceramics', 'monster.mudling', 'skill.pottery', 'job.post_potter', 'job.duty_potter',
        'job.line_misfired', 'job.line_no_raw', 'land.error_spoiled', 'build.done_spoiled', 'building.pollution']) expect(t(key)).not.toBe(key);
      const beasts = JSON.stringify(guideView(lang));
      for (const m of ['monster.soot_imp', 'monster.mudling']) expect(beasts).toContain(t(m));
    }
  });
});
