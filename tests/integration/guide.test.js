// Справочник (GDD §8.5): разделы механик по образцу библиотеки Farm-tg. БД не нужна.

const { registerGuideHandlers, SECTIONS } = require('../../src/handlers/guide-handlers');
const { createFakeBot, createCtx, buttons } = require('../utils/fake-bot');
const { HUNT_SEARCH, BOSS_ENCOUNTER } = require('../../src/constants/monsters');
const { MILESTONES } = require('../../src/constants/skills');

describe('справочник', () => {
  const bot = createFakeBot();
  registerGuideHandlers(bot);

  test('/help — список разделов кнопками; назад — к слайму', async () => {
    const ctx = createCtx(1);
    await bot.sendCommand(ctx, 'help');
    const list = ctx.out.replies.at(-1);
    expect(list.text).toContain('Справочник');
    const data = buttons(list.extra);
    expect(data).toEqual([...Object.keys(SECTIONS).map((k) => `g:s:${k}`), 'm:slime']);
  });

  test.each(['ru', 'en'])('каждый раздел (%s): заголовок, числа подставлены, без пустых {{…}}, влезает в сообщение; листание', async (lang) => {
    const keys = Object.keys(SECTIONS);
    for (const [i, key] of keys.entries()) {
      const ctx = createCtx(1, lang);
      await bot.sendCallback(ctx, `g:s:${key}`);
      const page = ctx.out.edits.at(-1);
      expect(page.text).not.toMatch(/\{\{|\}\}/);
      expect(page.text.length).toBeLessThan(4096);
      const data = buttons(page.extra);
      if (i > 0) expect(data).toContain(`g:s:${keys[i - 1]}`);
      if (i < keys.length - 1) expect(data).toContain(`g:s:${keys[i + 1]}`);
      expect(data).toContain('g:o');
    }
  });

  test('числа — из констант игры', async () => {
    const ctx = createCtx(1);
    await bot.sendCallback(ctx, 'g:s:hunt');
    expect(ctx.out.edits.at(-1).text).toContain(`ищет зря ${HUNT_SEARCH.minutes} мин`);
    // Звери и кочевья (баг игрока 2026-12-16): заяц по сезонам, волк — летом, осенью и зимой.
    await bot.sendCallback(ctx, 'g:s:beasts');
    const beasts = ctx.out.edits.at(-1).text;
    expect(beasts).toContain('🐾 Звери и кочевья');
    expect(beasts).toContain('☀️ Лето: Предгорья');
    expect(beasts).toContain('Степной волк');
    await bot.sendCallback(ctx, 'g:s:bosses');
    expect(ctx.out.edits.at(-1).text).toContain(`шанс ${Math.round(BOSS_ENCOUNTER.chance * 100)} %`);
    expect(ctx.out.edits.at(-1).text).toContain('шанс 20 % за победу, в стартовой зоне — 10 %'); // вещь с босса (2027-01-02)
    await bot.sendCallback(ctx, 'g:s:skills');
    expect(ctx.out.edits.at(-1).text).toContain(MILESTONES.join(' · '));
    await bot.sendCallback(ctx, 'g:s:work');
    expect(ctx.out.edits.at(-1).text).toContain('⚪ очень плохое — 90 %');
    // Постройки — все, что можно заложить, с ценой и тем, что делают; выключенные — отдельно.
    const { BUILDINGS } = require('../../src/constants/buildings');
    const { translate } = require('../../src/locales');
    await bot.sendCallback(ctx, 'g:s:buildings');
    const b = ctx.out.edits.at(-1).text;
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (def.upgradeOf || def.extract || def.yard || (def.process && !def.disabled)) continue; // добывающие, фермерские и перерабатывающие — свои разделы
      expect(b).toContain(translate('ru', `building.${kind}`));
      if (!def.disabled) expect(b).toContain(translate('ru', `building.desc_${kind}`));
    }
    expect(b).toContain('Пока не строятся (перерабатываются; построенные работают): Дом рода, Склад, Таверна, Кожевня');
    expect(b).not.toContain('Улучшения ратуши'); // улучшения тоже на переработке (2026-12-14)
    expect(b).toContain('Улучшения усадьбы'); // замок, цитадель, дворец (GDD §3.9.3a)
    await bot.sendCallback(ctx, 'g:s:processing');
    const pr = ctx.out.edits.at(-1).text;
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (def.process && !def.disabled) expect(pr).toContain(`<b>${translate('ru', `building.${kind}`)}</b>`);
      if (def.process) expect(b).not.toContain(translate('ru', `building.desc_${kind}`));
    }
    // Добывающие постройки (GDD §3.9.4) — свой раздел: каждая с ресурсом и работником; запас и качество — из констант.
    await bot.sendCallback(ctx, 'g:s:extraction');
    const x = ctx.out.edits.at(-1).text;
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (!def.extract) continue;
      expect(x).toContain(`<b>${translate('ru', `building.${kind}`)}</b> — ${translate('ru', `item.${def.extract.item}`)}`);
      expect(b).not.toContain(translate('ru', `building.desc_${kind}`));
    }
    expect(x).toContain(`×${require('../../src/constants/world').RESERVE_BOOST}`);
    expect(x).toContain('90 % 🟢 / 9 % 🔵 / 1 % 🔴');
    await bot.sendCallback(ctx, 'g:s:economy');
    expect(ctx.out.edits.at(-1).text).toContain('чеканят на <b>монетном дворе</b>');
    // Страна: титулы, вассалы, налог — числа из констант.
    const { SCIENCE } = require('../../src/constants/science');
    await bot.sendCallback(ctx, 'g:s:realm');
    const r = ctx.out.edits.at(-1).text;
    expect(r).toContain(`до ${SCIENCE.effects.taxMax.base} %`);
    expect(r).toContain('граф');
    await bot.sendCallback(ctx, 'g:o');
    expect(ctx.out.edits.at(-1).text).toContain('по разделам');
  });
});
