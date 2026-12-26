'use strict';

// Сцены летописи мира (GDD §8.2.3): картинка к каждому событию, кроме боссов и построек (они — bossCard.js).
// Сцена — данные из очереди: { type, … }; слаймы — { temperament } (облик — по характеру).
// Собираем из готовых ассетов карты и сайта; чего нет — без этой детали. Без canvas — null: уйдёт текст.

const fs = require('fs');
const path = require('path');
const { kit } = require('./bossCard');
const { SEASON_LOOK_CARD, SKILL_ART, EYES } = require('../constants/feed-art');

const { canvasLib, W, H, GROUND, existing, bossFile, winnerFile, buildingFile, trimmed, fit, sky, ellipse, hill, shadow, rays, star, lightning, confetti, defeated } = kit;

const FEED_DIR = path.join(__dirname, '..', 'images', 'feed');
const UI_DIR = path.join(__dirname, '..', '..', 'web', 'public', 'ui');
const KEY = /^[a-z0-9_]+$/;

const clean = (v) => (v != null && KEY.test(String(v)) ? String(v) : 'none');
const inDir = (dir, name) => { const f = path.join(dir, `${name}.png`); return fs.existsSync(f) ? f : null; };
const sprite = (file) => (file ? trimmed(file) : null);
const prop = (name) => sprite(inDir(FEED_DIR, name));
const ui = (name) => sprite(inDir(UI_DIR, name));
const map = (name) => sprite(existing([name]));
const slime = (look) => sprite(winnerFile(look || {}));
/** Второй род на картинке — зелёные слаймы (портреты сайта): не спутать с синими первого. */
const rival = (look) => ui(`portrait/${clean(look?.temperament)}`) || map('slimes/self');
const building = (b) => sprite(buildingFile(b));
const ruins = (kind) => (KEY.test(String(kind)) ? sprite(existing([`buildings/ruins/${kind}`, 'buildings/_ruins'])) : null);

// ── Кисти ─────────────────────────────────────────────────────────────────────

/** Поставить картинку ногами на линию y (или по центру — center). @returns {{x,y,w,h}} */
function put(g, img, { x, y = GROUND + 8, w, h, flip = false, turn = 0, ground = true, center = false, alpha = 1 }) {
  if (!img) return { x, y, w: 0, h: 0 };
  const [iw, ih] = fit(img, w, h);
  if (ground && !center) ellipse(g, x, y - 8, iw * 0.44, Math.min(24, iw * 0.09), 'rgba(15, 25, 20, 0.34)');
  g.save();
  g.globalAlpha = alpha;
  g.translate(x, center ? y : y - ih / 2);
  g.rotate(turn);
  if (flip) g.scale(-1, 1);
  g.drawImage(img, -iw / 2, -ih / 2, iw, ih);
  g.restore();
  return { x, y, w: iw, h: ih };
}

/** Картинка, притушенная цветом — по своему силуэту. */
function dim(img, color) {
  if (!img) return null;
  const cv = canvasLib.createCanvas(img.width, img.height);
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  g.fillStyle = color;
  g.fillRect(0, 0, cv.width, cv.height);
  return cv;
}

