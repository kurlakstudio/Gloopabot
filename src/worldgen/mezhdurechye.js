'use strict';

// Шаблон первого биома — Междуречье (GDD §15.4). Ручная раскладка: границы, регионы,
// число районов. Клетки и территории внутри — процедурно (generate.js) по seed.
//
// Карта задаётся в «смещённых» координатах (col, row) прямоугольника COLS × ROWS,
// затем переводится в осевые (q, r) с центром (0, 0). Карта — **портретная** (GDD §15.4,
// 2026-12-09): удобнее смотреть на телефоне. Горы — на западе, море — на востоке, реки — на
// севере и юге; лес — у северной реки, степь — у южной.

const COLS = 32;
const ROWS = 51;

// Столбцы гор (запад) и моря (восток) — естественные границы. Края неровные: к среднему
// положению добавляется шум (EDGE_WIGGLE), у моря — ещё мысы, выдающиеся в море.
const MOUNTAIN_COLS = 3;   // в среднем col 0..2
const SEA_FROM_COL = 29;   // в среднем col 29..31; клетка суши у моря — побережье
const EDGE_WIGGLE = Object.freeze({ mountain: 3, sea: 1.5, knots: 8 });
const CAPES = Object.freeze({ count: 3, cols: 4, halfHeight: 0.05 }); // мысы: сколько, на сколько столбцов, ширина

// Сухие проходы к морю: полосы луга через болотистую Дельту прямо к воде — рвут сплошную
// кайму побережья (не болото, не пойма, не побережье).
const DRY_PATHS = Object.freeze({ count: 3, halfRows: 1 });

// Реки — естественные границы с севера и юга. y — доля высоты карты, x — доля ширины.
const northRiverY = (x) => 0.08 + 0.02 * Math.sin(x * 6);
const southRiverY = (x) => 0.92 + 0.02 * Math.sin(x * 5 + 1);
const RIVER_HALF_HEIGHT = 0.6 / ROWS;

// Полосы регионов: средние положения границ. Сами границы извилистые — к ним добавляется
// плавный шум (BORDER_WIGGLE), детерминированный по seed.
const FOOTHILLS_LAST_COL = 7;  // Предгорья: в среднем col 3..7
const DELTA_FIRST_COL = 23;    // Дельта: в среднем col 23..28
const RIVERLANDS_WIDTH = 0.17; // средняя ширина поречий от реки (доля высоты)

// Размах извилистости границ регионов: в столбцах (Предгорья, Дельта) и в долях высоты (поречья).
// knots — число опорных точек шума вдоль границы: больше — чаще изгибы.
const BORDER_WIGGLE = Object.freeze({
  cols: 2.5,
  width: 0.06,
  knots: 7
});

// Регионы (рабочие названия, GDD §15.4) и доли ландшафтов — стартовые значения баланса.
const REGIONS = [
  {
    key: 'foothills', name_ru: 'Предгорья', name_en: 'Foothills', districts: 5,
    terrain: { hill: 0.5, meadow: 0.25, field: 0.15, grove: 0.1 }
  },
  {
    key: 'forest_bank', name_ru: 'Северное поречье', name_en: 'Northern Riverlands', districts: 3,
    terrain: { grove: 0.55, meadow: 0.2, field: 0.15, hill: 0.1 }
  },
  {
    key: 'mid', name_ru: 'Срединные поля', name_en: 'Middle Fields', districts: 9,
    terrain: { field: 0.45, meadow: 0.3, grove: 0.12, hill: 0.08, floodplain: 0.05 }
  },
  {
    key: 'steppe_bank', name_ru: 'Южное поречье', name_en: 'Southern Riverlands', districts: 3,
    terrain: { meadow: 0.65, field: 0.2, hill: 0.1, grove: 0.05 }
  },
  {
    key: 'delta', name_ru: 'Дельта', name_en: 'Delta', districts: 5,
    terrain: { floodplain: 0.5, marsh: 0.35, meadow: 0.15 }
  }
];

// Названия районов (рабочие): по региону, в порядке генерации.
const DISTRICT_NAMES = {
  foothills: [['Каменистая гряда', 'Stony Ridge'], ['Медный склон', 'Copper Slope'],
    ['Оловянная лощина', 'Tin Hollow'], ['Ветреный уступ', 'Windy Ledge'], ['Седые холмы', 'Grey Hills']],
  forest_bank: [['Дубрава', 'Oakwood'], ['Тенистый берег', 'Shady Bank'], ['Грибная чаща', 'Mushroom Thicket']],
  mid: [['Трихолмье', 'Three Hills'], ['Золотое поле', 'Golden Field'], ['Пчелиный луг', 'Bee Meadow'],
    ['Тихая долина', 'Quiet Vale'], ['Слизнево', 'Slimesby'], ['Росистые угодья', 'Dewy Lands'],
    ['Колосья', 'Ears of Grain'], ['Старая межа', 'Old Boundary'], ['Средний брод', 'Middle Reach']],
  steppe_bank: [['Степной край', 'Steppe Edge'], ['Ковыльная даль', 'Feathergrass Expanse'], ['Табунная пустошь', 'Herd Heath']],
  delta: [['Камышовые плавни', 'Reed Marshes'], ['Глиняная отмель', 'Clay Shoal'],
    ['Солёный берег', 'Salt Shore'], ['Туманная топь', 'Misty Bog'], ['Устье', 'River Mouth']]
};

const BIOME = { key: 'mezhdurechye', name_ru: 'Междуречье', name_en: 'Interfluve' };

const TERRITORY_SIZE = { min: 5, max: 9, target: { min: 6, max: 8 } };

// Стартовая зона (GDD §15.4): территории, чей центр ближе этого радиуса к (0, 0).
const STARTER_ZONE_RADIUS = 3;

// Ландшафт стартовой зоны задаётся темами территорий, а не долями региона: новичок должен
// с первых шагов найти ягоды, грибы, злаки и тростник (GDD §9.2). Каждая территория зоны
// получает тему по кругу; клетка — ландшафт темы (основной) или её примесь.
const STARTER_THEMES = Object.freeze([
  { main: 'meadow', mix: { grove: 0.2, field: 0.1 } },
  { main: 'grove', mix: { meadow: 0.3 } },
  { main: 'field', mix: { meadow: 0.3 } },
  { main: 'floodplain', mix: { meadow: 0.3, grove: 0.1 } },
  { main: 'meadow', mix: { hill: 0.25, field: 0.1 } }
]);
const STARTER_MAIN_SHARE = 0.65;

module.exports = {
  COLS, ROWS, MOUNTAIN_COLS, SEA_FROM_COL, EDGE_WIGGLE, CAPES, DRY_PATHS, FOOTHILLS_LAST_COL, DELTA_FIRST_COL,
  RIVERLANDS_WIDTH, BORDER_WIGGLE, RIVER_HALF_HEIGHT, northRiverY, southRiverY,
  REGIONS, DISTRICT_NAMES, BIOME, TERRITORY_SIZE, STARTER_ZONE_RADIUS, STARTER_THEMES, STARTER_MAIN_SHARE
};
