import { describe, expect, it } from 'vitest';
import { beastsOf, slimeSprite } from './worldRender';
import type { WorldCell } from './api';

const cell = (extra: Partial<WorldCell>): WorldCell => ({
  q: 0, r: 0, xy: { x: 1, y: 1 }, terrain: 'meadow', flooded: false, territoryId: 1, seen: false, ...extra
});

describe('цвета слаймов (GDD §15.5)', () => {
  it('свой — по характеру, чужой — по отношению', () => {
    expect(slimeSprite({ relation: 'own', temperament: 'fisher' })).toBe('slimes/own_fisher');
    expect(slimeSprite({ relation: 'own', temperament: null })).toBe('slimes/house');
    expect(slimeSprite({ relation: 'enemy', temperament: null })).toBe('slimes/enemy');
  });
});

describe('слой «Звери» карты мира (GDD §15.5)', () => {
  it('в поле зрения — по факту, в тумане — ареал, без данных — пусто', () => {
    expect(beastsOf(cell({ seen: true, monsters: ['biter_hare'] }))).toEqual(['biter_hare']);
    expect(beastsOf(cell({ habitat: ['slug_beetle'] }))).toEqual(['slug_beetle']);
    expect(beastsOf(cell({ seen: true, monsters: [] }))).toEqual([]);
    expect(beastsOf(cell({}))).toEqual([]);
  });
});
