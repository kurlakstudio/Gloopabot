const { parseHouseNameArgs, parseNameLanguage, parseLandArgs, parseBanditTargetArgs, parseHutsResetArgs, parseItemArgs, parseStacksArgs, parseTerrainArgs, parseSkillArgs, parsePracticeArgs, parseFatigueArgs, parseHpArgs, parseStaminaArgs, parseSlimesArgs, parseShelterArgs, parseNeglectArgs, adminOnly } = require('../../src/handlers/admin-handlers');

describe('админ-команды: разбор аргументов и доступ', () => {
  test('язык имени: пусто — по клиенту Telegram, ru/en — явно, прочее — ошибка', () => {
    expect(parseNameLanguage('', 'en-US')).toBe('en');
    expect(parseNameLanguage(undefined, 'uk')).toBe('ru');
    expect(parseNameLanguage(' EN ', 'ru')).toBe('en');
    expect(parseNameLanguage('ru', 'en')).toBe('ru');
    expect(parseNameLanguage('de', 'en')).toBeNull();
  });

  test('/admin_house_name: off — снять имя, иначе имя по правилам имени слайма; прочее — синтаксис', () => {
    expect(parseHouseNameArgs(' OFF ')).toEqual({ mode: 'off' });
    expect(parseHouseNameArgs('  Слизерин   Сила ')).toEqual({ mode: 'set', name: 'Слизерин Сила' });
    for (const bad of ['', undefined, 'x', '<b>', 'a'.repeat(29)]) expect(parseHouseNameArgs(bad)).toBeNull();
  });

  test('/admin_land: off | on | on <id>; прочее — синтаксис', () => {
    expect(parseLandArgs('off')).toEqual({ mode: 'off' });
    expect(parseLandArgs(' ON ')).toEqual({ mode: 'on', territoryId: null });
    expect(parseLandArgs('on 42')).toEqual({ mode: 'on', territoryId: 42 });
    for (const bad of ['', undefined, 'on x', 'off 3', 'on 1 2', 'take']) expect(parseLandArgs(bad)).toBeNull();
  });

  test('/admin_bandit_target: пусто — шалаш, site — стройка; прочее — синтаксис', () => {
    expect(parseBanditTargetArgs('')).toEqual({ site: false });
    expect(parseBanditTargetArgs(undefined)).toEqual({ site: false });
    expect(parseBanditTargetArgs(' SITE ')).toEqual({ site: true });
    for (const bad of ['hut', 'site 2', 'x']) expect(parseBanditTargetArgs(bad)).toBeNull();
  });

  test('/admin_pvp_target: пусто — plain, fled | me; прочее — синтаксис', () => {
    const { parsePvpTargetArgs } = require('../../src/services/adminPvpService');
    expect(parsePvpTargetArgs('')).toBe('plain');
    expect(parsePvpTargetArgs(undefined)).toBe('plain');
    expect(parsePvpTargetArgs(' FLED ')).toBe('fled');
    expect(parsePvpTargetArgs('me')).toBe('me');
    expect(parsePvpTargetArgs(' Nameless')).toBe('nameless');
    for (const bad of ['plain', 'fled me', 'x']) expect(parsePvpTargetArgs(bad)).toBeNull();
  });

  test('/admin_huts_reset: пусто — 30 трав, число 0..300; прочее — синтаксис', () => {
    expect(parseHutsResetArgs('')).toBe(30);
    expect(parseHutsResetArgs(undefined)).toBe(30);
    expect(parseHutsResetArgs(' 0 ')).toBe(0);
    expect(parseHutsResetArgs('300')).toBe(300);
    for (const bad of ['301', '-1', '2.5', 'x', '10 20']) expect(parseHutsResetArgs(bad)).toBeNull();
  });

  test('/admin_item: <ресурс или еда> [0..300], по умолчанию 10; прочее — синтаксис', () => {
    expect(parseItemArgs('wild_grain')).toEqual({ item: 'wild_grain', n: 10 });
    expect(parseItemArgs(' MUSHROOMS 6 ')).toEqual({ item: 'mushrooms', n: 6 });
    expect(parseItemArgs('flatbread 0')).toEqual({ item: 'flatbread', n: 0 });
    expect(parseItemArgs('reed 300')).toEqual({ item: 'reed', n: 300 });
    for (const bad of ['', undefined, 'gold 5', 'club', 'boot', 'reed 301', 'reed -1', 'reed x', 'reed 1 2']) expect(parseItemArgs(bad)).toBeNull();
  });

  test('/admin_stacks: пусто — жареное мясо, еда — как есть; не еда и лишнее — синтаксис', () => {
    expect(parseStacksArgs('')).toBe('fried_meat');
    expect(parseStacksArgs(undefined)).toBe('fried_meat');
    expect(parseStacksArgs(' BERRY_MIX ')).toBe('berry_mix');
    for (const bad of ['wood', 'stone_axe', 'coin_copper', 'fried_meat 2', 'x']) expect(parseStacksArgs(bad)).toBeNull();
  });

  test('/admin_slimes: пусто — 2, 2..20 — как есть; 0, 1, 21 и прочее — синтаксис', () => {
    expect(parseSlimesArgs('')).toBe(2);
    expect(parseSlimesArgs(undefined)).toBe(2);
    expect(parseSlimesArgs(' 5 ')).toBe(5);
    expect(parseSlimesArgs('20')).toBe(20);
    for (const bad of ['0', '1', '21', '-2', 'два', '2 3']) expect(parseSlimesArgs(bad)).toBeNull();
  });

  test('/admin_hp: пусто — 1, 1..999 — как есть; 0 и прочее — синтаксис', () => {
    expect(parseHpArgs('')).toBe(1);
    expect(parseHpArgs(undefined)).toBe(1);
    expect(parseHpArgs(' 5 ')).toBe(5);
    expect(parseHpArgs('999')).toBe(999);
    for (const bad of ['0', '1000', '-1', 'x', '1.5', '1 2']) expect(parseHpArgs(bad)).toBeNull();
  });

  test('/admin_stamina: пусто — 0, 0..999 — как есть; прочее — синтаксис', () => {
    expect(parseStaminaArgs('')).toBe(0);
    expect(parseStaminaArgs(undefined)).toBe(0);
    expect(parseStaminaArgs(' 3 ')).toBe(3);
    expect(parseStaminaArgs('999')).toBe(999);
    for (const bad of ['1000', '-1', 'x', '1.5', '1 2']) expect(parseStaminaArgs(bad)).toBeNull();
  });

  test('/admin_shelter: пусто — заселить, off — снять; прочее — синтаксис', () => {
    expect(parseShelterArgs('')).toBe('on');
    expect(parseShelterArgs(undefined)).toBe('on');
    expect(parseShelterArgs(' OFF ')).toBe('off');
    for (const bad of ['on', 'x', 'off 1', '1']) expect(parseShelterArgs(bad)).toBeNull();
  });

  test('/admin_neglect: пусто — запустение, off — снова работает; прочее — синтаксис', () => {
    expect(parseNeglectArgs('')).toBe('on');
    expect(parseNeglectArgs(undefined)).toBe('on');
    expect(parseNeglectArgs(' Off ')).toBe('off');
    for (const bad of ['on', 'x', 'off 1', '1']) expect(parseNeglectArgs(bad)).toBeNull();
  });

  test('/admin_fatigue: пусто — максимум, 0..100 — как есть; прочее — синтаксис', () => {
    expect(parseFatigueArgs('')).toBe(100);
    expect(parseFatigueArgs(undefined)).toBe(100);
    expect(parseFatigueArgs(' 0 ')).toBe(0);
    expect(parseFatigueArgs('40')).toBe(40);
    for (const bad of ['101', '-1', 'x', '1.5', '10 20']) expect(parseFatigueArgs(bad)).toBeNull();
  });

  test('/admin_terrain: ключ проходимого ландшафта; река, горы, пусто — синтаксис', () => {
    expect(parseTerrainArgs(' HILL ')).toBe('hill');
    expect(parseTerrainArgs('foothill')).toBe('foothill');
    for (const bad of ['', undefined, 'river', 'mountain', 'hill 2', 'tin_ore']) expect(parseTerrainArgs(bad)).toBeNull();
  });

  test('/admin_item: оловянной руды нет — синтаксис (2026-12-12)', () => {
    expect(parseItemArgs('tin_ore 5')).toBeNull();
    expect(parseItemArgs('copper_ore 4')).toEqual({ item: 'copper_ore', n: 4 });
  });

  test('/admin_master: ключ навыка; прочее — синтаксис', () => {
    expect(parseSkillArgs(' Foraging ')).toBe('foraging');
    expect(parseSkillArgs('mining')).toBe('mining');
    for (const bad of ['', undefined, 'magic', 'foraging 2']) expect(parseSkillArgs(bad)).toBeNull();
  });

  test('/admin_practice: навык и n 0..1000; прочее — синтаксис', () => {
    expect(parsePracticeArgs(' Foraging 100 ')).toEqual({ skill: 'foraging', n: 100 });
    expect(parsePracticeArgs('mining 0')).toEqual({ skill: 'mining', n: 0 });
    expect(parsePracticeArgs('mining 1000')).toEqual({ skill: 'mining', n: 1000 });
    for (const bad of ['', undefined, 'foraging', 'magic 10', 'foraging -1', 'foraging 1001', 'foraging 1.5', 'foraging 10 2']) {
      expect(parsePracticeArgs(bad)).toBeNull();
    }
  });

  test('adminOnly: только ID из ADMIN_IDS', async () => {
    const prev = process.env.ADMIN_IDS;
    process.env.ADMIN_IDS = ' 7, 22 ';
    const calls = [];
    const h = adminOnly(async (ctx) => { calls.push(ctx.from.id); });
    await h({ from: { id: 8 } });
    await h({ from: { id: 7 } });
    await h({ from: { id: 22 } });
    await h({});
    expect(calls).toEqual([7, 22]);
    process.env.ADMIN_IDS = prev ?? '';
  });
});
