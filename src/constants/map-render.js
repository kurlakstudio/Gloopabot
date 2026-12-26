'use strict';

// Картинка окрестности слайма на экране «Карта» (GDD §15.5; каталог ассетов — docs/art/map-assets.md).
// Только оформление: на игру эти числа не влияют.

const path = require('path');

const MAP_RENDER = Object.freeze({
  radius: 2,                       // клетка слайма и 2 кольца вокруг — 19 клеток
  contextRadius: 6,                // дальше — фон-карта: плоские выцветшие клетки до края кадра
  // Почти квадрат под экран телефона: остров (5 гексов ≈ 866 px) во всю ширину, сверху — плашка
  // сезона и погоды, пустой бумаги сверху и снизу нет (место под доп. инфо — увеличить height).
  width: 900,
  height: 860,
  jpegQuality: 0.9,
  hexSize: 100,                    // от центра гекса до вершины, px
  squash: 0.66,                    // сжатие по вертикали — изометрия (в портрете повыше)
  sideDepth: 24,                   // боковая грань под плиткой высоты 0
  originY: 500,                    // экранный y центра клетки слайма
  climateTop: 60,                  // y плашки «сезон · погода» вверху листа
  assetsDir: path.join(__dirname, '..', 'images', 'map'),
  assetCacheLimit: 200,            // декодированных PNG в памяти процесса
  photoCacheLimit: 5000,           // подпись сцены → Telegram file_id
  photoCacheTtlMs: 24 * 60 * 60 * 1000,
  captionLimit: 1024               // лимит подписи к фото в Telegram
});

// Вид сцены окрестности: bot — картинка бота (радиус 2, лист с плашкой сезона и рамкой); wide — живая
// карта сайта под камеру (docs/tech/web-client.md §3.5): радиус 4 — есть куда отодвинуться и
// посмотреть вокруг; плашку и рамку сайт рисует сам поверх камеры (chrome: false).
const MAP_VIEWS = Object.freeze({
  bot: Object.freeze({
    key: 'bot', radius: MAP_RENDER.radius, contextRadius: MAP_RENDER.contextRadius, width: MAP_RENDER.width,
    height: MAP_RENDER.height, originY: MAP_RENDER.originY, climateTop: MAP_RENDER.climateTop, chrome: true
  }),
  wide: Object.freeze({ key: 'wide', radius: 4, contextRadius: 8, width: 1760, height: 1300, originY: 660, climateTop: 60, chrome: false })
});

// Высота плитки над общим уровнем, px.
// Холм и предгорье — не поднятая плита, а купол на общем уровне (MOUND): край клетки не отрывается
// от соседей, а холм читается как холм.
const TERRAIN_ELEVATION = Object.freeze({
  sea: -8, river: -6, marsh: -2
});

// Холм и предгорье — как в Civilization: холм — это сама клетка, земля плавно поднимается. Картинка
// hills/<terrain>_<n>.png даёт только форму и свет; цвет и рисунок — от текстуры клетки. Шире клетки
// (склоны уходят к соседям). variants — сколько PNG; width — ширина в ширинах гекса; height — на
// сколько px подняты объекты в середине клетки (постройка — на вершине; у края — 0); tint — доля
// цвета клетки (предгорье остаётся каменистым).
const MOUND = Object.freeze({
  hill: { variants: 2, width: 1.32, height: 26, tint: 0.85, contours: true },
  foothill: { variants: 2, width: 1.3, height: 46, tint: 0.45, contours: true },
  // Горы — так же, как холмы: клетка на общем уровне, пик decor/mountain_<n> шире клетки.
  mountain: { variants: 2, width: 1.32, height: 50, tint: 0.2, contours: false, base: 'decor/mountain' }
});

// Цвета-заглушки поверхности, когда PNG нет.
const TERRAIN_COLORS = Object.freeze({
  field: '#f0cd66', meadow: '#8fd36e', coast: '#e8d8a8', riverbank: '#a9c98a', grove: '#52ad6c',
  hill: '#c9b18a', foothill: '#b39c80', floodplain: '#9cc48a', marsh: '#87a976', river: '#4ea6e0',
  mountain: '#9a958e', sea: '#2f7fc4'
});

