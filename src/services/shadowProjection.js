'use strict';

/**
 * Спроецированная тень объекта по его силуэту — как на ферме (Farm-tg `src/services/shadowProjection.js`):
 * силуэт спрайта заливается тёмным, наклоняется (shear) и сплющивается к земле (flatten) от точки
 * контакта (нижний непрозрачный ряд), края смягчаются. Рисует mapRenderer под объектами карты.
 */

/** Нижняя (max Y) строка с непрозрачным пикселем — точка контакта объекта с землёй. */
function contentBottom(cnv, w, h) {
  const data = cnv.getContext('2d').getImageData(0, 0, w, h).data;
  for (let y = h - 1; y >= 0; y--) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 16) return y + 1;
    }
  }
  return h;
}

/** Дешёвое размытие: даунскейл → апскейл со сглаживанием. */
function softenCanvas(canvasLib, src, radius) {
  if (!radius) return src;
  const w = src.width;
  const h = src.height;
  const f = Math.max(2, Math.round(radius));
  const small = canvasLib.createCanvas(Math.max(1, Math.round(w / f)), Math.max(1, Math.round(h / f)));
  const sc = small.getContext('2d');
  sc.imageSmoothingEnabled = true;
  sc.drawImage(src, 0, 0, small.width, small.height);
  const out = canvasLib.createCanvas(w, h);
  const oc = out.getContext('2d');
  oc.imageSmoothingEnabled = true;
  oc.drawImage(small, 0, 0, w, h);
  return out;
}

/**
 * Тень из картинки объекта. @returns {{canvas, bottom}} холст 2·w × h (тень уходит вправо) и
 * точка контакта (доля высоты) — рисовать в (x объекта, y объекта) размером 2·W × H.
 * @param {object} canvasLib модуль `canvas`
 * @param {Image|Canvas} img картинка объекта (прозрачный фон)
 * @param {{shear: number, flatten: number, blur: number}} proj
 * @param {number} size высота холста тени, px (тени считаются в уменьшенном размере)
 */
function projectShadow(canvasLib, img, proj, size) {
  const ch = size;
  const cw = Math.max(1, Math.round((img.width / img.height) * size));
  const comp = canvasLib.createCanvas(cw, ch);
  const cc = comp.getContext('2d');
  cc.drawImage(img, 0, 0, cw, ch);
  cc.globalCompositeOperation = 'source-in';
  cc.fillStyle = 'rgb(28, 22, 14)';
  cc.fillRect(0, 0, cw, ch);
  const cb = contentBottom(comp, cw, ch);
  const raw = canvasLib.createCanvas(cw * 2, ch);
  const oc = raw.getContext('2d');
  // x' = x − shear·(y − cb), y' = cb + flatten·(y − cb): верх силуэта ложится вправо-назад к земле.
  oc.setTransform(1, 0, -proj.shear, proj.flatten, proj.shear * cb, cb * (1 - proj.flatten));
  oc.drawImage(comp, 0, 0);
  return { canvas: softenCanvas(canvasLib, raw, proj.blur), bottom: cb / ch };
}

module.exports = { contentBottom, softenCanvas, projectShadow };
