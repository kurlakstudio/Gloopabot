'use strict';

// Картинки для летописи мира (GDD §8.2.3). Постройка: стройка или готовое здание. Босс: «проснулся» — босс в полный рост в тревожных сумерках;
// «повержен» — солнечная поляна, босс лежит, рядом слайм-победитель. Telegram сжимает фото в JPEG и теряет
// прозрачность, поэтому голый спрайт не шлём. Без модуля canvas или без спрайта — null: уйдёт текст.

const fs = require('fs');
const path = require('path');
const { slimeAsset } = require('../sim/relation');

let canvasLib = null;
try { canvasLib = require('canvas'); } catch (err) { canvasLib = null; }

const DIR = path.join(__dirname, '..', 'images', 'map');
const W = 960;
const H = 640;
const GROUND = H - 48; // линия ног

const existing = (assets) => assets.map((a) => path.join(DIR, `${a}.png`)).find((f) => fs.existsSync(f)) || null;

function bossFile(bossKey) {
  if (!/^[a-z_]+$/.test(String(bossKey))) return null;
  // Нет отдельной картинки молодого — берём взрослого.
  return existing([`monsters/${bossKey}`, `monsters/${String(bossKey).replace(/_young$/, '')}`]);
}

/** Облик победителя: пока — по характеру; появятся свои облики слаймов — подставить их здесь. */
function winnerFile(winner) {
  return winner ? existing([slimeAsset('own', winner.temperament), 'slimes/self']) : null;
}

/** Картинка постройки: стройка — своя у каждого вида (нет — общая), готовая — buildings/<вид>. */
function buildingFile({ kind, site = false }) {
  if (!/^[a-z_]+$/.test(String(kind))) return null;
  return existing(site ? [`buildings/site/${kind}`, 'buildings/_site'] : [`buildings/${kind}`]);
}
const buildingKey = ({ kind, site = false }) => `building.${kind}${site ? '.site' : ''}`;

/** Ключ картинки: одинаковые сцены загружаются в Telegram один раз. */
function cardKey(bossKey, { scene = 'spawn', winner = null } = {}) {
  return scene === 'victory' ? `${bossKey}.victory.${winner ? slimeAsset('own', winner.temperament).split('/').pop() : 'none'}` : bossKey;
}

/** Спрайт, обрезанный по непрозрачному, — чтобы стоял на земле, а не висел. */
function trimmed(file) {
  const img = new canvasLib.Image();
  img.src = fs.readFileSync(file);
  const cv = canvasLib.createCanvas(img.width, img.height);
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, img.width, img.height);
  let [x0, y0, x1, y1] = [img.width, img.height, 0, 0];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (data[(y * img.width + x) * 4 + 3] <= 40) continue;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  const out = canvasLib.createCanvas(Math.max(1, x1 - x0 + 1), Math.max(1, y1 - y0 + 1));
  out.getContext('2d').drawImage(img, -x0, -y0);
  return out;
}

/** Размер спрайта, вписанный в w×h. */
const fit = (img, w, h) => { const k = Math.min(w / img.width, h / img.height); return [img.width * k, img.height * k]; };

function sky(g, x, y, stops) {
  const grad = g.createRadialGradient(x, y, 40, x, H * 0.5, W * 0.65);
  for (const [at, color] of stops) grad.addColorStop(at, color);
  g.fillStyle = grad;
  g.fillRect(0, 0, W, H);
}
function ellipse(g, x, y, rx, ry, color) {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  g.fill();
}
const hill = (g, color) => ellipse(g, W / 2, H + 90, W * 0.75, 210, color);
const shadow = (g, x, rx) => ellipse(g, x, GROUND, rx, 24, 'rgba(15, 25, 20, 0.38)');

function rays(g, x, y, color) {
  g.save();
  g.translate(x, y);
  g.fillStyle = color;
  for (let i = 0; i < 12; i++) {
    g.rotate(Math.PI / 6);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(W, -70);
    g.lineTo(W, 70);
    g.fill();
  }
  g.restore();
}
function star(g, x, y, r, color, turn = 0) {
  g.fillStyle = color;
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = turn - Math.PI / 2 + (i * Math.PI) / 5;
    const d = i % 2 ? r * 0.45 : r;
    g.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
  }
  g.closePath();
  g.fill();
}
function lightning(g, x, y, s) {
  g.fillStyle = 'rgba(255, 238, 190, 0.8)';
  g.beginPath();
  for (const [dx, dy] of [[0, 0], [26, 0], [8, 70], [34, 70], [-22, 190], [-4, 96], [-28, 96]]) g.lineTo(x + dx * s, y + dy * s);
  g.closePath();
  g.fill();
}

/** Конфетти: место и цвет — от номера, картинка всегда одна и та же. */
function confetti(g) {
  const colors = ['#ff6f61', '#ffd34e', '#6ec6ff', '#c78bff', '#ffffff'];
  for (let i = 0; i < 70; i++) {
    g.save();
    g.translate((i * 137.5) % W, (i * i * 7.3 + i * 31) % (H * 0.62));
    g.rotate(i);
    g.fillStyle = colors[i % colors.length];
    g.fillRect(-6, -3, 12, 6);
    g.restore();
  }
}

