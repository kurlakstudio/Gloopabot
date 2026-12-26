'use strict';

// Картинка босса для летописи мира (GDD §8.2.3): спрайт на фоне. Telegram сжимает фото в JPEG и теряет
// прозрачность, поэтому голый спрайт не шлём. Без модуля canvas или без спрайта — null: уйдёт текст.

const fs = require('fs');
const path = require('path');

let canvasLib = null;
try { canvasLib = require('canvas'); } catch (err) { canvasLib = null; }

const DIR = path.join(__dirname, '..', 'images', 'map', 'monsters');
const W = 960;
const H = 640;
const SIZE = 560;

function spriteFile(bossKey) {
  if (!/^[a-z_]+$/.test(String(bossKey))) return null;
  // Нет отдельной картинки молодого — берём взрослого.
  return [bossKey, String(bossKey).replace(/_young$/, '')].map((k) => path.join(DIR, `${k}.png`)).find((f) => fs.existsSync(f)) || null;
}

/** Нижняя непрозрачная строка спрайта (доля высоты) — чтобы босс стоял на тени, а не висел. */
function footOf(img) {
  const cv = canvasLib.createCanvas(img.width, img.height);
  const g = cv.getContext('2d');
  g.drawImage(img, 0, 0);
  const { data } = g.getImageData(0, 0, img.width, img.height);
  for (let i = data.length - 1; i > 0; i -= 4) if (data[i] > 40) return Math.ceil((i + 1) / 4 / img.width) / img.height;
  return 1;
}

/** @returns {Buffer|null} JPEG 960×640 */
function drawBossCard(bossKey) {
  const file = canvasLib && spriteFile(bossKey);
  if (!file) return null;
  const img = new canvasLib.Image();
  img.src = fs.readFileSync(file);
  const cv = canvasLib.createCanvas(W, H);
  const g = cv.getContext('2d');
  const sky = g.createRadialGradient(W / 2, H * 0.42, 40, W / 2, H * 0.5, W * 0.62);
  sky.addColorStop(0, '#f7e3a8');
  sky.addColorStop(0.5, '#9fbf78');
  sky.addColorStop(1, '#3f6350');
  g.fillStyle = sky;
  g.fillRect(0, 0, W, H);
  // Лучи за спиной босса и холм под ногами.
  g.save();
  g.translate(W / 2, H * 0.48);
  g.fillStyle = 'rgba(255, 246, 210, 0.13)';
  for (let i = 0; i < 12; i++) {
    g.rotate(Math.PI / 6);
    g.beginPath();
    g.moveTo(0, 0);
    g.lineTo(W, -70);
    g.lineTo(W, 70);
    g.fill();
  }
  g.restore();
  g.fillStyle = '#4f7a45';
  g.beginPath();
  g.ellipse(W / 2, H + 90, W * 0.75, 210, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = 'rgba(20, 35, 20, 0.35)';
  g.beginPath();
  g.ellipse(W / 2, H - 48, 200, 26, 0, 0, Math.PI * 2);
  g.fill();
  g.drawImage(img, (W - SIZE) / 2, H - 38 - SIZE * footOf(img), SIZE, SIZE);
  return cv.toBuffer('image/jpeg', { quality: 0.88 });
}

module.exports = { drawBossCard };
