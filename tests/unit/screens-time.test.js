'use strict';

const { clockText, untilText } = require('../../src/handlers/screens');

describe('оставшееся время занятия', () => {
  test('меньше часа — «м:сс» (как было)', () => {
    expect(clockText(0)).toBe('0:00');
    expect(clockText(65)).toBe('1:05');
    expect(clockText(59 * 60 + 59)).toBe('59:59');
    expect(clockText(-5)).toBe('0:00');
  });

  test('с часа — «ч:мм:сс»: сон 5 ч — 4:59:49, а не 299:49', () => {
    expect(clockText(3600)).toBe('1:00:00');
    expect(clockText(299 * 60 + 49)).toBe('4:59:49');
    const now = new Date('2026-12-10T12:00:00Z');
    expect(untilText(new Date(now.getTime() + (299 * 60 + 49) * 1000), now)).toBe('4:59:49');
  });
});
