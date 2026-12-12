// «🗞 Весточка от слайма» (GDD §3.5.7): у каждого провала — набор шуток, шутка второй строкой.
// Пожелание игрока 2026-12-12: «Вести … плюнул и сбежал — Храбрость копит, добычу — нет» — одна и та же шутка.
const { NEWS_ORDER } = require('../../src/services/afkService');
const { renderMessage } = require('../../src/worker/sender');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const kinds = NEWS_ORDER.map((t) => t.split('.')[1]);
const params = { name: 'Бочонок', n: 15, to: 'Капля' };
const keys = { monster: 'monster.biter_hare', item: 'item.boot' };

describe('Весточка: шутки провалов', () => {
  test.each(kinds)('%s: не меньше 15 шуток, RU и EN парами, без повторов', (kind) => {
    for (const loc of [ru, en]) {
      const pool = loc.autoplay_news_joke[kind];
      expect(Array.isArray(pool)).toBe(true);
      expect(pool.length).toBeGreaterThanOrEqual(15);
      expect(new Set(pool).size).toBe(pool.length);
    }
    expect(en.autoplay_news_joke[kind]).toHaveLength(ru.autoplay_news_joke[kind].length);
  });

  test.each(kinds)('%s: каждая шутка отрисовывается без пустых подстановок', (kind) => {
    for (const lang of ['ru', 'en']) {
      const pool = (lang === 'ru' ? ru : en).autoplay_news_joke[kind];
      const seen = new Set();
      pool.forEach((joke, i) => {
        const text = renderMessage({ key: `autoplay.news_${kind}`, params, keys, joke: { key: `autoplay_news_joke.${kind}`, i } }, lang);
        expect(text).not.toMatch(/\{\{|\}\}/);
        const [head, line] = text.split('\n');
        expect(head).toMatch(lang === 'ru' ? /^🗞 Вести от Бочонок: / : /^🗞 News from Бочонок: /);
        expect(line).toMatch(/^<i>.+<\/i>$/);
        seen.add(line);
      });
      expect(seen.size).toBe(pool.length);
    }
  });

  test('регрессия: старая весточка без шутки — одной строкой, без пустого <i></i>', () => {
    const text = renderMessage({ key: 'autoplay.news_fled', params, keys }, 'ru');
    expect(text).toBe(`🗞 Вести от Бочонок: плюнул в ${ru.monster.biter_hare} и сбежал — 15 раз(а).`);
  });

  test('бывшая единственная шутка «Храбрость копит» осталась в наборе', () => {
    expect(ru.autoplay_news_joke.fled).toContain('Храбрость копит, добычу — нет.');
    expect(en.autoplay_news_joke.fled).toContain('Saving up courage, not loot.');
  });
});
