'use strict';

// Сезон и погода на картинке карты (GDD §3.11; docs/art/map-assets.md, §8а).
// Сезон — перекраска зелени (recolorPixels) и слой поверх клеток (в mapRenderer.drawTile);
// погода — эффекты поверх всего кадра; плашка — сезон и погода словами в верхней части листа.
// Только оформление: на игру не влияет. Без PNG всё деградирует до кода.

const { SEASON_LOOK } = require('../constants/map-render');

// ── Перекраска ──────────────────────────────────────────────────────────────

function rgbToHsl(r, g, b) {
  const mx = Math.max(r, g, b);
  const mn = Math.min(r, g, b);
  const l = (mx + mn) / 2;
  if (mx === mn) return [0, 0, l];
  const d = mx - mn;
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  let h;
  if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const hh = h / 360;
  return [f(hh + 1 / 3), f(hh), f(hh - 1 / 3)];
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * Перекраска RGBA-пикселей по сезону (на месте). Зелень (60°–170°) тянется к look.pull.to,
 * насыщенность × look.sat, светлота + look.light. Прозрачные и серые пиксели не трогаются.
 */
function recolorPixels(data, look) {
  if (!look) return data;
  const sat = look.sat ?? 1;
  const light = look.light ?? 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    let [h, s, l] = rgbToHsl(data[i] / 255, data[i + 1] / 255, data[i + 2] / 255);
    if (s < 0.08) continue;
    if (look.pull && h >= 60 && h <= 170) h += (look.pull.to - h) * look.pull.k;
    s = clamp01(s * sat);
    l = clamp01(l + light);
    const [r, g, b] = hslToRgb(h, s, l);
    data[i] = Math.round(r * 255);
    data[i + 1] = Math.round(g * 255);
    data[i + 2] = Math.round(b * 255);
  }
  return data;
}

// ── Погода поверх кадра ─────────────────────────────────────────────────────

/** Общий тон кадра по сезону (поверх острова, под подписями). */
function drawSeasonGrade(ctx, scene) {
  const { width: W, height: H } = scene;
  const grade = {
    spring: ['soft-light', 'rgba(150, 230, 170, 0.12)'],
    summer: ['overlay', 'rgba(255, 196, 100, 0.12)'],
    autumn: ['overlay', 'rgba(255, 150, 70, 0.10)'],
    winter: ['multiply', 'rgba(165, 178, 196, 0.30)']
  }[scene.climate.season];
  if (!grade) return;
  ctx.save();
  ctx.globalCompositeOperation = grade[0];
  ctx.fillStyle = grade[1];
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

function streaks(ctx, rand, W, H, count, alpha, len) {
  ctx.save();
  ctx.strokeStyle = `rgba(215, 228, 255, ${alpha})`;
  ctx.lineWidth = 1.2;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const x = rand() * (W + 200) - 50;
    const y = rand() * H;
    const l = len * (0.7 + rand() * 0.6);
    ctx.moveTo(x, y);
    ctx.lineTo(x - l * 0.28, y + l);
  }
  ctx.stroke();
  ctx.restore();
}

