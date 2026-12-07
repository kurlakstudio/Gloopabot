'use strict';

// Шаблон первого биома — Междуречье (GDD §15.4). Ручная раскладка: границы, регионы,
// число районов. Клетки и территории внутри — процедурно (generate.js) по seed.
//
// Карта задаётся в «смещённых» координатах (col, row) прямоугольника COLS × ROWS,
// затем переводится в осевые (q, r) с центром (0, 0).

const COLS = 44;
const ROWS = 34;

// Ряды гор (север) и моря (юг) — естественные границы.
const MOUNTAIN_ROWS = 3;   // row 0..2
const SEA_FROM_ROW = 32;   // row 32..33
const COAST_ROW = 31;

// Реки — естественные границы с запада и востока. x — доля ширины карты.
const westRiverX = (y) => 0.08 + 0.02 * Math.sin(y * 6);
const eastRiverX = (y) => 0.92 + 0.02 * Math.sin(y * 5 + 1);
const RIVER_HALF_WIDTH = 0.6 / COLS;

// Полосы регионов: средние положения границ. Сами границы извилистые — к ним добавляется
// плавный шум (BORDER_WIGGLE), детерминированный по seed.
const NORTH_LAST_ROW = 8;   // Предгорья: в среднем row 3..8
const DELTA_FIRST_ROW = 26; // Дельта: в среднем row 26..31
const RIVERLANDS_WIDTH = 0.17; // средняя ширина поречий от реки

// Размах извилистости границ регионов: в рядах (север, юг) и в долях ширины карты (поречья).
// knots — число опорных точек шума вдоль границы: больше — чаще изгибы.
const BORDER_WIGGLE = Object.freeze({
  rows: 2.5,
  width: 0.06,
  knots: 7
});

// Регионы (рабочие названия, GDD §15.4) и доли ландшафтов — стартовые значения баланса.
const REGIONS = [
  {
    key: 'north', name_ru: 'Предгорья', name_en: 'Foothills', districts: 5,
    terrain: { hill: 0.5, meadow: 0.25, field: 0.15, grove: 0.1 }
  },
  {
    key: 'west', name_ru: 'Западное поречье', name_en: 'Western Riverlands', districts: 3,
    terrain: { grove: 0.55, meadow: 0.2, field: 0.15, hill: 0.1 }
  },
  {
    key: 'mid', name_ru: 'Срединные поля', name_en: 'Middle Fields', districts: 9,
    terrain: { field: 0.45, meadow: 0.3, grove: 0.12, hill: 0.08, floodplain: 0.05 }
  },
  {
    key: 'east', name_ru: 'Восточное поречье', name_en: 'Eastern Riverlands', districts: 3,
    terrain: { meadow: 0.65, field: 0.2, hill: 0.1, grove: 0.05 }
  },
  {
    key: 'delta', name_ru: 'Дельта', name_en: 'Delta', districts: 5,
    terrain: { floodplain: 0.5, marsh: 0.35, meadow: 0.15 }
  }
];

// Названия районов (рабочие): по региону, в порядке генерации.
const DISTRICT_NAMES = {
  north: [['Каменистая гряда', 'Stony Ridge'], ['Медный склон', 'Copper Slope'],
    ['Оловянная лощина', 'Tin Hollow'], ['Ветреный уступ', 'Windy Ledge'], ['Седые холмы', 'Grey Hills']],
  west: [['Дубрава', 'Oakwood'], ['Тенистый берег', 'Shady Bank'], ['Грибная чаща', 'Mushroom Thicket']],
  mid: [['Трихолмье', 'Three Hills'], ['Золотое поле', 'Golden Field'], ['Пчелиный луг', 'Bee Meadow'],
    ['Тихая долина', 'Quiet Vale'], ['Слизнево', 'Slimesby'], ['Росистые угодья', 'Dewy Lands'],
    ['Колосья', 'Ears of Grain'], ['Старая межа', 'Old Boundary'], ['Средний брод', 'Middle Reach']],
  east: [['Степной край', 'Steppe Edge'], ['Ковыльная даль', 'Feathergrass Expanse'], ['Табунная пустошь', 'Herd Heath']],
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
  COLS, ROWS, MOUNTAIN_ROWS, SEA_FROM_ROW, COAST_ROW, NORTH_LAST_ROW, DELTA_FIRST_ROW,
  RIVERLANDS_WIDTH, BORDER_WIGGLE, RIVER_HALF_WIDTH, westRiverX, eastRiverX,
  REGIONS, DISTRICT_NAMES, BIOME, TERRITORY_SIZE, STARTER_ZONE_RADIUS, STARTER_THEMES, STARTER_MAIN_SHARE
};
