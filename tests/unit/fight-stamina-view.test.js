'use strict';

// Экран боя показывает выносливость и говорит, когда ход заменён блоком (баг-репорт 2026-12-15:
// «в затянувшемся бою слайм ставит только блок, какой приём ни нажми»).

const { renderFight, onlyBlock } = require('../../src/handlers/fight-view');
const { COMBAT } = require('../../src/constants/monsters');
const { translate } = require('../../src/locales');

const tr = (lang) => (key, params) => translate(lang, key, params);
const base = {
  name: 'Батон', monster: 'old_oak', outcome: 'continue', hp: 28, hpMax: 50,
  activity: { round: 11, monster_hp: 462, monster_max: 600 }
};

describe('экран боя: выносливость (GDD §3.12.2)', () => {
  test('⚡ в строке здоровья', () => {
    const { text } = renderFight(tr('ru'), { ...base, stamina: 12.6, staminaMax: 50 });
    expect(text).toContain('⚡ 12/50');
    expect(text).toContain('👾 462/600');
    expect(text).not.toContain(translate('ru', 'fight.low_stamina', { attack: 5, restore: 5 }));
  });

  test('ход заменён блоком — пишем, что не хватило сил; силы только на блок — подсказка', () => {
    for (const lang of ['ru', 'en']) {
      const round = { slimeAction: 'block', monsterAction: 'block', damageToMonster: 6, damageToSlime: 5, wanted: 'melee' };
      const { text } = renderFight(tr(lang), { ...base, round, stamina: 1, staminaMax: 50 });
      expect(text).toContain(translate(lang, 'fight.no_stamina', { action: translate(lang, 'fight.act_melee') }));
      expect(text).toContain(translate(lang, 'fight.low_stamina', { attack: COMBAT.staminaCost.melee, restore: COMBAT.tiredBlockRestore }));
      expect(text).not.toMatch(/\{\{|\}\}/);
    }
  });

  test('регрессия: старое сообщение ленты без выносливости — прежняя строка, без подсказок', () => {
    const round = { slimeAction: 'melee', monsterAction: 'block', damageToMonster: 8, damageToSlime: 2 };
    const { text } = renderFight(tr('ru'), { ...base, round });
    expect(text).toContain(translate('ru', 'fight.bars', { hp: 28, hpMax: 50, mhp: 462, mhpMax: 600 }));
    expect(text).not.toContain('⚡');
  });

  test('продержался против пня — добыча в итоге; без добычи — прежний текст (регрессия)', () => {
    const p = { name: 'Б', monster: 'stump', outcome: 'fled', round: null };
    expect(renderFight(tr('ru'), { ...p, loot: [{ typeKey: 'wood', quantity: 1 }] }, () => 0).text)
      .toContain(translate('ru', 'fight.held_out', { name: 'Б', monster: translate('ru', 'monster.stump'), loot: `${translate('ru', 'item.wood')} ×1` }));
    expect(renderFight(tr('ru'), p, () => 0).text).toContain(translate('ru', 'fight.fled', { name: 'Б', monster: translate('ru', 'monster.stump') }));
  });

  test('итог боя тоже говорит о замене хода', () => {
    const round = { slimeAction: 'block', monsterAction: 'ranged', damageToMonster: 8, damageToSlime: 1, wanted: 'ranged' };
    const { text } = renderFight(tr('ru'), { name: 'Б', monster: 'slug_beetle', outcome: 'win', round, loot: [] }, () => 0);
    expect(text).toContain(translate('ru', 'fight.no_stamina', { action: translate('ru', 'fight.act_ranged') }));
  });

  test('onlyBlock: меньше цены атаки', () => {
    expect(onlyBlock(COMBAT.staminaCost.melee - 0.1)).toBe(true);
    expect(onlyBlock(COMBAT.staminaCost.melee)).toBe(false);
    expect(onlyBlock(undefined)).toBe(false);
  });
});