// Какая боковая грань у ландшафта.
const TERRAIN_SIDE = Object.freeze({
  foothill: 'rock', mountain: 'rock', river: 'water', sea: 'water'
});
const SIDE_COLORS = Object.freeze({ earth: '#8a6a48', rock: '#7d7670', water: '#2d6fa8' });

// Декор: сколько вариантов decor/<terrain>_<n>.png, сколько штук ставить на клетку и в какой доле
// клеток (chance; нет — во всех). Без chance море и луга покрывались одинаковыми объектами в одном
// и том же месте каждой клетки — ровной сеткой.
const DECOR = Object.freeze({
  grove: { variants: 3, count: 3 },
  hill: { variants: 2, count: 1 },
  foothill: { variants: 2, count: 1 },
  marsh: { variants: 2, count: 1, chance: 0.7 },
  floodplain: { variants: 1, count: 1, chance: 0.45 },
  riverbank: { variants: 1, count: 1, chance: 0.5 },
  meadow: { variants: 1, count: 1, chance: 0.4 },
  field: { variants: 1, count: 1, chance: 0.35 },
  coast: { variants: 1, count: 1, chance: 0.35 },
  sea: { variants: 1, count: 1, chance: 0.2 }
});

// Сдвиг декора внутри слота — доля радиуса гекса (по координатам клетки, детерминированно).
const DECOR_JITTER = 0.1;

// Высота объекта на картинке, px (ширина — по пропорциям PNG; без PNG — заглушка такой высоты).
const OBJECT_SIZE = Object.freeze({
  building: 120, boss: 100, monster: 55, self: 68, mate: 52, slime: 40, decor: 45, mountain: 110, resource: 26,
  quarter: 54, hutBeside: 62        // квартал у ратуши; шалаш рядом с основной постройкой клетки
});

// Координаты клетки на карте окрестности: размер шрифта, обводка, подъём от центра к заднему краю
// (доля высоты гекса после сжатия).
const COORDS = Object.freeze({ size: 13, outline: 3.5, rise: 0.86, fill: '#ffffff', stroke: 'rgba(35, 25, 15, 0.9)' });

// Маршруты АФК рода на карте биома (GDD §15.5): цвет линии по порядку слайма в роду, значок дела
// у точки маршрута — картинка из ассетов карты. Мастерить — по навыку рецепта.
const AFK_ROUTE = Object.freeze({
  color: '#0f7f86',
  maxActsPerStop: 4,
  acts: {
    hunt: 'monsters/biter_hare',
    store: 'buildings/storage', fetch: 'buildings/storage',
    sell: 'buildings/market', collect: 'buildings/market',
    deliver: 'buildings/_site', build: 'buildings/_site',
    city: 'buildings/town_hall', research: 'buildings/library', siege: 'buildings/manor', quest: 'buildings/quest_board'
  },
  craft: { cooking: 'buildings/tavern', smithing: 'buildings/smithy', tanning: 'buildings/tannery', weaving: 'buildings/weaving', carpentry: 'buildings/_site' }
});

// Мощёные дороги (GDD §3.9.10): ширина полотна и цвета кромки, камня, булыжников и обломков;
// soil — земля колеи у строящейся.
const ROAD = Object.freeze({ width: 15, edge: '#5b4a39', stone: '#a79f93', cobble: '#cfc8ba', broken: '#b3aa9c', soil: '#a07a50' });

// Границы стран на карте окрестности: сдвиг линии внутрь клетки (доля от вершины к центру),
// прозрачность полосы, толщина линии и полосы — своя страна толще.
const REALM_BORDER = Object.freeze({ inset: 0.11, bandAlpha: 0.5, line: { own: 5, other: 4 }, band: { own: 20, other: 16 } });

// Подписи стран за островом: ширина буквы (оценка для раскладки), поля, высота плашки, запас до края
// листа, глубина боковины клетки под ней, повороты луча (градусы) при поиске свободного места.
const REALM_LABEL = Object.freeze({
  charW: { own: 10.5, other: 9.5 }, padX: 24, h: { own: 30, other: 26 }, margin: 22, sideDepth: 48,
  angles: [0, 15, -15, 30, -30, 45, -45, 60, -60, 90, -90, 120, -120, 150, -150, 180]
});

