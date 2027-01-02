'use strict';

// Подпись усадьбы в списке мест сбора (указ «Сбор», колокол; баг игрока 2027-01-02).
const { translate } = require('../../src/locales');
const { rallyManorLabel, buildingLabel } = require('../../src/handlers/building-view');
const coords = require('../../src/sim/coords');

const ctxOf = (lang = 'ru') => ({ lang, t: (k, p) => translate(lang, k, p) });
const at = { q: 3, r: -1 };
const xy = (p) => { const { x, y } = coords.params(p); return `(${x}, ${y})`; };

describe('rallyManorLabel', () => {
  test('без названия и ступени — «Усадьба «<территория>»», как было', () => {
    expect(rallyManorLabel(ctxOf(), { ...at, look: 'manor', name: null }, 'Тихая нива')).toBe(`🏰 Усадьба «Тихая нива» ${xy(at)}`);
  });
  test('своё название вместо имени территории', () => {
    expect(rallyManorLabel(ctxOf(), { ...at, look: 'manor', name: 'Тихий угол' }, 'Тихая нива')).toBe(`🏰 Усадьба «Тихий угол» ${xy(at)}`);
  });
  test('замок, цитадель, дворец — своим видом', () => {
    expect(rallyManorLabel(ctxOf(), { ...at, look: 'castle', name: null }, 'Тихая нива')).toBe(`🏰 Замок «Тихая нива» ${xy(at)}`);
    expect(rallyManorLabel(ctxOf(), { ...at, look: 'royal_palace', name: 'Гнездо' }, 'Тихая нива')).toBe(`🏰 Королевский дворец «Гнездо» ${xy(at)}`);
    expect(rallyManorLabel(ctxOf('en'), { ...at, look: 'castle', name: 'Nest' }, 'Quiet')).toBe(`🏰 Castle “Nest” ${xy(at)}`);
  });
  test('нет вида — усадьба; нет ни названия, ни территории — прочерк', () => {
    expect(rallyManorLabel(ctxOf(), { ...at }, null)).toBe(`🏰 Усадьба «—» ${xy(at)}`);
  });
  test('регрессия buildingLabel: вид и своё название', () => {
    expect(buildingLabel(ctxOf(), { kind: 'manor', state: { level: 2 }, name: 'Тихий угол' }, { html: false })).toBe('Замок «Тихий угол»');
  });
});
