'use strict';

// Справочник «🐾 Звери и кочевья» (GDD §8.5, §3.11.3; баг игрока 2026-12-16 «где волки, с кого шкуру»):
// где кто водится и по каким сезонам — из MONSTERS и MIGRATIONS, ошибка пустой охоты ведёт в раздел.

const { beastLines, SECTIONS } = require('../../src/views/guideView');
const { translate } = require('../../src/locales');
const { MONSTERS } = require('../../src/constants/monsters');
const { MIGRATIONS } = require('../../src/constants/world');
const { REGIONS } = require('../../src/worldgen/mezhdurechye');
const combat = require('../../src/sim/combat');

const tr = (lang) => (key, params) => translate(lang, key, params);

describe('справочник: звери и кочевья', () => {
  test('раздел идёт сразу после «Охоты»', () => {
    const keys = Object.keys(SECTIONS);
    expect(keys[keys.indexOf('hunt') + 1]).toBe('beasts');
  });

  test('заяц — все четыре сезона с регионами из MIGRATIONS; волк — лето, осень и зима; жук — круглый год', () => {
    const text = beastLines(tr('ru'));
    const t = tr('ru');
    const summer = MIGRATIONS.summer.map((r) => t(`guide.region_${r}`)).join(', ');
    expect(text).toContain('<b>Заяц-кусака</b> — Луг, Поле · добыча: 🥩 Жёсткое мясо ×1, 🟫 Шкура ×1');
    expect(text).toContain(`☀️ Лето: ${summer}`);
    expect(text).toContain('🌧 Зима: Дельта, Северное поречье, Южное поречье');
    expect(text).toContain('<b>Степной волк</b> — Луг; только Южное поречье; вне стартовой зоны');
    const wolf = text.slice(text.indexOf('<b>Степной волк</b>')).split('\n•')[0];
    for (const s of ['summer', 'autumn', 'winter']) expect(wolf).toContain(t(`season.${s}`));
    expect(wolf).not.toContain(t('season.spring'));
    expect(text).toMatch(/<b>Жук-слизнеед<\/b>[^\n]*\n {3}круглый год/);
    expect(text).toContain('Монетный голем</b> — Холм, Предгорье; вне стартовой зоны; редкий');
  });

  test('рейд-боссов, стража руин и пня в списке нет', () => {
    const text = beastLines(tr('ru'));
    for (const [key, m] of Object.entries(MONSTERS)) {
      const listed = text.includes(`<b>${translate('ru', `monster.${key}`)}</b>`);
      expect(listed).toBe(!m.raid && m.where.terrains.length > 0);
    }
  });

  test.each(['ru', 'en'])('названия регионов (%s) совпадают с картой', (lang) => {
    for (const r of REGIONS) expect(translate(lang, `guide.region_${r.key}`)).toBe(lang === 'ru' ? r.name_ru : r.name_en);
  });

  test.each(['ru', 'en'])('«Здесь не на кого охотиться» (%s) ведёт в раздел', (lang) => {
    const msg = translate(lang, 'fight.error_no_monsters');
    expect(msg).toContain(translate(lang, 'guide.title_beasts'));
    expect(msg.length).toBeLessThanOrEqual(200); // всплывающее окно Telegram
  });

  // Регрессия: кочевья работают как прежде — летом заяц в Предгорьях, в Срединных полях его нет.
  test('летом заяц только в Предгорьях, волк — только в Южном поречье', () => {
    const summer = new Date('2026-12-16T12:00:00+03:00');
    const at = (regionKey) => combat.monstersAt({ terrain: 'meadow', isStarterZone: false, regionKey, now: summer });
    expect(at('mid')).not.toContain('biter_hare');
    expect(at('foothills')).toContain('biter_hare');
    expect(at('steppe_bank')).toContain('steppe_wolf');
    for (const region of ['mid', 'foothills']) expect(at(region)).not.toContain('steppe_wolf');
    expect(at('mid')).toContain('slug_beetle');
  });
});
