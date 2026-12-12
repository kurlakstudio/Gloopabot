'use strict';

// /admin_journal_fill и /admin_digest (стенд, GDD §8.1.1): аргументы и подбор тестовых записей.

const { parseFillChars, parseDigestHours, planFill, FILL } = require('../../src/services/adminDigestService');
const { splitLongText } = require('../../src/worker/sender');
const { translate } = require('../../src/locales');

const t = (k, p) => translate('ru', k, p);
const variants = (k) => translate('ru', `journal.${k}`);
const now = new Date('2026-12-12T10:00:00Z');
const slimes = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: `Слайм ${i + 1}`, temperament: 'glutton' }));

describe('adminDigestService: аргументы', () => {
  test('знаков: пусто — 5000, число в пределах, иначе null', () => {
    expect(parseFillChars('')).toBe(FILL.default);
    expect(parseFillChars(' 8000 ')).toBe(8000);
    expect(parseFillChars('100')).toBeNull();
    expect(parseFillChars('99999')).toBeNull();
    expect(parseFillChars('5k')).toBeNull();
  });
  test('часов: пусто — 24, 1..720, иначе null', () => {
    expect(parseDigestHours('')).toBe(24);
    expect(parseDigestHours('48')).toBe(48);
    expect(parseDigestHours('0')).toBeNull();
    expect(parseDigestHours('721')).toBeNull();
  });
});

describe('adminDigestService.planFill', () => {
  test('10 слаймов, 6000 знаков: сводка не короче, записи помечены, блок слайма < 4096 — режется между блоками', () => {
    const plan = planFill({ slimes, chars: 6000, t, variants, now });
    expect(plan.length).toBeGreaterThanOrEqual(6000);
    expect(plan.entries.every((e) => e.params.admin_fill === true)).toBe(true);
    const { buildDigest } = require('../../src/sim/digest');
    const text = buildDigest({ t, variants, entries: plan.entries, slimes, skillsNow: {}, skillsBefore: {}, since: new Date(now - 3600e3), now, offsetMin: 0, random: () => 0 }).text;
    const blocks = text.split('\n\n');
    expect(Math.max(...blocks.map((b) => b.length))).toBeLessThan(4096);
    const parts = splitLongText(text);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.startsWith('☀️') || p.startsWith('🌤') || p.startsWith('🌙') || p.startsWith('🟢'))).toBe(true);
  });
  test('мало слаймов — не добирает и не зацикливается', () => {
    const plan = planFill({ slimes: slimes.slice(0, 1), chars: 20000, t, variants, now });
    expect(plan.length).toBeLessThan(20000);
    expect(plan.entries.length).toBeGreaterThan(0);
  });
});
