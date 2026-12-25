'use strict';

// Справочник, раздел «Рецепты» (GDD §8.5, пожелание N6): все рецепты — из констант.
const { translate } = require('../../src/locales');
const { guideView, recipeLines } = require('../../src/views/guideView');
const { RECIPES } = require('../../src/constants/recipes');

describe.each(['ru', 'en'])('справочник: рецепты (%s)', (lang) => {
  const t = (key, params) => translate(lang, key, params);

  test('каждый рецепт — строкой с материалами; раздел помещается в сообщение Telegram', () => {
    const text = guideView(lang).find((s) => s.key === 'recipes').text;
    for (const r of Object.values(RECIPES)) {
      const line = text.split('\n').find((l) => l.startsWith(`• ${t(`item.${r.output}`)} — `));
      expect(line).toBeDefined();
      for (const [k, n] of Object.entries(r.inputs)) expect(line).toContain(`${t(`item.${k}`)} ×${n}`);
      if (r.station) expect(line).toContain(t(`building.${r.station}`));
      if (r.knowledge) expect(line).toContain(t(`science.k_${r.knowledge}`));
    }
    expect(text).not.toContain('{{');
    expect(text.length).toBeLessThan(4000);
  });

  test('навык — заголовком один раз', () => {
    expect(recipeLines(t).split(`<b>${t('skill.cooking')}</b>`)).toHaveLength(2);
  });
});
