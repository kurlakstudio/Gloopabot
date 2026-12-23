'use strict';

// Какие кнопки — ручное действие (GDD §3.4, §3.5.7): оно выключает АФК и самоиграйку.

const { isManualAction } = require('../../src/handlers/manual-takeover');

describe('isManualAction', () => {
  test('ход в бою — ручное действие (баг 2026-12-12: из боя с пнём самоиграйки не выйти)', () => {
    for (const d of ['f:melee', 'f:ranged', 'f:block', 'f:flee']) expect(isManualAction(d)).toBe(true);
  });

  test('регрессия: «Вернуться к бою», экраны и пустые данные — не ручное действие', () => {
    for (const d of ['f:view', 'f:fleex', 'm:work', 'p:v', '', undefined]) expect(isManualAction(d)).toBe(false);
    for (const d of ['s:mv:se', 'a:hunt', 'r:5', 'l:b:1', 'a:bed:home', 'a:bed:near']) expect(isManualAction(d)).toBe(true);
  });
});