/** Круги от капель на воде. */
function ripples(ctx, scene, rand) {
  ctx.save();
  ctx.strokeStyle = 'rgba(230, 242, 255, 0.45)';
  ctx.lineWidth = 1;
  for (const t of scene.tiles) {
    if (t.terrain !== 'river' && t.terrain !== 'sea' && !t.flooded) continue;
    for (let i = 0; i < 7; i++) {
      const x = t.x + (rand() - 0.5) * 110;
      const y = t.y + (rand() - 0.5) * 50;
      const r = 3 + rand() * 6;
      ctx.beginPath();
      ctx.ellipse(x, y, r, r * 0.45, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }
  ctx.restore();
}

function lightning(ctx, rand, W, yFrom, yTo) {
  // Сбоку от острова, чтобы не перечёркивать клетку слайма.
  let x = W * (rand() < 0.5 ? 0.06 + rand() * 0.12 : 0.82 + rand() * 0.12);
  const pts = [[x, yFrom]];
  const steps = 9;
  for (let i = 1; i <= steps; i++) {
    x += (rand() - 0.5) * 60;
    pts.push([x, yFrom + ((yTo - yFrom) * i) / steps]);
  }
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.10)';
  ctx.fillRect(0, 0, W, yTo + 200);
  ctx.globalCompositeOperation = 'source-over';
  ctx.shadowColor = 'rgba(190, 215, 255, 1)';
  ctx.shadowBlur = 22;
  ctx.strokeStyle = '#ffffff';
  ctx.lineJoin = 'round';
  for (const w of [5, 2]) {
    ctx.lineWidth = w;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
    ctx.stroke();
  }
  ctx.restore();
}

/** Ряд туч сверху листа (PNG weather/cloud, иначе — серые эллипсы). */
function stormClouds(ctx, W, rand, loadAsset, top) {
  const cloud = loadAsset('weather/cloud');
  // PNG вписан в квадрат по низу: туча занимает нижние 2/3 — поднимаем, чтобы не закрыть остров.
  for (let i = 0; i < 5; i++) {
    const w = 190 + rand() * 60;
    const x = -80 + i * (W / 4) + (rand() - 0.5) * 50;
    const y = top - w * 0.6 + (rand() - 0.5) * 20;
    ctx.save();
    ctx.globalAlpha = 0.93;
    if (cloud) ctx.drawImage(cloud, x, y, w, w * (cloud.height / cloud.width));
    else {
      ctx.fillStyle = 'rgba(70, 78, 95, 0.85)';
      ctx.beginPath();
      ctx.ellipse(x + w / 2, y + w * 0.3, w / 2, w * 0.18, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }
}

function fogBanks(ctx, scene, rand, loadAsset) {
  const { width: W, height: H } = scene;
  ctx.save();
  ctx.fillStyle = 'rgba(236, 236, 230, 0.16)';
  ctx.fillRect(0, 0, W, H);
  // Гуще к краям листа: середина (слайм) видна, даль тонет.
  const g = ctx.createRadialGradient(W / 2, scene.climateCenterY, 160, W / 2, scene.climateCenterY, Math.max(W, H) * 0.62);
  g.addColorStop(0, 'rgba(238, 238, 232, 0)');
  g.addColorStop(1, 'rgba(238, 238, 232, 0.78)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const fog = loadAsset('weather/fog');
  if (fog) {
    for (let i = 0; i < 11; i++) {
      const w = 520 + rand() * 380;
      const h = w * (fog.height / fog.width) * (0.8 + rand() * 0.5);
      ctx.globalAlpha = 0.45 + rand() * 0.35;
      ctx.drawImage(fog, rand() * W - w / 2, scene.climateCenterY - 380 + i * 75 + (rand() - 0.5) * 40, w, h);
    }
  }
  ctx.restore();
}

function sunRays(ctx, W, H, warm) {
  ctx.save();
  ctx.globalCompositeOperation = 'screen';
  const color = warm ? '255, 226, 150' : '255, 246, 210';
  for (let i = 0; i < 5; i++) {
    const a = (25 + i * 9) * (Math.PI / 180);
    const len = Math.max(W, H) * 1.2;
    const half = 0.035 + (i % 2) * 0.02;
    const g = ctx.createLinearGradient(0, 0, Math.cos(a) * len, Math.sin(a) * len);
    g.addColorStop(0, `rgba(${color}, 0.22)`);
    g.addColorStop(1, `rgba(${color}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-40, -40);
    ctx.lineTo(Math.cos(a - half) * len, Math.sin(a - half) * len);
    ctx.lineTo(Math.cos(a + half) * len, Math.sin(a + half) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function heatGlare(ctx, W, H) {
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = 'rgba(255, 170, 60, 0.16)';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'screen';
  const g = ctx.createRadialGradient(W - 90, 90, 10, W - 90, 90, 520);
  g.addColorStop(0, 'rgba(255, 245, 205, 0.75)');
  g.addColorStop(1, 'rgba(255, 245, 205, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

/** Иней в углах листа: белая дымка и мелкие снежинки-звёздочки. */
function frostCorners(ctx, W, H, rand) {
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.fillStyle = 'rgba(170, 205, 245, 0.22)';
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';
  for (const [cx, cy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, 230);
    g.addColorStop(0, 'rgba(245, 250, 255, 0.75)');
    g.addColorStop(1, 'rgba(245, 250, 255, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - 230, cy - 230, 460, 460);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.2;
    for (let i = 0; i < 14; i++) {
      const r = rand() * 170;
      const a = rand() * Math.PI * 2;
      const x = cx + Math.cos(a) * r;
      const y = cy + Math.sin(a) * r;
      const s = 3 + rand() * 6;
      ctx.beginPath();
      for (let k = 0; k < 3; k++) {
        const b = (k * Math.PI) / 3;
        ctx.moveTo(x - Math.cos(b) * s, y - Math.sin(b) * s);
        ctx.lineTo(x + Math.cos(b) * s, y + Math.sin(b) * s);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Сезонный тон и погода поверх острова (под значками, подписями и плашкой).
 * @param {object} deps { loadAsset, seededRandom }
 */
function drawAtmosphere(ctx, scene, deps) {
  drawAtmosphereTint(ctx, scene);
  drawAtmosphereEffects(ctx, scene, deps);
}

// Затемнение кадра непогодой (multiply): цвет и сила.
const WEATHER_SHADE = {
  rain: [150, 165, 190, 0.35],
  storm: [110, 120, 150, 0.5]
};

/**
 * Тон кадра: сезон и затемнение непогодой — заливки на весь кадр. Слой земли для сайта (layer
 * 'ground') рисует только его, а объекты в браузере красятся frameTint — тем же умножением.
 */
function drawAtmosphereTint(ctx, scene) {
  const c = scene.climate;
  if (!c) return;
  drawSeasonGrade(ctx, scene);
  const shade = WEATHER_SHADE[c.weather];
  if (!shade) return;
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = `rgba(${shade[0]}, ${shade[1]}, ${shade[2]}, ${shade[3]})`;
  ctx.fillRect(0, 0, scene.width, scene.height);
  ctx.restore();
}

/** Погода поверх кадра без заливок тона: лучи, рябь, струи, тучи, молния, туман, марево, иней. */
function drawAtmosphereEffects(ctx, scene, { loadAsset, seededRandom }) {
  const c = scene.climate;
  if (!c) return;
  const { width: W, height: H } = scene;
  const rand = seededRandom((Math.floor(c.weatherFrom / 1000) ^ Math.imul(scene.center.q + 7, 2654435761) ^ scene.center.r) >>> 0);
  const top = scene.climateTop ?? 120;
  if (c.weather === 'clear') sunRays(ctx, W, H, c.season === 'summer');
  else if (c.weather === 'rain') {
    ripples(ctx, scene, rand);
    streaks(ctx, rand, W, H, 520, 0.32, 26);
  } else if (c.weather === 'storm') {
    ripples(ctx, scene, rand);
    stormClouds(ctx, W, rand, loadAsset, top);
    lightning(ctx, rand, W, top + 70, top + 200);
    streaks(ctx, rand, W, H, 950, 0.38, 32);
  } else if (c.weather === 'fog') fogBanks(ctx, scene, rand, loadAsset);
  else if (c.weather === 'heat') heatGlare(ctx, W, H);
  else if (c.weather === 'frost') frostCorners(ctx, W, H, rand);
}

// Сезонный тон, которым красится объект поверх (multiply): зимой — холодный; тёплые тона весны,
// лета и осени — overlay/soft-light с силой ~0,1, на объектах почти не видны — без окраски.
const SEASON_SHADE = { winter: [165, 178, 196, 0.30] };

/**
 * Цвет умножения для объектов, которые сайт рисует поверх слоя земли (спрайты в браузере): то же,
 * что заливки drawAtmosphereTint делают с объектами на полной картинке. Белый — без окраски.
 * @returns {string} '#rrggbb'
 */
function frameTint(climate) {
  const k = [1, 1, 1];
  for (const shade of [SEASON_SHADE[climate?.season], WEATHER_SHADE[climate?.weather]]) {
    if (!shade) continue;
    for (let i = 0; i < 3; i++) k[i] *= 1 - shade[3] + (shade[3] * shade[i]) / 255;
  }
  return `#${k.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
}

// ── Значки плашки (рисунок кодом: эмодзи canvas не рисует) ──────────────────

function sun(ctx, x, y, r, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2.5;
  ctx.lineCap = 'round';
  for (let i = 0; i < 8; i++) {
    const a = (i * Math.PI) / 4;
    ctx.beginPath();
    ctx.moveTo(x + Math.cos(a) * r * 0.75, y + Math.sin(a) * r * 0.75);
    ctx.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.arc(x, y, r * 0.5, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
}

function cloudShape(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x - r * 0.45, y + r * 0.1, r * 0.42, 0, Math.PI * 2);
  ctx.arc(x + r * 0.05, y - r * 0.18, r * 0.52, 0, Math.PI * 2);
  ctx.arc(x + r * 0.5, y + r * 0.12, r * 0.38, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillRect(x - r * 0.45, y + r * 0.1, r * 0.95, r * 0.4);
}

function drop(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(x, y - r);
  ctx.bezierCurveTo(x + r * 0.9, y + r * 0.1, x + r * 0.55, y + r, x, y + r);
  ctx.bezierCurveTo(x - r * 0.55, y + r, x - r * 0.9, y + r * 0.1, x, y - r);
  ctx.fill();
}

function drawSeasonIcon(ctx, key, x, y, r) {
  ctx.save();
  if (key === 'spring') {
    ctx.fillStyle = '#f4a7c6';
    for (let i = 0; i < 5; i++) {
      const a = (i * 2 * Math.PI) / 5 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r * 0.45, y + Math.sin(a) * r * 0.45, r * 0.38, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#f7d046';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.25, 0, Math.PI * 2);
    ctx.fill();
  } else if (key === 'summer') sun(ctx, x, y, r, '#f2b52b');
  else if (key === 'autumn') {
    ctx.fillStyle = '#d9692a';
    ctx.beginPath();
    ctx.ellipse(x, y - r * 0.1, r * 0.55, r * 0.8, Math.PI / 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#7a3e16';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - r * 0.45, y + r * 0.75);
    ctx.lineTo(x + r * 0.35, y - r * 0.6);
    ctx.stroke();
  } else {
    // Зима в Междуречье — дожди.
    cloudShape(ctx, x, y - r * 0.25, r * 0.8, '#8a98ab');
    drop(ctx, x - r * 0.3, y + r * 0.6, r * 0.22, '#4f8fd6');
    drop(ctx, x + r * 0.3, y + r * 0.7, r * 0.22, '#4f8fd6');
  }
  ctx.restore();
}

function drawWeatherIcon(ctx, key, x, y, r) {
  ctx.save();
  if (key === 'clear') sun(ctx, x, y, r, '#f2b52b');
  else if (key === 'heat') {
    sun(ctx, x, y - r * 0.15, r * 0.85, '#ef7a2a');
    ctx.strokeStyle = '#ef7a2a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x - r * 0.7, y + r * 0.85);
    ctx.quadraticCurveTo(x - r * 0.35, y + r * 0.65, x, y + r * 0.85);
    ctx.quadraticCurveTo(x + r * 0.35, y + r * 1.05, x + r * 0.7, y + r * 0.85);
    ctx.stroke();
  } else if (key === 'rain' || key === 'storm') {
    cloudShape(ctx, x, y - r * 0.25, r * 0.85, key === 'storm' ? '#5d6678' : '#8a98ab');
    if (key === 'storm') {
      ctx.fillStyle = '#f7d046';
      ctx.beginPath();
      ctx.moveTo(x + r * 0.05, y + r * 0.05);
      ctx.lineTo(x - r * 0.3, y + r * 0.6);
      ctx.lineTo(x, y + r * 0.55);
      ctx.lineTo(x - r * 0.15, y + r * 1.05);
      ctx.lineTo(x + r * 0.35, y + r * 0.4);
      ctx.lineTo(x + r * 0.05, y + r * 0.45);
      ctx.closePath();
      ctx.fill();
    } else {
      for (const dx of [-0.4, 0, 0.4]) drop(ctx, x + dx * r, y + r * 0.68, r * 0.18, '#4f8fd6');
    }
  } else if (key === 'fog') {
    ctx.strokeStyle = '#9aa3ad';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.moveTo(x - r * 0.8 + (i === 0 ? r * 0.2 : 0), y + i * r * 0.45);
      ctx.lineTo(x + r * 0.8 - (i === 1 ? r * 0.3 : 0), y + i * r * 0.45);
      ctx.stroke();
    }
  } else if (key === 'frost') {
    ctx.strokeStyle = '#5aa6e0';
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      const b = (k * Math.PI) / 3 + Math.PI / 2;
      ctx.beginPath();
      ctx.moveTo(x - Math.cos(b) * r * 0.85, y - Math.sin(b) * r * 0.85);
      ctx.lineTo(x + Math.cos(b) * r * 0.85, y + Math.sin(b) * r * 0.85);
      ctx.stroke();
    }
  }
  ctx.restore();
}

/**
 * Плашка «Весна, день 2 / Дождь до 16:00» вверху листа, со значками сезона и погоды.
 * @param {object} deps { font, ink }
 */
function drawClimateBadge(ctx, scene, { font, ink }) {
  const c = scene.climate;
  if (!c || !c.lines?.length) return;
  const x = scene.width / 2;
  const y = scene.climateTop ?? 70;
  ctx.save();
  ctx.font = `bold 24px ${font}`;
  const w1 = ctx.measureText(c.lines[0]).width;
  ctx.font = `italic 20px ${font}`;
  const w2 = ctx.measureText(c.lines[1] || '').width;
  const iconR = 22;
  const w = Math.max(w1, w2) + 2 * (iconR * 2 + 26);
  const h = 76;
  ctx.shadowColor = 'rgba(40, 25, 10, 0.35)';
  ctx.shadowBlur = 10;
  ctx.shadowOffsetY = 3;
  ctx.fillStyle = 'rgba(247, 239, 216, 0.96)';
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x - w / 2, y - h / 2, w, h, 14);
  else ctx.rect(x - w / 2, y - h / 2, w, h);
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = `rgba(${ink}, 0.85)`;
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.lineWidth = 1;
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x - w / 2 + 5, y - h / 2 + 5, w - 10, h - 10, 10);
  else ctx.rect(x - w / 2 + 5, y - h / 2 + 5, w - 10, h - 10);
  ctx.stroke();
  drawSeasonIcon(ctx, c.season, x - w / 2 + 20 + iconR, y, iconR);
  drawWeatherIcon(ctx, c.weather, x + w / 2 - 20 - iconR, y, iconR);
  ctx.fillStyle = '#3d2b18';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = `bold 24px ${font}`;
  ctx.fillText(c.lines[0], x, y - 14);
  ctx.font = `italic 20px ${font}`;
  ctx.fillText(c.lines[1] || '', x, y + 16);
  ctx.restore();
}

module.exports = { recolorPixels, drawAtmosphere, drawAtmosphereTint, drawAtmosphereEffects, frameTint, drawClimateBadge, SEASON_LOOK };
