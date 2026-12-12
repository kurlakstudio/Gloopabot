'use strict';

const { SLIME_EMOJI, SLIME_EMOJI_ROWS } = require('../../src/constants/slimes');

// Значок слайма (GDD §8.3): 128 эмодзи двумя наборами по 64, 16 рядов по 8, ряд — тема.
describe('набор значков слайма', () => {
  test('128 значков, 16 рядов по 8, без повторов; второй набор — после первого', () => {
    expect(SLIME_EMOJI).toHaveLength(128);
    expect(SLIME_EMOJI_ROWS).toHaveLength(16);
    expect(SLIME_EMOJI_ROWS[8]).toEqual(['🐺', '🐻', '🐗', '🦌', '🐰', '🦔', '🦝', '🐿️']);
    expect(SLIME_EMOJI.indexOf('🐺')).toBe(64);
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
