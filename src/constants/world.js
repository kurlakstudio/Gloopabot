'use strict';

// Мир дышит (GDD §3.6.1, §3.11; техдизайн слоя 6, §2–§3). Стартовые значения баланса.

// ── Сезоны ────────────────────────────────────────────────────────────────────
const SEASONS = Object.freeze(['spring', 'summer', 'autumn', 'winter']);

const YEAR = Object.freeze({
  // Начало года — понедельник 00:00 МСК (весна). Сезон — неделя реального времени.
  start: process.env.WORLD_YEAR_START || '2026-12-07T00:00:00+03:00',
  seasonDays: 7,
  tzOffsetMin: 180 // сезон начинается в понедельник 00:00 МСК
});

/**
 * Что меняет сезон в Междуречье (GDD §3.11.1, §3.11.3).
 * step — множитель времени шага; flooded — затопленные ландшафты (шаг по ним вдвое дольше); yield — множитель добычи;
 * unavailable — ресурсы, которых в сезон нет; fatigue — множитель усталости.
 */
const SEASON_EFFECTS = Object.freeze({
  spring: { step: 1, flooded: ['floodplain'], yield: { fish: 1.5 }, unavailable: [], fatigue: 1 },
  summer: { step: 0.9, flooded: [], yield: { berries: 1.5 }, unavailable: [], fatigue: 1.2 },
  autumn: { step: 1, flooded: [], yield: { mushrooms: 1.5, wild_grain: 1.5 }, unavailable: [], fatigue: 1 },
  winter: { step: 1.3, flooded: [], yield: {}, unavailable: ['berries', 'herbs'], fatigue: 1 }
});

/** Миграции дичи: регионы, где звери водятся в сезон (GDD §3.11.3). Ключ — монстр-зверь. */
const MIGRATIONS = Object.freeze({
  spring: ['foothills', 'mid'],                     // уходит от рек
  summer: ['foothills'],                            // в Предгорья к воде и траве
  autumn: ['mid'],                                  // возвращается в Срединные поля
  winter: ['delta', 'forest_bank', 'steppe_bank']   // зимует в Дельте и Поречьях
});
const MIGRATING_MONSTERS = Object.freeze(['biter_hare', 'steppe_wolf']);
/** Своё кочевье вида, если оно отличается от общего: волк в Южном поречье летом, осенью и зимой (GDD §3.11.3). */
const MONSTER_MIGRATIONS = Object.freeze({
  steppe_wolf: Object.freeze({ spring: [], summer: ['steppe_bank'], autumn: ['steppe_bank'], winter: ['steppe_bank'] })
});

// ── Погода ────────────────────────────────────────────────────────────────────
// Сутки делятся на 4–6 отрезков; погода отрезка — случайна по весам сезона, одна на биом.
const WEATHER_SEGMENTS = Object.freeze([4, 5, 6]);

const WEATHER_WEIGHTS = Object.freeze({
  spring: { clear: 3, rain: 4, storm: 1, fog: 2, frost: 1 },
  summer: { clear: 5, rain: 1, storm: 2, heat: 4 },
  autumn: { clear: 5, rain: 2, fog: 2, frost: 1 },
  winter: { clear: 2, rain: 5, storm: 1, fog: 3, frost: 2 }
});

/** gather/step — множители времени, fatigue — усталости. */
const WEATHER_EFFECTS = Object.freeze({
  clear: { gather: 1, step: 1, fatigue: 1 },
  rain: { gather: 1.2, step: 1, fatigue: 1 },
  storm: { gather: 1.2, step: 1.2, fatigue: 1 },
  fog: { gather: 1, step: 1, fatigue: 1 },          // засады в тумане — слой 8
  heat: { gather: 1, step: 1, fatigue: 1.2 },
  frost: { gather: 1, step: 1.1, fatigue: 1 }
});

// ── Запасы и рейд-боссы ───────────────────────────────────────────────────────
// Запас ресурса на территории = подходящие клетки × норма. Малые — на тесте первая руда
// истощается за 3–4 дня (решение 6).
const RESERVE_PER_CELL = Object.freeze({
  berries: 60, herbs: 50, wild_grain: 60, flax: 50, mushrooms: 50, reed: 50, clay: 40,
  wood: 40, fish: 40, stone: 40, copper_ore: 15,
  game: 8   // дичь: побед на охоте на клетку угодий (GDD §3.6.1)
});

