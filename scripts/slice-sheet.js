#!/usr/bin/env node
'use strict';

// Нарезка листа значков на файлы (docs/art/ui-assets.md §1): лист — сетка C×R на прозрачном фоне.
// В каждой ячейке ищется непрозрачная область, значок обрезается по ней, ставится по центру
// квадрата size×size с полем и сохраняется как <out>/<key>.png.
//
//   node scripts/slice-sheet.js <лист.png> <out-dir> <cols>x<rows> key1,key2,… [size=256]
//
// Фон без прозрачности (ChatGPT иногда рисует белый фон или шахматку) — убирается заливкой от краёв
// ячейки: только светлый серо-белый фон, связанный с краем.

const fs = require('fs');
const path = require('path');
const { createCanvas, loadImage } = require('canvas');

const ALPHA_MIN = 24;     // ниже — прозрачный пиксель
const PAD = 0.08;         // поле вокруг значка — доля стороны

async function slice(file, outDir, grid, keys, size = 256) {
  const [cols, rows] = grid.split('x').map(Number);
  const img = await loadImage(file);
  const cw = img.width / cols;
  const ch = img.height / rows;
  fs.mkdirSync(outDir, { recursive: true });
  const written = [];
  keys.forEach((key, i) => {
    if (!key) return;
    const cx = (i % cols) * cw;
    const cy = Math.floor(i / cols) * ch;
    const cell = createCanvas(Math.round(cw), Math.round(ch));
    const ctx = cell.getContext('2d');
    ctx.drawImage(img, cx, cy, cw, ch, 0, 0, cell.width, cell.height);
    const data = ctx.getImageData(0, 0, cell.width, cell.height);
    const px = data.data;
    const W = cell.width;
    const H = cell.height;
    const corner = [px[0], px[1], px[2], px[3]];
    if (corner[3] > 200) {
      // Фон не прозрачный (белый или «нарисованная» шахматка): заливка от краёв ячейки — убирается только
      // фон, связанный с краем; светлые места внутри значка остаются. Край значка — мягкий.
      const bg = (o) => px[o] > 200 && px[o + 1] > 200 && px[o + 2] > 200 && Math.max(px[o], px[o + 1], px[o + 2]) - Math.min(px[o], px[o + 1], px[o + 2]) < 18;
      const seen = new Uint8Array(W * H);
      const stack = [];
      for (let x = 0; x < W; x++) { stack.push(x, (H - 1) * W + x); }
      for (let y = 0; y < H; y++) { stack.push(y * W, y * W + W - 1); }
      while (stack.length) {
        const p = stack.pop();
        if (seen[p]) continue;
        seen[p] = 1;
        const o = p * 4;
        if (!bg(o)) continue;
        px[o + 3] = 0;
        const x = p % W;
        const y = (p - x) / W;
        if (x > 0) stack.push(p - 1);
        if (x < W - 1) stack.push(p + 1);
        if (y > 0) stack.push(p - W);
        if (y < H - 1) stack.push(p + W);
      }
      // Мягкий край: непрозрачный пиксель рядом с убранным фоном — полупрозрачный.
      for (let p = 0; p < W * H; p++) {
        const o = p * 4;
        if (px[o + 3] === 0) continue;
        const x = p % W;
        const n = [p - 1, p + 1, p - W, p + W].filter((q) => q >= 0 && q < W * H && Math.abs((q % W) - x) <= 1);
        if (n.some((q) => px[q * 4 + 3] === 0) && bg(o)) px[o + 3] = 110;
      }
    }
    let minX = W; let minY = H; let maxX = -1; let maxY = -1;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const o = (y * W + x) * 4;
        if (px[o + 3] < ALPHA_MIN) continue;
        if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
    ctx.putImageData(data, 0, 0);
    if (maxX < 0) { console.warn(`пусто: ${key}`); return; }
    const w = maxX - minX + 1;
    const h = maxY - minY + 1;
    const inner = size * (1 - 2 * PAD);
    const k = inner / Math.max(w, h);
    const out = createCanvas(size, size);
    const octx = out.getContext('2d');
    octx.imageSmoothingQuality = 'high';
    octx.drawImage(cell, minX, minY, w, h, (size - w * k) / 2, (size - h * k) / 2, w * k, h * k);
    const target = path.join(outDir, `${key}.png`);
    fs.writeFileSync(target, out.toBuffer('image/png'));
    written.push(target);
  });
  return written;
}

if (require.main === module) {
  const [file, outDir, grid, keyList, size] = process.argv.slice(2);
  if (!file || !outDir || !/^\d+x\d+$/.test(grid || '') || !keyList) {
    console.error('node scripts/slice-sheet.js <лист.png> <out-dir> <cols>x<rows> key1,key2,… [size]');
    process.exit(1);
  }
  slice(file, outDir, grid, keyList.split(','), Number(size) || 256)
    .then((w) => console.log(`записано: ${w.length}\n${w.join('\n')}`))
    .catch((err) => { console.error(err); process.exit(1); });
}

module.exports = { slice };
