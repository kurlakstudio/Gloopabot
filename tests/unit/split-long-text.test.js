// Длинная сводка — несколькими сообщениями (баг альфы 2026-12-12: сводка рода из 10 слаймов
// вышла на 5112 знаков и не ушла после 5 попыток — предел Telegram 4096).

const { splitLongText, TELEGRAM_TEXT_LIMIT } = require('../../src/worker/sender');

describe('splitLongText', () => {
  test('короткий текст — как был, одним сообщением (регрессия)', () => {
    expect(splitLongText('☀️ <b>Сводка</b>\n\nблок')).toEqual(['☀️ <b>Сводка</b>\n\nблок']);
  });

  test('длинная сводка режется по блокам слаймов, каждая часть ≤ 4096, текст не теряется', () => {
    const block = (i) => `🟢 <b>Слайм ${i}</b>\n` + Array.from({ length: 12 }, (_, k) => `🧺 строка ${k} `.padEnd(40, '·')).join('\n');
    const text = ['☀️ <b>Утренняя сводка рода</b>', ...Array.from({ length: 10 }, (_, i) => block(i))].join('\n\n');
    expect(text.length).toBeGreaterThan(TELEGRAM_TEXT_LIMIT);
    const parts = splitLongText(text);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(parts.join('\n\n')).toBe(text);
    // Блок слайма не разрезан: каждая часть начинается с заголовка сводки или слайма.
    for (const p of parts) expect(p).toMatch(/^(☀️|🟢)/);
  });

  test('блок длиннее предела режется по строкам', () => {
    const text = Array.from({ length: 30 }, (_, i) => `строка ${i} `.padEnd(100, 'x')).join('\n');
    const parts = splitLongText(text, 1000);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(1000);
    expect(parts.join('\n')).toBe(text);
  });
});
