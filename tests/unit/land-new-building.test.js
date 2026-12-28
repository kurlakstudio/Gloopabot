// «Что строим на этой клетке?»: список построек страницами — баг 2026-12-28 MESSAGE_TOO_LONG
// (на лугу 14 построек, 5023 знака при пределе Telegram 4096).

const { newBuildingScreen, NEW_PAGE } = require('../../src/handlers/land-handlers');
const { BUILDINGS } = require('../../src/constants/buildings');
const { translate } = require('../../src/locales');
const { buttons } = require('../utils/fake-bot');

const KINDS = Object.keys(BUILDINGS).filter((k) => !BUILDINGS[k].claims && !BUILDINGS[k].upgradeOf);

describe('экран «Что строим»', () => {
  test.each(['ru', 'en'])('страница влезает в сообщение Telegram даже с самыми длинными описаниями (%s)', (lang) => {
    const t = (key, params) => translate(lang, key, params);
    const longest = KINDS.slice().sort((a, b) => t(`building.desc_${b}`).length - t(`building.desc_${a}`).length);
    const title = t('land.quarter_title', { used: 10, max: 20 });
    expect(newBuildingScreen(t, title, longest).text.length).toBeLessThan(4096);
  });

  test('страницы: все виды по разу, листание, край прижимается; короткий список — без листания', () => {
    const t = (key, params) => translate('ru', key, params);
    const kinds = KINDS.slice(0, NEW_PAGE + 2);
    const first = newBuildingScreen(t, 'x', kinds);
    const second = newBuildingScreen(t, 'x', kinds, 1);
    const extra = (s) => buttons({ reply_markup: s.keyboard });
    expect(first.text).toContain('страница 1 из 2');
    expect(extra(first)).toContain('l:nk:1');
    expect(extra(second)).toContain('l:nk:0');
    expect([...extra(first), ...extra(second)].filter((b) => b.startsWith('l:new:'))).toEqual(kinds.map((k) => `l:new:${k}`));
    expect(newBuildingScreen(t, 'x', kinds, 9).text).toBe(second.text);
    const short = newBuildingScreen(t, 'x', kinds.slice(0, NEW_PAGE));
    expect(short.text).not.toContain('страница');
    expect(extra(short).some((b) => b.startsWith('l:nk'))).toBe(false);
  });
});