/** Босс проснулся: сумерки, багровое зарево, молнии. */
function drawSpawn(g, boss) {
  sky(g, W / 2, H * 0.55, [[0, '#ff9a52'], [0.35, '#a8434a'], [0.75, '#4a2a55'], [1, '#1e1a38']]);
  rays(g, W / 2, H * 0.55, 'rgba(255, 170, 90, 0.08)');
  lightning(g, 130, 0, 1.25);
  lightning(g, 820, 20, 1);
  hill(g, '#2f3a3a');
  const [w, h] = fit(boss, 640, 560);
  shadow(g, W / 2, w * 0.42);
  g.drawImage(boss, (W - w) / 2, GROUND + 8 - h, w, h);
}

/** Босс повержен: ясный день, босс лежит на боку со звёздами над головой, победитель — впереди. */
function drawVictory(g, boss, winner) {
  const x = winner ? W * 0.63 : W / 2; // где лежит босс
  sky(g, winner ? W * 0.27 : W / 2, H * 0.5, [[0, '#fff3c0'], [0.45, '#a9d08a'], [1, '#4f8f8a']]);
  rays(g, winner ? W * 0.27 : W / 2, H * 0.55, 'rgba(255, 250, 215, 0.2)');
  hill(g, '#5f9a4c');
  confetti(g);
  // Лежит на боку: после поворота высота спрайта становится шириной.
  const [w, h] = fit(boss, 330, 480);
  shadow(g, x, h * 0.46);
  g.save();
  g.translate(x, GROUND + 6 - w / 2);
  g.rotate(Math.PI / 2);
  g.drawImage(boss, -w / 2, -h / 2, w, h);
  g.restore();
  for (let i = 0; i < 3; i++) star(g, x + h * 0.36 + (i - 1) * 46, GROUND - w - 14 - (i === 1 ? 22 : 0), 19, '#ffe066', i);
  if (!winner) return;
  const [sw, sh] = fit(winner, 275, 290);
  const sx = W * 0.24;
  shadow(g, sx, sw * 0.44);
  g.drawImage(winner, sx - sw / 2, GROUND + 10 - sh, sw, sh);
  for (const [dx, dy, r] of [[-0.62, -0.8, 20], [0.6, -0.95, 26], [0, -1.16, 32]]) star(g, sx + sw * dx, GROUND + sh * dy, r, '#ffd34e', dx);
}

/** Закладка — утро над стройкой; готово — ясный день, лучи и конфетти. */
function drawBuilding(g, img, site) {
  if (site) sky(g, W / 2, H * 0.5, [[0, '#fff0cf'], [0.5, '#f0c793'], [1, '#8fa9b8']]);
  else {
    sky(g, W / 2, H * 0.45, [[0, '#fff6cf'], [0.5, '#a5d7e8'], [1, '#5a9fc4']]);
    rays(g, W / 2, H * 0.5, 'rgba(255, 252, 225, 0.2)');
  }
  hill(g, site ? '#a98a5c' : '#6aa552');
  if (!site) confetti(g);
  const [w, h] = fit(img, 620, 540);
  shadow(g, W / 2, w * 0.46);
  g.drawImage(img, (W - w) / 2, GROUND + 14 - h, w, h);
}

/**
 * Картинка постройки для летописи (GDD §8.2.3).
 * @param {{ kind: string, site?: boolean }} building site — только заложена
 * @returns {Buffer|null} JPEG 960×640
 */
function drawBuildingCard(building) {
  const file = canvasLib && buildingFile(building);
  if (!file) return null;
  const cv = canvasLib.createCanvas(W, H);
  drawBuilding(cv.getContext('2d'), trimmed(file), Boolean(building.site));
  return cv.toBuffer('image/jpeg', { quality: 0.88 });
}

/**
 * @param {string} bossKey вид босса
 * @param {{ scene?: 'spawn'|'victory', winner?: { temperament: string|null }|null }} [opts]
 * @returns {Buffer|null} JPEG 960×640
 */
function drawBossCard(bossKey, { scene = 'spawn', winner = null } = {}) {
  const file = canvasLib && bossFile(bossKey);
  if (!file) return null;
  const cv = canvasLib.createCanvas(W, H);
  const g = cv.getContext('2d');
  g.quality = 'best'; // облики слаймов мельче картинки — без ступенек
  const slime = scene === 'victory' ? winnerFile(winner) : null;
  if (scene === 'victory') drawVictory(g, trimmed(file), slime && trimmed(slime));
  else drawSpawn(g, trimmed(file));
  return cv.toBuffer('image/jpeg', { quality: 0.88 });
}

module.exports = { drawBossCard, cardKey, drawBuildingCard, buildingKey };
