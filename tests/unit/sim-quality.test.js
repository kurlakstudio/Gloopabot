// Качество природных ресурсов Междуречья (GDD §3.13.3): 89 % ⚪, 10 % 🟢, 1 % 🔵, выше — никому.

const gathering = require('../../src/sim/gathering');
const { createRng } = require('../../src/sim/rng');
const { NATURAL_QUALITY, QUALITY_CAP } = require('../../src/constants/items');

describe('природное качество', () => {
  test('по единице: 89 / 10 / 1 %, только ⚪ 🟢 🔵', () => {
    const parts = gathering.rollNaturalQuality(createRng(42), 100000);
    const share = Object.fromEntries(parts.map((p) => [p.quality, p.quantity / 100000]));
    expect(Object.keys(share).map(Number).every((q) => q >= 1 && q <= QUALITY_CAP)).toBe(true);
    expect(share[1]).toBeCloseTo(0.89, 2);
    expect(share[2]).toBeCloseTo(0.10, 2);
    expect(share[3]).toBeCloseTo(0.01, 2);
    expect(NATURAL_QUALITY.reduce((s, [, p]) => s + p, 0)).toBeCloseTo(1);
  });

  test('границы броска: 0 → ⚪, 0.89 → 🟢, 0.99 → 🔵; стопки от худшего', () => {
    const seq = (xs) => { let i = 0; return { next: () => xs[i++] }; };
    expect(gathering.rollNaturalQuality(seq([0.995, 0, 0.9]), 3)).toEqual([
      { quality: 1, quantity: 1 }, { quality: 2, quantity: 1 }, { quality: 3, quantity: 1 }
    ]);
    expect(gathering.rollNaturalQuality(seq([]), 0)).toEqual([]);
  });

  test('splitParts — с худших; монеты без природного качества', () => {
    const parts = [{ quality: 1, quantity: 2 }, { quality: 2, quantity: 3 }];
    expect(gathering.splitParts(parts, 3)).toEqual({
      taken: [{ quality: 1, quantity: 2 }, { quality: 2, quantity: 1 }], rest: [{ quality: 2, quantity: 2 }]
    });
    expect(gathering.hasNaturalQuality('berries')).toBe(true);
    expect(gathering.hasNaturalQuality('fried_meat')).toBe(true);
    expect(gathering.hasNaturalQuality('coin_copper')).toBe(false);
  });
});
