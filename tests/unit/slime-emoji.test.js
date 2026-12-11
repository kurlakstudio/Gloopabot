'use strict';

const { SLIME_EMOJI, SLIME_EMOJI_ROWS } = require('../../src/constants/slimes');

// Значок слайма (GDD §8.3): набор из 64 эмодзи, 8 рядов по 8, ряд — тема.
describe('набор значков слайма', () => {
  test('64 значка, 8 рядов по 8, без повторов', () => {
    expect(SLIME_EMOJI).toHaveLength(64);
    expect(SLIME_EMOJI_ROWS).toHaveLength(8);
    expect(SLIME_EMOJI_ROWS.every((r) => r.length === 8)).toBe(true);
    expect(new Set(SLIME_EMOJI).size).toBe(SLIME_EMOJI.length);
  });

  test('ряд «звери» с пчелой (просьба игрока 2026-12-11)', () => {
    expect(SLIME_EMOJI_ROWS[7]).toEqual(['🐝', '🦊', '🐱', '🐶', '🐢', '🦋', '🐌', '🐙']);
    expect(SLIME_EMOJI).toContain('🐝');
  });

  test('регрессия: старые 56 значков на прежних номерах (кнопка хранит номер)', () => {
    expect(SLIME_EMOJI.slice(0, 8)).toEqual(['🧺', '🌿', '🍓', '🍄', '🌾', '🎣', '🪓', '⛏️']);
    expect(SLIME_EMOJI.indexOf('🏹')).toBe(34);
    expect(SLIME_EMOJI.slice(48, 56)).toEqual(['🐸', '🦉', '🐉', '🔥', '💧', '⭐', '👑', '🍀']);
  });
});
