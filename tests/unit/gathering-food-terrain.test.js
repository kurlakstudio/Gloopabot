'use strict';

// Где растёт еда (GDD §15.4, §9.2): клетки рождения новичка — шаг «Съешь» проходится на месте.

const { hasFoodAt, gatherablesAt } = require('../../src/sim/gathering');

describe('hasFoodAt', () => {
  test('луг — ягоды сырыми; поле — лепёшка из злаков; роща — грибы; берег и побережье — рыба', () => {
    for (const t of ['meadow', 'field', 'grove', 'riverbank', 'coast']) expect(hasFoodAt(t)).toBe(true);
  });

  test('пойма (травы, тростник, глина), холмы, болото, вода — без еды', () => {
    for (const t of ['floodplain', 'hill', 'foothill', 'marsh', 'river', 'sea', 'mountain']) expect(hasFoodAt(t)).toBe(false);
  });

  test('регрессия: на поле добываются только злаки и лён — сырыми их не едят', () => {
    expect(gatherablesAt('field')).toEqual(['wild_grain', 'flax']);
  });
});
