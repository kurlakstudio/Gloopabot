// Режим для незрячих (GDD §8.4): направление и шаги в пунктах «Идти к…».

const { wayTo } = require('../../src/handlers/goto-targets');
const { translate } = require('../../src/locales');

const ctxOf = (accessible, lang = 'ru') => ({ accessible, lang, t: (k, p) => translate(lang, k, p) });

describe('wayTo', () => {
  const slime = { q: 0, r: 0 };

  test('незрячим — « — направление, шагов: N» от клетки слайма', () => {
    expect(wayTo(ctxOf(true), slime, { q: 3, r: 0 })).toBe(` — ${translate('ru', 'a11y.bearing', { dir: translate('ru', 'a11y.dirw_e'), n: 3 })}`);
    expect(wayTo(ctxOf(true, 'en'), slime, { q: 3, r: 0 })).toMatch(/steps: 3$/);
  });

  test('на той же клетке — «прямо здесь»', () => {
    expect(wayTo(ctxOf(true), slime, { q: 0, r: 0 })).toBe(` — ${translate('ru', 'a11y.right_here')}`);
  });

  test('зрячим и без клетки — пусто (подписи кнопок не меняются)', () => {
    expect(wayTo(ctxOf(false), slime, { q: 3, r: 0 })).toBe('');
    expect(wayTo(ctxOf(true), slime, null)).toBe('');
  });
});
