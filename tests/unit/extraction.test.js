// Добывающие постройки и смотритель усадьбы (GDD §3.9.4, §3.14.3): чистые правила и константы.

const extraction = require('../../src/sim/extraction');
const worldSim = require('../../src/sim/world');
const { successChance } = require('../../src/sim/gathering');
const { BUILDINGS, EXTRACTION_OF, LAND } = require('../../src/constants/buildings');
const { JOB_POSTS, EXTRACTION, STEWARD } = require('../../src/constants/jobs');
const { GATHERABLES } = require('../../src/constants/gathering');
const { GAME, RESERVE_BOOST, RESERVE_PER_CELL } = require('../../src/constants/world');
const { SKILLS } = require('../../src/constants/skills');
const { translate } = require('../../src/locales');

const seq = (...xs) => ({ next: () => xs.shift() });

describe('добывающие постройки — константы', () => {
  test('у каждого ресурса (и дичи) своя постройка; склад — только её ресурс; цена по умолчанию, строитель от 0', () => {
    expect(Object.keys(EXTRACTION_OF).sort()).toEqual([...Object.keys(GATHERABLES), GAME.resource].sort());
    for (const [resource, kind] of Object.entries(EXTRACTION_OF)) {
      const def = BUILDINGS[kind];
      const item = resource === GAME.resource ? GAME.rewardItem : resource;
      expect(def).toMatchObject({ builder: 0, ownerOnly: true, storage: { slots: 1, only: item }, extract: { resource, item } });
      expect(def.claims || def.claimless || def.townHall).toBeFalsy(); // в лимите построек
    }
    expect(BUILDINGS.quarry).toMatchObject({ cost: { wood: 30, stone: 20 }, upkeep: { wood: 3 }, durability: 200 });
    expect(BUILDINGS.copper_mine).toMatchObject({ cost: { stone: 40, wood: 30 }, upkeep: { wood: 5 } });
    expect(LAND.extraBuildings).toBe(3);
  });

  test('должность каждой добывающей — навык добычи её ресурса (дичь — охота), порог 0', () => {
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (!def.extract) continue;
      const skill = def.extract.resource === GAME.resource ? 'hunting' : GATHERABLES[def.extract.resource].skill;
      expect(JOB_POSTS[kind]).toMatchObject({ skill, minPractice: 0, extract: true });
    }
    const posts = Object.values(JOB_POSTS).map((p) => p.post);
    expect(new Set(posts).size).toBe(posts.length); // у каждой постройки своя должность
  });

  test('регрессия: смотритель — усадьба («Управление»), мэр — ратуша, ключник — таверна', () => {
    expect(JOB_POSTS.manor).toEqual({ post: 'warden', skill: 'management', minPractice: 0 });
    expect(JOB_POSTS.town_hall).toEqual({ post: 'mayor', skill: null, minPractice: 0 });
    expect(JOB_POSTS.tavern).toEqual({ post: 'keeper', skill: 'guarding', minPractice: 0 });
    expect(SKILLS.management).toEqual({ branch: 'social' });
  });

  test('названия, описания, должности и шутки стройки — на обоих языках', () => {
    for (const lang of ['ru', 'en']) {
      for (const [kind, def] of Object.entries(BUILDINGS)) {
        if (!def.extract) continue;
        for (const key of [`building.${kind}`, `building.desc_${kind}`, `job.post_${JOB_POSTS[kind].post}`, `job.duty_${JOB_POSTS[kind].post}`]) {
          expect(translate(lang, key)).not.toBe(key);
        }
      }
      expect(translate(lang, 'job.post_mayor')).not.toBe('job.post_mayor');
      expect(translate(lang, 'skill.management')).not.toBe('skill.management');
    }
    expect(translate('ru', 'job.post_warden')).toBe('Смотритель');
    expect(translate('ru', 'job.post_mayor')).toBe('Мэр');
  });
});

