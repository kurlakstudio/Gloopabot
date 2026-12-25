'use strict';

// Спрайты слаймов карты (GDD §15.5 «Цвета слаймов»; docs/art/map-assets.md §8): свои — портреты
// характеров сайта в синей гамме, чужие — цвет отношения. Запуск: node scripts/build-slime-sprites.js.
// Исходники: web/public/ui/portrait/<характер>.png, src/images/map/slimes/{self,other}.png.

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('canvas');
const { TEMPERAMENT_KEYS } = require('../src/constants/autoplay');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'src', 'images', 'map', 'slimes');
const SIZE = 256;
const FOOT = 470 / 512; // низ фигуры — точка опоры объектов карты

function toHsl(r, g, b) {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, s, l];
}

function toRgb(h, s, l) {
  const f = (n) => {
    const k = (n + (((h % 360) + 360) % 360) / 30) % 12;
    return Math.round(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

/** Перекрасить пиксели тоном from[0]…from[1]; to(h, s, l) → новый HSL. Остальное (одежда, вещи) не трогаем. */
async function recolor(source, target, from, to) {
  const img = await loadImage(source);
  const src = createCanvas(img.width, img.height);
  const sx = src.getContext('2d');
  sx.drawImage(img, 0, 0);
  const data = sx.getImageData(0, 0, img.width, img.height);
  const p = data.data;
  let [x0, y0, x1, y1] = [img.width, img.height, 0, 0];
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] < 8) continue;
    const x = (i / 4) % img.width;
    const y = Math.floor(i / 4 / img.width);
    if (p[i + 3] > 128) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const [h, s, l] = toHsl(p[i], p[i + 1], p[i + 2]);
    if (h < from[0] || h > from[1] || s < 0.12) continue;
    [p[i], p[i + 1], p[i + 2]] = toRgb(...to(h, s, l).map((v, k) => (k ? Math.min(1, v) : v)));
  }
  sx.putImageData(data, 0, 0);
  const w = x1 - x0 + 1;
  const h = y1 - y0 + 1;
  const k = Math.min((SIZE * 0.94) / w, (SIZE * FOOT) / h);
  const out = createCanvas(SIZE, SIZE);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, x0, y0, w, h, (SIZE - w * k) / 2, SIZE * FOOT - h * k, w * k, h * k);
  fs.writeFileSync(path.join(OUT, `${target}.png`), out.toBuffer('image/png'));
}

(async () => {
  for (const key of TEMPERAMENT_KEYS) {
    await recolor(path.join(ROOT, 'web', 'public', 'ui', 'portrait', `${key}.png`), `own_${key}`, [54, 150],
      (h, s, l) => [210 - (h - 75) * 0.5, s * 0.92, l + (1 - l) * 0.24]);
  }
  await recolor(path.join(OUT, 'self.png'), 'ally', [60, 200], (h, s, l) => [112 + (h - 150) * 0.3, s, l * 0.94]);
  await recolor(path.join(OUT, 'other.png'), 'stranger', [8, 60], (h, s, l) => [50 + (h - 30) * 0.35, s, l + (1 - l) * 0.12]);
  await recolor(path.join(OUT, 'other.png'), 'enemy', [8, 60], (h, s, l) => [356 + (h - 30) * 0.4, s * 0.92, l * 0.92]);
})().catch((err) => { console.error(err); process.exit(1); });