const LIGHT = {
  day: { sky: [[0, '#fff6cf'], [0.5, '#a5d7e8'], [1, '#5a9fc4']], ground: '#6aa552', rays: 'rgba(255, 252, 225, 0.2)' },
  dawn: { sky: [[0, '#fff4c8'], [0.45, '#ffc7a0'], [1, '#8b9fd0']], ground: '#79ab58', rays: 'rgba(255, 245, 205, 0.22)' },
  gold: { sky: [[0, '#fff3b8'], [0.5, '#f0b95c'], [1, '#a5642f']], ground: '#8f7a3f', rays: 'rgba(255, 245, 190, 0.24)' },
  royal: { sky: [[0, '#ffe9a8'], [0.4, '#b57bc4'], [1, '#4c2f77']], ground: '#5d4a7c', rays: 'rgba(255, 232, 160, 0.2)' },
  dusk: { sky: [[0, '#ffc27a'], [0.45, '#c9736a'], [1, '#4c4270']], ground: '#5b6a47', rays: null },
  war: { sky: [[0, '#ff9a52'], [0.35, '#b1443f'], [0.75, '#55283f'], [1, '#231a30']], ground: '#4a3a32', rays: 'rgba(255, 150, 80, 0.1)' },
  rain: { sky: [[0, '#a9b6c4'], [0.5, '#74859a'], [1, '#3f4b60']], ground: '#56674c', rays: null },
  night: { sky: [[0, '#5f78b8'], [0.45, '#33427a'], [1, '#141a38']], ground: '#2f3f4a', rays: null },
  study: { sky: [[0, '#d8fff2'], [0.4, '#58b7b0'], [1, '#234a72']], ground: '#3f7a70', rays: 'rgba(225, 255, 245, 0.2)' }
};

function backdrop(g, light, x = W / 2) {
  const l = LIGHT[light];
  sky(g, x, H * 0.48, l.sky);
  if (l.rays) rays(g, x, H * 0.5, l.rays);
  hill(g, l.ground);
}

function rain(g) {
  g.strokeStyle = 'rgba(225, 235, 250, 0.42)';
  g.lineWidth = 3;
  g.beginPath();
  for (let i = 0; i < 90; i++) {
    const [x, y] = [(i * 97.3) % (W + 60), (i * i * 5.1 + i * 53) % H];
    g.moveTo(x, y);
    g.lineTo(x - 9, y + 30);
  }
  g.stroke();
}

function moon(g, x, y, r) {
  ellipse(g, x, y, r * 1.5, r * 1.5, 'rgba(255, 246, 210, 0.12)');
  ellipse(g, x, y, r, r, '#fff3cf');
  for (let i = 0; i < 26; i++) ellipse(g, (i * 211.7) % W, (i * i * 13.7 + i * 47) % (H * 0.5), 1.6 + (i % 3), 1.6 + (i % 3), 'rgba(255, 255, 240, 0.75)');
}

/** Звёздочки над головой: победитель, новичок. */
function sparkle(g, at) {
  for (const [dx, dy, r] of [[-0.62, -0.82, 18], [0.62, -0.95, 24], [0, -1.16, 30]]) star(g, at.x + at.w * dx, at.y + at.h * dy, r, '#ffd34e', dx);
}

/** Медаль: светлый круг в золотом кольце, внутри — предмет. */
function medal(g, img, x, y, r) {
  ellipse(g, x, y + 6, r + 14, r + 14, 'rgba(20, 20, 30, 0.25)');
  ellipse(g, x, y, r + 14, r + 14, '#d99a2b');
  ellipse(g, x, y, r + 7, r + 7, '#ffd978');
  ellipse(g, x, y, r, r, '#fdf3d8');
  put(g, img, { x, y, w: r * 1.42, h: r * 1.42, center: true });
}

/** Каменная ступень-пьедестал; возвращает линию ног на ней. */
function pedestal(g, x, w, h) {
  const top = GROUND + 8 - h;
  shadow(g, x, w * 0.62);
  const stone = g.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
  for (const [at, color] of [[0, '#b9b0a2'], [0.35, '#aaa193'], [1, '#776f6c']]) stone.addColorStop(at, color);
  ellipse(g, x, GROUND + 8, w / 2, w * 0.1, stone);
  g.fillStyle = stone;
  g.fillRect(x - w / 2, top, w, h);
  ellipse(g, x, top, w / 2 + 8, w * 0.11, '#d6cdbd');
  return top + 10;
}

function crownOn(g, name, at, k = 0.5) {
  put(g, prop(name), { x: at.x, y: at.y - at.h * 0.86, w: at.w * k, h: at.h * k, ground: false });
}