describe('добывающие постройки — правила', () => {
  test('местность: из GATHERABLES / угодья дичи; прочие постройки — где угодно', () => {
    expect(extraction.terrainsFor('quarry')).toEqual(GATHERABLES.stone.terrains);
    expect(extraction.terrainsFor('hunting_lodge')).toEqual(GAME.terrains);
    expect(extraction.fitsTerrain('quarry', 'hill')).toBe(true);
    expect(extraction.fitsTerrain('quarry', 'meadow')).toBe(false);
    expect(extraction.fitsTerrain('fishing_hut', 'coast')).toBe(true);
    expect(extraction.fitsTerrain('smithy', 'marsh')).toBe(true);
    expect(extraction.terrainsFor('smithy')).toEqual([]);
  });

  test('круг работника: шанс как у ручной добычи; удача — 90 % 🟢 / 9 % 🔵 / 1 % 🔴', () => {
    expect(EXTRACTION.quality).toEqual([[2, 0.90], [3, 0.09], [4, 0.01]]);
    const p = successChance(0); // 70 %
    expect(extraction.rollExtraction(seq(p - 0.01, 0.5), 0)).toEqual({ success: true, quality: 2 });
    expect(extraction.rollExtraction(seq(p, 0.5), 0)).toEqual({ success: false, quality: null });
    expect(extraction.rollExtraction(seq(0, 0.95), 0).quality).toBe(3);
    expect(extraction.rollExtraction(seq(0, 0.995), 0).quality).toBe(4);
    // Практика повышает шанс; переутомление (k) и дефицит (fail) — снижают.
    expect(extraction.rollExtraction(seq(0.8, 0.5), 400).success).toBe(true);
    expect(extraction.rollExtraction(seq(0.6, 0.5), 0, 0.8).success).toBe(false);
    expect(extraction.rollExtraction(seq(0.6, 0.5), 0, 1, 0.25).success).toBe(false);
  });

  test('качество по таблице: границы долей', () => {
    expect(extraction.rollQuality(seq(0.8999), EXTRACTION.quality)).toBe(2);
    expect(extraction.rollQuality(seq(0.9), EXTRACTION.quality)).toBe(3);
    expect(extraction.rollQuality(seq(0.99), EXTRACTION.quality)).toBe(4);
  });

  test('запас ×2 с постройкой; смена максимума: рост — +разница (истощённый ждёт рейда), падение — обрезка', () => {
    expect(RESERVE_BOOST).toBe(2);
    const counts = { hill: 3, foothill: 1 };
    const base = 4 * RESERVE_PER_CELL.stone;
    expect(worldSim.reserveMax('stone', counts)).toBe(base);
    expect(worldSim.reserveMax('stone', counts, true)).toBe(base * 2);
    expect(worldSim.reserveMax('game', { hill: 1 }, true)).toBe(RESERVE_PER_CELL.game * 2);
    expect(worldSim.resyncReserve(30, 100, 200)).toBe(130);
    expect(worldSim.resyncReserve(0, 100, 200)).toBe(0);
    expect(worldSim.resyncReserve(150, 200, 100)).toBe(100);
    expect(worldSim.resyncReserve(40, 200, 100)).toBe(40);
  });
});

describe('смотритель усадьбы — шанс монеты', () => {
  test('10 % на старте, +2,5 п. п. за 100 практики «Управления», не выше 35 %', () => {
    expect(STEWARD.coin).toBe('coin_copper');
    expect(extraction.stewardCoinChance(0)).toBeCloseTo(0.10);
    expect(extraction.stewardCoinChance(100)).toBeCloseTo(0.125);
    expect(extraction.stewardCoinChance(400)).toBeCloseTo(0.20);
    expect(extraction.stewardCoinChance(1000)).toBeCloseTo(0.35);
    expect(extraction.stewardCoinChance(5000)).toBeCloseTo(0.35);
  });
});
