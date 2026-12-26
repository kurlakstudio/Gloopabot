// «Выспался в убежище» (GDD §8.1.3): под сообщением — одна из 30 шуток.
const { renderMessage } = require('../../src/worker/sender');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const params = { name: '🪙 Очень Важный Слайм', pct: 10, hours: 4 };

describe('Сон в убежище: шутки', () => {
  test.each([['ru', ru], ['en', en]])('%s: 30 разных шуток, все подставляются в сообщение', (lang, loc) => {
    const pool = loc.sleep.jokes_rested;
    expect(pool).toHaveLength(30);
    const seen = new Set(pool.map((_, i) => renderMessage({ key: 'sleep.done_rested', params, joke: { key: 'sleep.jokes_rested', i } }, lang)));
    expect(seen.size).toBe(30);
    for (const text of seen) {
      expect(text).not.toMatch(/\{\{|\}\}/);
      expect(text).toMatch(/\n<i>.+<\/i>$/);
    }
  });

  test.each([['ru', ru], ['en', en]])('%s: сон под открытым небом — шутки сводки, не меньше 30 разных', (lang, loc) => {
    const seen = new Set(loc.journal.sleep.map((_, i) => renderMessage({ key: 'sleep.done', params, joke: { key: 'journal.sleep', i } }, lang)));
    expect(seen.size).toBe(loc.journal.sleep.length);
    expect(seen.size).toBeGreaterThanOrEqual(30);
    for (const text of seen) {
      expect(text).not.toMatch(/\{\{|\}\}/);
      expect(text).toMatch(/\n<i>.+<\/i>$/);
    }
    expect(renderMessage({ key: 'sleep.done', params }, lang)).not.toContain('<i>'); // старое сообщение из очереди
  });

  test('регрессия: сообщение из очереди без шутки — прежняя одна строка', () => {
    expect(renderMessage({ key: 'sleep.done_rested', params }, 'ru'))
      .toBe('🛏 🪙 Очень Важный Слайм выспался в убежище: усталости нет, отдых +10 % к практике на 4 ч.');
  });
});