/** Двое напротив: первый (синий) слева, второй (зелёный) справа, лицом друг к другу. */
function pair(g, a, b, size = 290, gap = 0.27) {
  return [
    put(g, slime(a), { x: W * gap, w: size, h: size }),
    put(g, rival(b), { x: W * (1 - gap), w: size, h: size, flip: true })
  ];
}

const flames = (g, spots) => { for (const [x, y, s] of spots) put(g, prop('flame'), { x, y, w: s, h: s, ground: false }); };

/** Чем правит титул: усадьба, ратуша города или столицы. */
const SEAT = Object.freeze({ barony: 'manor', county: 'manor', duchy: 'town_hall_city', kingdom: 'town_hall_capital' });
const seatOf = (rank) => building({ kind: SEAT[rank] || 'manor' });

// ── Сцены ─────────────────────────────────────────────────────────────────────

const SCENES = {
  /** Новый род: слайм на рассвете, позади — его первый шалаш. */
  new_house(g, s) {
    backdrop(g, 'dawn');
    put(g, building({ kind: 'hut' }), { x: W * 0.74, y: GROUND - 34, w: 330, h: 330 });
    put(g, map('decor/meadow_1'), { x: W * 0.1, y: GROUND - 14, w: 150, h: 150 });
    sparkle(g, put(g, slime(s.slime), { x: W * 0.37, w: 340, h: 340 }));
  },
  /** Пополнение: новый слайм впереди, родня рада позади. */
  new_slime(g, s) {
    backdrop(g, 'day');
    confetti(g);
    put(g, map('slimes/house'), { x: W * 0.17, y: GROUND - 34, w: 190, h: 190 });
    put(g, map('slimes/house'), { x: W * 0.83, y: GROUND - 34, w: 190, h: 190, flip: true });
    sparkle(g, put(g, slime(s.slime), { x: W * 0.5, w: 350, h: 350 }));
  },
  /** Мастерство: слайм на пьедестале, рядом — медаль с ремеслом; world — первый в мире, с венком. */
  skill(g, s) {
    backdrop(g, s.world ? 'gold' : 'day', W * 0.32);
    if (s.world) confetti(g);
    const feet = pedestal(g, W * 0.32, 330, 74);
    const at = put(g, slime(s.slime), { x: W * 0.32, y: feet, w: 310, h: 310, ground: false });
    sparkle(g, at);
    const [dir, name] = SKILL_ART[s.skill] || ['ui', 'menu/work'];
    if (s.world) put(g, prop('wreath'), { x: W * 0.74, y: H * 0.46, w: 430, h: 430, center: true });
    medal(g, dir === 'ui' ? ui(name) : map(name), W * 0.74, H * 0.45, s.world ? 104 : 138);
  },
  /** Первая победа над зверем: как у босса — зверь потемнел и треснул. */
  kill(g, s) {
    backdrop(g, 'day', W * 0.27);
    confetti(g);
    const beast = sprite(bossFile(s.monster));
    if (beast) {
      const [w, h] = fit(beast, 400, 400);
      shadow(g, W * 0.69, w * 0.42);
      g.drawImage(defeated(beast, w, h), W * 0.69 - w / 2, GROUND + 6 - h);
    }
    sparkle(g, put(g, slime(s.slime), { x: W * 0.27, w: 330, h: 330 }));
  },
  /** Первое изделие: вещь на пьедестале в лучах, мастер — рядом. */
  craft(g, s) {
    backdrop(g, 'gold', W * 0.67);
    const feet = pedestal(g, W * 0.67, 340, 96);
    const item = KEY.test(String(s.item)) ? prop(`item_${s.item}`) : null;
    put(g, item || ui('menu/build'), { x: W * 0.67, y: feet, w: 350, h: 350 });
    for (const [x, y, r] of [[0.48, 0.2, 20], [0.86, 0.17, 26], [0.88, 0.5, 18]]) star(g, W * x, H * y, r, '#fff1b0', x);
    put(g, slime(s.slime), { x: W * 0.24, w: 310, h: 310 });
  },
  /** Земля ничья: руины усадьбы в тумане под дождём. */
  land_lost(g) {
    backdrop(g, 'rain');
    put(g, map('decor/marsh_2'), { x: W * 0.13, y: GROUND - 26, w: 230, h: 260 });
    put(g, ruins('manor'), { x: W * 0.53, w: 540, h: 460 });
    put(g, map('weather/cloud'), { x: W * 0.8, y: H * 0.17, w: 330, h: 200, center: true });
    put(g, map('weather/fog'), { x: W * 0.3, y: GROUND - 6, w: 640, h: 170, center: true, alpha: 0.85 });
    rain(g);
  },
  /** Титул: корона по рангу на главе рода, за ним — чем он правит. */
  title(g, s) {
    backdrop(g, 'royal');
    confetti(g);
    put(g, seatOf(s.rank), { x: W * 0.7, y: GROUND - 30, w: 470, h: 440 });
    put(g, ui('menu/realm'), { x: W * 0.09, y: GROUND - 10, w: 190, h: 260 });
    crownOn(g, `crown_${s.rank}`, put(g, slime(s.slime), { x: W * 0.32, w: 330, h: 330 }), 0.55);
  },
  /** Новое имя владения: держатель титула у стяга, над ним — грамота с именем; у барона короны нет. */
  land_renamed(g, s) {
    backdrop(g, 'dawn');
    confetti(g);
    put(g, seatOf(s.rank), { x: W * 0.77, y: GROUND - 34, w: 410, h: 400 });
    put(g, ui('menu/realm'), { x: W * 0.5, w: 230, h: 300 });
    put(g, prop('contract'), { x: W * 0.5, y: H * 0.24, w: 190, h: 190, center: true, turn: 0.08 });
    const at = put(g, slime(s.slime), { x: W * 0.22, w: 310, h: 310 });
    if (['county', 'duchy', 'kingdom'].includes(s.rank)) crownOn(g, `crown_${s.rank}`, at, 0.5);
  },
  /** Присяга: маленький вассал перед коронованным сюзереном, над ними — грамота. */
  oath(g, s) {
    backdrop(g, 'royal');
    const feet = pedestal(g, W * 0.71, 360, 70);
    crownOn(g, 'crown_county', put(g, rival(s.b), { x: W * 0.71, y: feet, w: 330, h: 330, flip: true, ground: false }), 0.5);
    put(g, slime(s.a), { x: W * 0.24, w: 240, h: 240, turn: 0.12 });
    put(g, prop('contract'), { x: W * 0.45, y: H * 0.34, w: 190, h: 190, center: true });
  },
  alliance(g, s) {
    backdrop(g, 'day');
    confetti(g);
    pair(g, s.a, s.b);
    put(g, prop('contract'), { x: W / 2, y: H * 0.45, w: 260, h: 260, center: true });
  },
  /** Страна получила имя: правитель в короне у своего стяга. */
  realm_named(g, s) {
    backdrop(g, 'gold');
    confetti(g);
    put(g, building({ kind: 'manor' }), { x: W * 0.78, y: GROUND - 34, w: 390, h: 380 });
    put(g, ui('menu/realm'), { x: W * 0.51, w: 240, h: 310 });
    crownOn(g, 'crown_county', put(g, slime(s.slime), { x: W * 0.23, w: 310, h: 310 }), 0.5);
  },
  war(g, s) {
    backdrop(g, 'war');
    lightning(g, 110, 0, 1.1);
    lightning(g, 850, 10, 0.95);
    pair(g, s.a, s.b, 300, 0.22);
    put(g, prop('swords'), { x: W / 2, y: H * 0.45, w: 300, h: 300, center: true });
  },
  /** Осада: усадьба горит, у стен — катапульта и нападающий. */
  siege(g, s) {
    backdrop(g, 'war', W * 0.7);
    put(g, building({ kind: 'manor' }), { x: W * 0.72, y: GROUND - 14, w: 470, h: 440 });
    flames(g, [[W * 0.6, GROUND - 190, 110], [W * 0.82, GROUND - 210, 130], [W * 0.9, GROUND - 10, 110]]);
    put(g, prop('catapult'), { x: W * 0.36, y: GROUND - 20, w: 250, h: 250 });
    put(g, slime(s.a), { x: W * 0.14, w: 220, h: 220 });
  },
  /** Усадьба пала: победитель со стягом у дымящихся руин. */
  war_captured(g, s) {
    backdrop(g, 'dusk');
    put(g, ruins('manor'), { x: W * 0.7, y: GROUND - 14, w: 480, h: 420 });
    flames(g, [[W * 0.58, GROUND - 40, 110], [W * 0.86, GROUND - 60, 130]]);
    put(g, ui('menu/realm'), { x: W * 0.42, y: GROUND - 6, w: 200, h: 280 });
    sparkle(g, put(g, slime(s.a), { x: W * 0.21, w: 310, h: 310 }));
  },
  /** Нападающих выбили: защитник у целой усадьбы, чужак уходит. */
  war_knocked_out(g, s) {
    backdrop(g, 'day', W * 0.65);
    confetti(g);
    put(g, building({ kind: 'manor' }), { x: W * 0.76, y: GROUND - 40, w: 420, h: 400 });
    sparkle(g, put(g, rival(s.b), { x: W * 0.5, w: 300, h: 300, flip: true }));
    put(g, dim(slime(s.a), 'rgba(40, 40, 70, 0.35)'), { x: W * 0.13, y: GROUND - 8, w: 175, h: 175, flip: true, turn: -0.14 });
  },
  war_peace(g, s) {
    backdrop(g, 'dawn');
    pair(g, s.a, s.b);
    put(g, prop('dove'), { x: W / 2, y: H * 0.33, w: 300, h: 260, center: true });
  },
  /** Деньги на войну кончились: нападающий у пустого кошеля под дождём. */
  war_exhausted(g, s) {
    backdrop(g, 'rain');
    put(g, map('weather/cloud'), { x: W * 0.33, y: H * 0.17, w: 380, h: 220, center: true });
    put(g, slime(s.a), { x: W * 0.33, w: 320, h: 320 });
    put(g, prop('empty_purse'), { x: W * 0.7, w: 270, h: 250 });
    rain(g);
  },
  /** Преступник: ночь, маска, на столбе — объявление о розыске. */
  outlaw(g, s) {
    backdrop(g, 'night');
    moon(g, W * 0.78, H * 0.18, 52);
    put(g, map('decor/marsh_2'), { x: W * 0.9, y: GROUND - 30, w: 210, h: 280 });
    put(g, prop('wanted'), { x: W * 0.66, y: GROUND, w: 300, h: 400 });
    const at = put(g, slime(s.slime), { x: W * 0.31, w: 350, h: 350 });
    // Маска — на глаза: у каждого характера они на своём месте; прорези маски — левее её середины (справа узел).
    const [ex, ey, gap] = EYES[s.slime?.temperament] || EYES.none;
    const mw = (at.w * gap) / 0.36;
    put(g, prop('mask'), { x: at.x + at.w * (ex - 0.5) + mw * 0.11, y: at.y - at.h * (1 - ey), w: mw, h: mw, center: true });
  },
  /** Наём: солнечное утро, новичок с договором у своего места работы. */
  hire(g, s) {
    backdrop(g, 'day', W * 0.65);
    confetti(g);
    put(g, building({ kind: s.building }) || building({ kind: 'manor' }), { x: W * 0.68, y: GROUND - 20, w: 500, h: 460 });
    const at = put(g, slime(s.slime), { x: W * 0.23, w: 290, h: 290 });
    put(g, prop('contract'), { x: W * 0.41, y: at.y - at.h * 0.98, w: 150, h: 150, center: true, turn: 0.1 });
  },
  /** Уволен: дождь, слайм с узелком уходит от тёмного здания. */
  fired(g, s) {
    backdrop(g, 'rain');
    put(g, dim(building({ kind: s.building }) || building({ kind: 'manor' }), 'rgba(30, 38, 62, 0.45)'), { x: W * 0.72, y: GROUND - 40, w: 430, h: 400 });
    put(g, map('weather/cloud'), { x: W * 0.27, y: H * 0.17, w: 380, h: 220, center: true });
    const at = put(g, slime(s.slime), { x: W * 0.26, w: 280, h: 280, turn: -0.06 });
    put(g, prop('bindle'), { x: at.x + at.w * 0.62, y: at.y, w: 170, h: 200 });
    rain(g);
  },
  /** Уволился сам: закат, лёгкая дорога с узелком. */
  quit(g, s) {
    backdrop(g, 'dusk', W * 0.25);
    put(g, building({ kind: s.building }) || building({ kind: 'manor' }), { x: W * 0.78, y: GROUND - 60, w: 330, h: 310 });
    const at = put(g, slime(s.slime), { x: W * 0.3, w: 320, h: 320 });
    put(g, prop('bindle'), { x: at.x + at.w * 0.62, y: at.y, w: 190, h: 220 });
  },
  /** Знание: библиотека и раскрытая книга в сиянии. */
  knowledge(g, s) {
    backdrop(g, 'study', W * 0.42);
    put(g, building({ kind: 'library' }), { x: W * 0.77, y: GROUND - 44, w: 400, h: 390 });
    const book = put(g, ui('menu2/guide'), { x: W * 0.43, w: 240, h: 210 });
    put(g, ui('res/inspiration'), { x: W * 0.43, y: book.y - book.h - 80, w: 150, h: 150, center: true });
    put(g, slime(s.slime), { x: W * 0.17, w: 270, h: 270 });
  },
  /** Новая пора: дерево, земля и небо сезона. */
  season(g, s) {
    const look = SEASON_LOOK_CARD[s.season] || SEASON_LOOK_CARD.summer;
    sky(g, W * 0.72, H * 0.3, look.sky);
    hill(g, look.ground);
    for (const [name, x, up, w, h] of look.decor) put(g, map(name), { x: W * x, y: GROUND - up, w, h });
    const cover = look.cover && map(look.cover);
    if (cover) {
      g.save();
      g.beginPath();
      g.ellipse(W / 2, H + 90, W * 0.75, 210, 0, 0, Math.PI * 2);
      g.clip();
      for (let x = 0; x < W; x += 260) g.drawImage(cover, x, GROUND - 74, 260, 200);
      g.restore();
    }
    put(g, ui(`res/season_${KEY.test(String(s.season)) ? s.season : 'summer'}`), { x: W * 0.72, y: H * 0.3, w: 230, h: 230, center: true });
    put(g, slime(s.slime), { x: W * 0.46, w: 230, h: 230 });
    if (look.rain) rain(g);
  }
};

/** Ключ картинки: одинаковая сцена загружается в Telegram один раз. */
function sceneKey(scene) {
  const { type, ...rest } = scene || {};
  const part = (v) => (v && typeof v === 'object' ? clean(v.temperament) : clean(v));
  return ['scene', clean(type), ...Object.keys(rest).sort().map((k) => part(rest[k]))].join('.');
}

/**
 * Картинка сцены летописи (GDD §8.2.3).
 * @param {{ type: string }} scene
 * @returns {Buffer|null} JPEG 960×640; неизвестная сцена или нет canvas — null
 */
function drawScene(scene) {
  if (!canvasLib || !Object.hasOwn(SCENES, String(scene?.type))) return null;
  const cv = canvasLib.createCanvas(W, H);
  const g = cv.getContext('2d');
  g.quality = 'best';
  SCENES[scene.type](g, scene);
  return cv.toBuffer('image/jpeg', { quality: 0.88 });
}

module.exports = { drawScene, sceneKey, SCENE_TYPES: Object.freeze(Object.keys(SCENES)) };
