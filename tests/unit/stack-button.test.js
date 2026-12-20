'use strict';

const ru = require('../../src/locales/ru.json');
const { stackButton, stackName } = require('../../src/handlers/item-view');

function makeCtx(accessible = false) {
  const t = (key, params = {}) => {
    let s = key.split('.').reduce((o, k) => (o ? o[k] : undefined), ru);
    if (typeof s !== 'string') return key;
    for (const [k, v] of Object.entries(params)) s = s.split(`{{${k}}}`).join(String(v));
    return s;
  };
  return { t, accessible };
}

describe('stackButton — подпись кнопки стопки на складе (пожелание игрока 2026-12-20)', () => {
  test('качество и число в начале, название в конце', () => {
    const ctx = makeCtx();
    const label = stackButton(ctx, { type_key: 'clay', quality: 2 }, 58);
    expect(label.startsWith('🟢 ×58 ')).toBe(true);
    expect(label.endsWith(ru.item.clay)).toBe(true);
  });
  test('без качества — сразу число', () => {
    expect(stackButton(makeCtx(), { type_key: 'clay', quality: null }, 1)).toBe(`×1 ${ru.item.clay}`);
  });
  test('для незрячих качество словом, тоже в начале', () => {
    const label = stackButton(makeCtx(true), { type_key: 'clay', quality: 2 }, 3);
    expect(label).toBe(`🟢 ${ru.quality['2']} ×3 ${ru.item.clay}`);
  });
  test('регрессия: stackName по-прежнему «название качество»', () => {
    expect(stackName(makeCtx(), { type_key: 'clay', quality: 2 })).toBe(`${ru.item.clay} 🟢`);
  });
  test('«✏️» на кнопке ввода числа в боте, на сайте — прежняя', () => {
    expect(ru.house.btn_qty_short).toBe('✏️');
    expect(ru.house.btn_qty).toBe('✏️ Сколько?');
  });
});
