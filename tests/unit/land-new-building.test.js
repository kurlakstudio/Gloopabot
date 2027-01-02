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

// Пожелание владельца 2027-01-02 (тестер не нашёл каменоломню на второй странице): сначала вид
// постройки, потом полный список этого вида.
describe('«Что строим» — выбор вида постройки', () => {
  const { buildingGroupsScreen, groupKinds } = require('../../src/handlers/land-handlers');
  const t = (key, params) => translate('ru', key, params);
  const extra = (s) => buttons({ reply_markup: s.keyboard });

  test('виды раскладываются по блокам: шалаш, добывающие, перерабатывающие, фермерские, прочие; каждый вид — ровно в одном', () => {
    const kinds = ['hut', 'quarry', 'forestry', 'smithy', 'coop'].filter((k) => BUILDINGS[k]);
    const groups = groupKinds(kinds);
    expect(groups.map((g) => g.group)).toEqual(['land', 'extract', 'process', 'farm']);
    expect(groups.find((g) => g.group === 'extract').kinds).toEqual(['quarry', 'forestry']);
    expect(groups.flatMap((g) => g.kinds).sort()).toEqual(kinds.slice().sort());
    expect(groupKinds(KINDS).flatMap((g) => g.kinds).sort()).toEqual(KINDS.slice().sort());
  });

  test('экран выбора: у блока число и названия видов, кнопка ведёт в список блока; пустых блоков нет', () => {
    const s = buildingGroupsScreen(t, t('land.new_title'), ['hut', 'quarry', 'forestry', 'smithy']);
    expect(s.text).toContain('⛏ Добывающие</b> (2): Каменоломня');
    expect(s.text).toContain('Выбери вид постройки');
    expect(extra(s)).toEqual(['l:ng:land', 'l:ng:extract', 'l:ng:process', 'l:open']);
    expect(s.text).not.toContain('Фермерские');
    expect(s.text.length).toBeLessThan(4096);
  });

  test('список блока: кнопка назад — к выбору вида, листание — внутри блока', () => {
    const kinds = KINDS.slice(0, NEW_PAGE + 1);
    const s = newBuildingScreen(t, 'x', kinds, 0, { pageCb: (n) => `l:ng:extract:${n}`, back: 'l:nk' });
    expect(extra(s)).toContain('l:ng:extract:1');
    expect(extra(s)).toContain('l:nk');
    expect(s.keyboard.inline_keyboard.flat().find((b) => b.callback_data === 'l:nk').text).toBe('◀️ Другой вид');
  });

  test('регрессия: без опций — листание l:nk:<стр.> и «Назад» на землю', () => {
    const s = newBuildingScreen(t, 'x', KINDS.slice(0, NEW_PAGE + 1));
    expect(extra(s)).toContain('l:nk:1');
    expect(extra(s)).toContain('l:open');
  });
});