// Добывающая постройка ресурса на территории — запас ×2 (GDD §3.9.4; не складывается).
const RESERVE_BOOST = 2;

// Дичь (монстры охоты) — запас территории по клеткам, где водятся монстры.
const GAME = Object.freeze({
  resource: 'game',
  terrains: ['meadow', 'field', 'marsh', 'floodplain', 'hill', 'foothill', 'coast'],
  rewardItem: 'meat',   // «дичь — не предмет»: егерь и боссы без своей награды дают мясо
  // Босс выбитой дичи — по тому, кого били чаще; reward — награда вместо «дичи» (GDD §3.6.1).
  // Первый — если на охоте никого не били (дичь забрал охотничий домик).
  bosses: Object.freeze({
    pack_leader: { prey: ['biter_hare', 'steppe_wolf', 'field_mouse'], reward: 'meat' },
    beetle_queen: { prey: ['slug_beetle', 'meadow_wasp'], reward: 'chitin' },
    toad_queen: { prey: ['marsh_toad'], reward: 'meat' },
    giant_crab: { prey: ['stone_crab', 'coin_golem'], reward: 'stone' }
  })
});

// Запаса меньше 10 % — предупредить, что скоро проснётся рейд-босс (GDD §3.6.1).
const RESERVE_WARN_SHARE = 0.1;

// Дефицит (GDD §3.6.1): чем меньше запас, тем дольше искать и чаще провал. По уровню запаса.
const SCARCITY = Object.freeze({
  plenty: { time: 1, fail: 0 },
  medium: { time: 1.25, fail: 0.1 },
  low: { time: 1.6, fail: 0.25 }
});

/** Рейд-босс истощённого ресурса. hp — общее здоровье; damage/armor/habit — как у монстров. */
const RAID_BOSS_OF = Object.freeze({
  game: 'pack_leader',
  berries: 'jam_giant', herbs: 'thorn_giant', wild_grain: 'grain_colossus', flax: 'linen_mummy',
  mushrooms: 'amanita_baron', reed: 'reed_lurker',
  clay: 'clay_golem', stone: 'grumpy_boulder',
  wood: 'old_oak',
  fish: 'river_pike',
  copper_ore: 'ore_golem'
});

const RAID = Object.freeze({
  bossHp: { thorn_giant: 400, clay_golem: 600, old_oak: 600, river_pike: 500, ore_golem: 1000, pack_leader: 500, beetle_queen: 500, toad_queen: 500, giant_crab: 500,
    jam_giant: 400, grain_colossus: 450, linen_mummy: 400, amanita_baron: 450, reed_lurker: 450, grumpy_boulder: 700 },
  starterScale: 0.25,   // стартовая зона: слабые боссы — обучение (решение 3)
  rewardShare: 0.1,     // награда — 10 % восстановленного запаса, по доле урона
  // Вещь с босса (GDD §3.6.1): шанс на победу; достаётся одному участнику, шанс — по доле урона.
  trophyChance: 0.5,
  trophyChanceStarter: 0.1,
  trophyQuality: 3,
  trophies: Object.freeze({
    old_oak: 'ent_club', pack_leader: 'pack_claws', river_pike: 'pike_maw',
    clay_golem: 'clay_shell', thorn_giant: 'bush_hat', ore_golem: 'ore_pick',
    beetle_queen: 'queen_shoes', toad_queen: 'toad_cloak', giant_crab: 'crab_claw',
    jam_giant: 'berry_amulet', grain_colossus: 'straw_wings', linen_mummy: 'linen_wraps',
    amanita_baron: 'baron_cap', reed_lurker: 'reed_boat', grumpy_boulder: 'boulder_boots'
  })
});

module.exports = {
  SEASONS, YEAR, SEASON_EFFECTS, MIGRATIONS, MIGRATING_MONSTERS, MONSTER_MIGRATIONS,
  WEATHER_SEGMENTS, WEATHER_WEIGHTS, WEATHER_EFFECTS,
  RESERVE_PER_CELL, RESERVE_BOOST, RAID_BOSS_OF, RAID, GAME, SCARCITY, RESERVE_WARN_SHARE
};