// Ратуша крупнее с размером поселения (GDD §3.9.4): 1 посёлок … 4 столица — множитель OBJECT_SIZE.building.
const TOWN_HALL_SCALE = Object.freeze({ 1: 1, 2: 1.12, 3: 1.24, 4: 1.36 });

// Слоты объектов в клетке: доли радиуса (x вправо, y вниз до сжатия).
const SLOTS = Object.freeze({
  center: [0, -0.05],
  front: [0, 0.45],
  frontLeft: [-0.42, 0.38],
  frontRight: [0.42, 0.38],
  backLeft: [-0.4, -0.4],
  backRight: [0.42, -0.36],
  left: [-0.55, 0.02],
  right: [0.55, 0.02]
});

const MAX_SLIMES_SHOWN = 3;

// Тени объектов — проекция силуэта, как на ферме (Farm-tg shadowProjection): свет слева сверху,
// тень ложится вправо-назад; flatten — длина тени к высоте объекта; size — высота холста тени, px.
const SHADOW = Object.freeze({ shear: 0.9, flatten: 0.5, alpha: 0.5, blur: 4, size: 160 });

// Монстры, боссы и постройки выделены, чтобы не сливаться с землёй и друг с другом: контур по силуэту (как у
// наклейки), свечение у босса и редкого, пятно под ногами. outline — цвет контура; width — толщина, px;
// glow — цвет и размытие свечения; spot — заливка пятна под ногами; ring — его обводка.
const MONSTER_LOOK = Object.freeze({
  monster: { outline: '#7d1712', width: 2.5, glow: null, spot: 'rgba(255, 70, 60, 0.30)', ring: '#ff4d4d', ringWidth: 2 },
  boss: { outline: '#5c0c08', width: 3.5, glow: { color: '#ff3b2f', blur: 14 }, spot: 'rgba(255, 50, 40, 0.38)',
    ring: '#ff3b2f', ringWidth: 3 },
  rare: { outline: '#8a5a00', width: 3, glow: { color: '#ffd84a', blur: 14 }, spot: 'rgba(255, 210, 60, 0.38)',
    ring: '#f5c542', ringWidth: 3 },
  // Постройки (и стройки, руины) — тёмно-коричневый контур и мягкая тень-ореол: не сливаются с полем.
  building: { outline: '#3a2614', width: 2.5, glow: { color: 'rgba(40, 25, 10, 0.55)', blur: 10 } }
});

// Сезон на картинке (GDD §3.11): перекраска зелёных тонов ландшафта и декора и слой поверх клеток.
// pull — тянуть оттенки зелени (60°–170°) к to° с силой k; sat — множитель насыщенности;
// light — сдвиг светлоты. Зима в Междуречье — дожди и грязь, а не снег.
const SEASON_LOOK = Object.freeze({
  spring: { sat: 1.12, light: 0.02, overlay: 'seasons/petals', alpha: 0.9,
    on: ['meadow', 'field', 'grove', 'floodplain', 'riverbank', 'hill'] },
  summer: { pull: { to: 58, k: 0.22 }, sat: 1.06, light: 0.02, overlay: null },
  autumn: { pull: { to: 32, k: 0.72 }, sat: 1.05, overlay: 'seasons/leaves', alpha: 0.85,
    on: ['meadow', 'field', 'grove', 'riverbank', 'hill', 'foothill'] },
  winter: { pull: { to: 42, k: 0.45 }, sat: 0.55, light: -0.04, overlay: 'seasons/mud', alpha: 0.8,
    on: ['meadow', 'field', 'grove', 'floodplain', 'riverbank', 'hill', 'foothill', 'marsh', 'coast'] }
});

module.exports = {
  MAP_RENDER, TERRAIN_ELEVATION, TERRAIN_COLORS, TERRAIN_SIDE, SIDE_COLORS, DECOR, OBJECT_SIZE, SLOTS,
  MAP_VIEWS, MAX_SLIMES_SHOWN, SEASON_LOOK, DECOR_JITTER, MOUND, SHADOW, MONSTER_LOOK, TOWN_HALL_SCALE, COORDS, AFK_ROUTE, ROAD, REALM_BORDER, REALM_LABEL
};
