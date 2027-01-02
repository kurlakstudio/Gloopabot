'use strict';

// Админ-команды для проверки на стенде. Действуют только на аккаунт того, кто вызвал.
// Доступ — по ADMIN_IDS (src/utils/admin.js); остальным команды молча не отвечают.

const players = require('../repositories/players');
const { rerollSlimeName, normalizeSlimeName, uniqueRandomName } = require('../services/playerService');
const world = require('../repositories/world');
const { NEXT_SLIME } = require('../constants/inspiration');
const { normalizeLanguage } = require('../locales');
const { isAdmin } = require('../utils/admin');
const { escapeHtml } = require('../utils/html');
const { pick } = require('./screens');
const adminLand = require('../services/adminLandService');
const adminBandit = require('../services/adminBanditService');
const adminPvp = require('../services/adminPvpService');
const adminHut = require('../services/adminHutService');
const adminManorHut = require('../services/adminManorHutService');
const adminBuildSite = require('../services/adminBuildSiteService');
const adminManorSite = require('../services/adminManorSiteService');
const adminArrive = require('../services/adminArriveService');
const adminRaidBoss = require('../services/adminRaidBossService');
const adminFinish = require('../services/adminFinishService');
const adminRoad = require('../services/adminRoadService');
const adminCastle = require('../services/adminCastleService');
const { DECREES } = require('../constants/decrees');
const adminShift = require('../services/adminShiftService');
const adminSmelter = require('../services/adminSmelterService');
const adminMint = require('../services/adminMintService');
const processingSim = require('../sim/processing');
const { BUILDINGS } = require('../constants/buildings');
const adminApplicant = require('../services/adminApplicantService');
const adminShelter = require('../services/adminShelterService');
const adminNeglect = require('../services/adminNeglectService');
const adminStarter = require('../services/adminStarterService');
const adminAutoplay = require('../services/adminAutoplayService');
const adminItem = require('../services/adminItemService');
const adminStack = require('../services/adminStackService');
const adminStorageFill = require('../services/adminStorageFillService');
const adminTerrain = require('../services/adminTerrainService');
const adminSkill = require('../services/adminSkillService');
const adminHunt = require('../services/adminHuntService');
const adminDigest = require('../services/adminDigestService');
const adminIntruder = require('../services/adminIntruderService');
const adminChronicle = require('../services/adminChronicleService');
const adminAlly = require('../services/adminAllyService');
const realm = require('../repositories/realm');
const tutorialService = require('../services/tutorialService');
const coords = require('../sim/coords');
const adminLastShare = require('../services/adminLastShareService');
const { TEMPERAMENT_KEYS } = require('../constants/autoplay');
const { FATIGUE } = require('../constants/needs');
const needs = require('../sim/needs');
const { SLIME_NAME } = require('../constants/sim');
const { renderMessage, splitLongText } = require('../worker/sender');

/**
 * Аргумент /admin_terrain: ключ проходимого ландшафта (hill, meadow…).
 * @returns {string|null}
 */
function parseTerrainArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  return adminTerrain.terrainKeys().includes(a) ? a : null;
}

/**
 * Аргумент /admin_master: ключ навыка (foraging, mining…).
 * @returns {string|null}
 */
function parseSkillArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  return adminSkill.skillKeys().includes(a) ? a : null;
}

/**
 * Аргументы /admin_practice: «<навык> <n>», n — целое 0..PRACTICE_MAX.
 * @returns {{ skill: string, n: number } | null} null — неверные аргументы
 */
function parsePracticeArgs(arg) {
  const parts = String(arg || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length !== 2 || !adminSkill.skillKeys().includes(parts[0]) || !/^\d+$/.test(parts[1])) return null;
  const n = Number(parts[1]);
  return n <= adminSkill.PRACTICE_MAX ? { skill: parts[0], n } : null;
}

/**
 * Аргумент /admin_house_name: «off» — снять имя рода; иначе — новое имя (правила имени слайма).
 * @returns {{ mode: 'off' } | { mode: 'set', name: string } | null} null — неверный аргумент
 */
function parseHouseNameArgs(arg) {
  const a = String(arg || '').trim();
  if (a.toLowerCase() === 'off') return { mode: 'off' };
  const name = normalizeSlimeName(a);
  return name ? { mode: 'set', name } : null;
}

/**
 * Аргумент /admin_shelter: пусто — заселить в шалаш рода, «off» — снять убежище.
 * @returns {'on'|'off'|null}
 */
function parseShelterArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'on';
  return a === 'off' ? 'off' : null;
}

/**
 * Аргумент /admin_neglect: пусто — усадьба в запустение, «off» — снова работает.
 * @returns {'on'|'off'|null}
 */
function parseNeglectArgs(arg) {
  return parseShelterArgs(arg);
}

function adminOnly(handler) {
  return async (ctx) => {
    if (!ctx.from || !isAdmin(ctx.from.id)) return undefined;
    return handler(ctx);
  };
}

function logAdminAction(ctx, action, details) {
  console.log(`[ADMIN] ${ctx.from.id} ${action}`, JSON.stringify(details));
}

/**
 * Аргумент языка: пусто — язык клиента Telegram; «ru»/«en» — явно.
 * @returns {'ru'|'en'|null} null — неверный аргумент
 */
function parseNameLanguage(arg, clientLanguage) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return normalizeLanguage(clientLanguage);
  return a === 'ru' || a === 'en' ? a : null;
}

/**
 * Аргументы /admin_land: «off» | «on» | «on <id территории>».
 * @returns {{ mode: 'off' } | { mode: 'on', territoryId: number|null } | null}
 */
function parseLandArgs(arg) {
  const parts = String(arg || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 1 && parts[0] === 'off') return { mode: 'off' };
  if (parts[0] !== 'on' || parts.length > 2) return null;
  if (parts.length === 1) return { mode: 'on', territoryId: null };
  return /^\d+$/.test(parts[1]) ? { mode: 'on', territoryId: Number(parts[1]) } : null;
}

/**
 * Аргумент /admin_bandit_target: пусто — готовый шалаш, «site» — стройка шалаша.
 * @returns {{ site: boolean } | null}
 */
function parseBanditTargetArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return { site: false };
  return a === 'site' ? { site: true } : null;
}

/**
 * Аргумент /admin_huts_reset: пусто — 30 трав, иначе число 0..300.
 * @returns {number|null} null — неверный аргумент
 */
function parseHutsResetArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return adminHut.HUT_HERBS;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n <= adminHut.HUT_HERBS_MAX ? n : null;
}

/**
 * Аргументы /admin_item: «<предмет> [n]», n — 0..300 (по умолчанию 10); предмет — ресурс или еда.
 * @returns {{ item: string, n: number } | null} null — неверные аргументы
 */
function parseItemArgs(arg) {
  const parts = String(arg || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length || parts.length > 2 || !adminItem.giveableItems().includes(parts[0])) return null;
  if (parts.length === 1) return { item: parts[0], n: adminItem.ADMIN_ITEM_DEFAULT };
  if (!/^\d+$/.test(parts[1])) return null;
  const n = Number(parts[1]);
  return n <= adminItem.ADMIN_ITEM_MAX ? { item: parts[0], n } : null;
}

/**
 * Аргумент /admin_stacks: еда (по умолчанию жареное мясо).
 * @returns {string|null} null — неверный аргумент
 */
function parseStacksArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return adminStack.ADMIN_STACKS_DEFAULT;
  return adminStack.stackableFoods().includes(a) ? a : null;
}

/**
 * Аргумент /admin_fatigue: усталость 0..FATIGUE.max, пусто — FATIGUE.max.
 * @returns {number|null}
 */
function parseFatigueArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return FATIGUE.max;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n <= FATIGUE.max ? n : null;
}

/** Предел аргумента /admin_hp (выше всё равно срежется до максимума здоровья слайма). */
const ADMIN_HP_MAX = 999;

/**
 * Аргумент /admin_hp: здоровье 1..ADMIN_HP_MAX, пусто — 1.
 * @returns {number|null}
 */
function parseHpArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return 1;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n >= 1 && n <= ADMIN_HP_MAX ? n : null;
}

/**
 * Аргумент /admin_stamina: выносливость 0..ADMIN_HP_MAX, пусто — 0.
 * @returns {number|null}
 */
function parseStaminaArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return 0;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n <= ADMIN_HP_MAX ? n : null;
}

/**
 * Аргумент /admin_slimes: сколько слаймов должно быть в роду, 2..NEXT_SLIME.maxSlimes (по умолчанию 2).
 * @returns {number|null} null — неверный аргумент
 */
function parseSlimesArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return 2;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n >= 2 && n <= NEXT_SLIME.maxSlimes ? n : null;
}

function registerAdminHandlers(bot, { database, combat = null, digest = null, afk = null, movement = null, activity = null }) {
  // /admin_land off | on [id] — своему роду: снять всю землю (и господина) / дать ничью территорию.
  // Для проверки «👑 Страна» без земли и с землёй (GDD §3.8.4).
  bot.command('admin_land', adminOnly(async (ctx) => {
    const args = parseLandArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.land_usage'));
      return;
    }
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const now = new Date();
    if (args.mode === 'off') {
      const r = await database.transaction((db) => adminLand.releaseLand(db, house.id, now));
      logAdminAction(ctx, 'land_off', { houseId: house.id, ...r });
      await ctx.reply(ctx.t(r.territories || r.leftLiege ? 'admin.land_off_done' : 'admin.land_off_already', { count: r.territories }));
      return;
    }
    const r = await database.transaction((db) => adminLand.grantLand(db, house.id, args.territoryId, now));
    logAdminAction(ctx, 'land_on', { houseId: house.id, territoryId: r.territory?.id ?? args.territoryId, status: r.status });
    const name = r.territory ? escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en)) : '';
    await ctx.reply(ctx.t(`admin.land_on_${r.status}`, { name, id: r.territory?.id ?? args.territoryId }), { parse_mode: 'HTML' });
  }));

  // /admin_ally [offer|off] — союз со служебным родом «🎯 Мишень» (ему даётся страна): offer — мишень
  // предлагает союз твоему роду; off — снять союз и предложения, чтобы предложить самому (GDD §3.8).
  bot.command('admin_ally', adminOnly(async (ctx) => {
    const mode = adminAlly.parseAllyArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.ally_usage'));
      return;
    }
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminAlly.setupAlly(db, ctx.from.id, house.id, mode, new Date()));
    logAdminAction(ctx, 'ally', { houseId: house.id, mode, targetHouseId: r.targetHouseId, status: r.status });
    const target = r.targetHouseId ? escapeHtml(await realm.houseLabel(database, r.targetHouseId, ctx.lang)) : '';
    await ctx.reply(ctx.t(`admin.ally_${r.status}`, { house: target }), { parse_mode: 'HTML' });
  }));

  // /admin_bandit_target [site] — чужой шалаш (или его стройка) с травой ×10 на клетке выбранного
  // слайма: проверить «🗡 Разграбить» в стартовой зоне и вне её (GDD §6.3.2). Мишень у админа одна.
  bot.command('admin_bandit_target', adminOnly(async (ctx) => {
    const args = parseBanditTargetArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.bandit_target_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminBandit.placeTarget(db, ctx.from.id, slime, args));
    logAdminAction(ctx, 'bandit_target', { buildingId: r.building.id, q: slime.q, r: slime.r, site: args.site, starter: r.starter });
    await ctx.reply(ctx.t(args.site ? 'admin.bandit_target_site' : 'admin.bandit_target_hut', {
      ...coords.params(r.building), item: ctx.t(`item.${adminBandit.TARGET_ITEM}`), n: adminBandit.TARGET_QUANTITY,
      zone: ctx.t(r.starter ? 'admin.bandit_target_starter' : 'admin.bandit_target_open')
    }));
  }));

  // /admin_pvp_target [fled|me|nameless] — чужой слайм «Мишень» на клетке выбранного слайма: проверить
  // «⚔️ Напасть» в «🔨 Делах» и защиту после бегства (GDD §6.3.1). fled — мишень только что
  // сбежала из боя, me — только что сбежал твой слайм (минута защиты). Мишень у админа одна.
  bot.command('admin_pvp_target', adminOnly(async (ctx) => {
    const mode = adminPvp.parsePvpTargetArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.pvp_target_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminPvp.placePvpTarget(db, ctx.from.id, slime, mode, new Date()));
    logAdminAction(ctx, 'pvp_target', { slimeId: slime.id, targetId: r.target?.id, mode, status: r.status });
    if (r.status === 'busy') {
      await ctx.reply(ctx.t('admin.pvp_target_busy'));
      return;
    }
    await ctx.reply([
      ctx.t('admin.pvp_target_done', { ...coords.params(slime) }),
      ctx.t(`admin.pvp_target_${mode}`, { name: slime.name }),
      ctx.t(r.starter ? 'admin.pvp_target_starter' : 'admin.pvp_target_open')
    ].join('\n'));
  }));

  // /admin_intruder [go|raid] — чужой слайм «Мишень» идёт к своей усадьбе, складу рода или шалашу
  // на клетке выбранного слайма (go) или грабит эту постройку (raid): проверить «👀 … идёт» и ход
  // разбоя (GDD §6.3.3). Мишень у админа одна; «раз в час» для неё сбрасывается.
  // /admin_chronicle [id территории] — пример летописи о территории (без id — клетки выбранного слайма,
  // GDD §8.2.3): с припиской страны, если земля — страны с названием. В группу не шлёт, ничего не меняет.
  bot.command('admin_chronicle', adminOnly(async (ctx) => {
    const args = adminChronicle.parseChronicleArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.chronicle_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await adminChronicle.previewChronicle(database, slime, ctx.lang, args);
    logAdminAction(ctx, 'chronicle', { slimeId: slime.id, territoryId: args.territoryId, ok: r.ok });
    if (!r.ok) {
      await ctx.reply(ctx.t('admin.chronicle_no_territory'));
      return;
    }
    await ctx.reply(`${ctx.t('admin.chronicle_preview')}\n\n${r.text}`, { parse_mode: 'HTML' });
  }));

  bot.command('admin_intruder', adminOnly(async (ctx) => {
    const mode = adminIntruder.parseIntruderArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.intruder_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminIntruder.placeIntruder(db, ctx.from.id, slime, mode, new Date()));
    if (!r.ok) {
      logAdminAction(ctx, 'intruder', { slimeId: slime.id, mode, reason: r.reason });
      await ctx.reply(ctx.t(r.reason === 'busy' ? 'admin.pvp_target_busy' : `admin.intruder_${r.reason}`));
      return;
    }
    const { systemClock } = require('../sim/clock');
    const { createMovementService } = require('../services/movementService');
    const { createActivityService } = require('../services/activityService');
    if (mode === 'go') await (movement || createMovementService({ database, clock: systemClock })).startMove(r.target.id, { q: slime.q, r: slime.r });
    else await (activity || createActivityService({ database, clock: systemClock })).startBanditry(r.target.id, r.building.id);
    logAdminAction(ctx, 'intruder', { slimeId: slime.id, mode, targetId: r.target.id, buildingId: r.building.id });
    await ctx.reply(ctx.t(`admin.intruder_${mode}`, { kind: ctx.t(`building.${r.building.kind}`), ...coords.params(r.building) }));
  }));

  // /admin_house_name off | <имя> — своему роду снять имя (род «безфамильный», GDD §3.7) или
  // дать имя снова: проверить подпись своего рода без имени. Только свой род, идемпотентно.
  bot.command('admin_house_name', adminOnly(async (ctx) => {
    const args = parseHouseNameArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.house_name_usage', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength }));
      return;
    }
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    if (args.mode === 'off') {
      await database.query('UPDATE houses SET name = NULL WHERE id = $1', [house.id]);
      logAdminAction(ctx, 'house_name', { houseId: house.id, mode: 'off', was: house.name });
      await ctx.reply(house.name
        ? ctx.t('admin.house_name_off', { name: escapeHtml(house.name) })
        : ctx.t('admin.house_name_already_off'), { parse_mode: 'HTML' });
      return;
    }
    const ok = await players.renameHouse(database, house.id, args.name);
    logAdminAction(ctx, 'house_name', { houseId: house.id, mode: 'set', name: args.name, ok });
    await ctx.reply(ok
      ? ctx.t('admin.house_name_set', { name: escapeHtml(args.name) })
      : ctx.t('slimes.house_name_taken', { name: escapeHtml(args.name) }), { parse_mode: 'HTML' });
  }));

  // /admin_huts_reset [n] — своему роду снести все шалаши и стройки шалашей, выбранному слайму —
  // трава в сумке ровно n (по умолчанию 30): проверить вопрос перед новым шалашом (GDD §3.9.4).
  bot.command('admin_huts_reset', adminOnly(async (ctx) => {
    const herbs = parseHutsResetArgs(ctx.match);
    if (herbs === null) {
      await ctx.reply(ctx.t('admin.huts_reset_usage', { n: adminHut.HUT_HERBS, max: adminHut.HUT_HERBS_MAX }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminHut.resetHuts(db, slime.house_id, slime.id, herbs));
    logAdminAction(ctx, 'huts_reset', { houseId: slime.house_id, slimeId: slime.id, ...r });
    await ctx.reply(ctx.t('admin.huts_reset_done', { huts: r.huts, n: r.herbs, item: ctx.t('item.herbs') }));
  }));

  // /admin_manor_hut — роду выбранного слайма готовые усадьба и шалаш на одной клетке, слайм —
  // туда: проверить, что в «🎒 Вещах» видны оба склада (GDD §3.9.4). Аргументов нет; повтор — то же.
  bot.command('admin_manor_hut', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.manor_hut_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminManorHut.placeManorHut(db, user.selected_slime_id, new Date()));
    logAdminAction(ctx, 'manor_hut', { slimeId: user.selected_slime_id, ...r, territory: r.territory?.id });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.manor_hut_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t('admin.manor_hut_done', {
      ...coords.params(r.cell), territory: escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en))
    }), { parse_mode: 'HTML' });
  }));

  // /admin_build_site — роду выбранного слайма стройка «Кожевни» со всеми материалами на своей
  // земле, слайм — туда: проверить указ «🏗 Стройка» слабым строителем (баг 2026-12-18). Аргументов нет.
  bot.command('admin_build_site', adminOnly(async (ctx) => {
    const args = adminBuildSite.parseBuildSiteArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.build_site_usage', { min: adminBuildSite.ADMIN_SITE_BUILDER }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminBuildSite.placeFullSite(db, user.selected_slime_id, { gather: args.gather, now: new Date() }));
    logAdminAction(ctx, args.gather ? 'build_site_gather' : 'build_site', { slimeId: user.selected_slime_id, ...r, territory: r.territory?.id });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.build_site_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(args.gather ? 'admin.build_site_gather_done' : 'admin.build_site_done', {
      ...coords.params(r.cell), min: adminBuildSite.ADMIN_SITE_BUILDER,
      territory: escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en)),
      list: r.missing.map((k) => ctx.t(`item.${k}`)).join(', ')
    }), { parse_mode: 'HTML' });
  }));

  // /admin_manor_site — роду выбранного слайма стройка усадьбы со всеми материалами на ближайшей
  // ничьей территории; слайм остаётся на месте: проверить, что указ «🏗 Стройка» ведёт туда
  // (баг 2026-12-21). Аргументов нет; повтор — та же стройка.
  bot.command('admin_manor_site', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.manor_site_usage', { cells: DECREES.maxCells }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminManorSite.placeManorSite(db, user.selected_slime_id));
    logAdminAction(ctx, 'manor_site', { slimeId: user.selected_slime_id, ...r, territory: r.territory?.id });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.manor_site_${r.reason}`, { cells: DECREES.maxCells }));
      return;
    }
    await ctx.reply(ctx.t('admin.manor_site_done', {
      ...coords.params(r.cell), d: r.distance,
      territory: escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en))
    }), { parse_mode: 'HTML' });
  }));

  // /admin_arrive — текущий путь выбранного слайма завершён сразу: он на клетке цели, в АФК сразу
  // думает дальше. Проверить, что делает слайм по приходу (указ «🏗 Стройка», 2026-12-21), не
  // дожидаясь шагов реального времени. Аргументов нет; не в пути — ничего не меняет.
  bot.command('admin_arrive', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.arrive_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminArrive.finishMove(db, user.selected_slime_id, new Date()));
    logAdminAction(ctx, 'arrive', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.arrive_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(r.auto ? 'admin.arrive_done_auto' : 'admin.arrive_done', coords.params(r.cell)));
  }));

  // /admin_raid_boss [здоровье] [veteran] [near] | off — на территории выбранного слайма живой рейд-босс
  // (near — на ближайшей территории вне его страны, для карты района GDD §15.5)
  // (veteran — слайм записан бившимся с ним), off — боссы территории сняты: проверить указ
  // «🐉 Боссы» (GDD §3.15.3, 2026-12-21). Повтор — то же.
  bot.command('admin_raid_boss', adminOnly(async (ctx) => {
    const args = adminRaidBoss.parseRaidBossArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.raid_boss_usage', { max: adminRaidBoss.ADMIN_BOSS_HP_MAX }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminRaidBoss.setRaidBoss(db, user.selected_slime_id, args, new Date()));
    logAdminAction(ctx, 'raid_boss', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : r.reason === 'no_near' ? 'admin.raid_boss_no_near' : 'admin.raid_boss_no_territory'));
      return;
    }
    if (r.off) {
      await ctx.reply(ctx.t(r.removed ? 'admin.raid_boss_off' : 'admin.raid_boss_off_already', { n: r.removed }));
      return;
    }
    const lines = [r.near
      ? ctx.t(r.created ? 'admin.raid_boss_near_done' : 'admin.raid_boss_near_already', {
        boss: ctx.t(`monster.${r.bossKey}`), hp: r.hp, max: r.maxHp, steps: r.near.steps, ...coords.params(r.near.cell),
        territory: (ctx.lang === 'en' ? r.near.name_en || r.near.name_ru : r.near.name_ru || r.near.name_en) || '—'
      })
      : ctx.t(r.created ? 'admin.raid_boss_done' : 'admin.raid_boss_already', { boss: ctx.t(`monster.${r.bossKey}`), hp: r.hp, max: r.maxHp })];
    if (r.veteran) lines.push(ctx.t('admin.raid_boss_veteran'));
    await ctx.reply(lines.join('\n'));
  }));

  // /admin_finish — текущее занятие выбранного слайма (ремесло, сбор, стройка, сон…) кончается сразу:
  // проверить указ «🐉 Боссы», не дожидаясь 30 мин ремесла (2026-12-21). Аргументов нет.
  bot.command('admin_finish', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.finish_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminFinish.finishActivity(db, user.selected_slime_id, new Date()));
    logAdminAction(ctx, 'finish', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.finish_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t('admin.finish_done'));
  }));

  // /admin_road — роду выбранного слайма действующая дорога от его клетки к соседней (GDD §3.9.10):
  // проверить содержание дорог во «Владениях» (§8.7) без стройки на своей земле. Повтор — «уже».
  bot.command('admin_road', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.road_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminRoad.grantRoad(db, user.selected_slime_id));
    logAdminAction(ctx, 'road', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.road_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.road_already' : 'admin.road_done', { ...coords.params(r), n: r.count }));
  }));

  // /admin_castle — роду выбранного слайма титул графа района усадьбы и замок (GDD §3.9.3a): проверить
  // выкуп земли. В районе остаётся ничья земля, в казне — не меньше 100 медных, сегодняшний выкуп снят.
  bot.command('admin_castle', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.castle_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminCastle.placeCastle(db, user.selected_slime_id, new Date()));
    logAdminAction(ctx, 'castle', { slimeId: user.selected_slime_id, ok: r.ok, reason: r.reason, granted: r.granted, upgraded: r.upgraded });
    if (!r.ok) {
      const key = r.reason === 'no_slime' ? 'admin.no_slime' : r.reason === 'district_full' ? 'admin.castle_district_full' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    await ctx.reply(ctx.t('admin.castle_done', {
      territory: escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en)),
      district: escapeHtml(pick(ctx.lang, r.district.name_ru, r.district.name_en)), granted: r.granted, free: r.free, coins: r.coins
    }), { parse_mode: 'HTML' });
  }));

  // /admin_shift — выбранный слайм встаёт на смену (GDD §3.14.2): нанят — у своей постройки, нет —
  // смотрителем усадьбы рода (как /admin_manor_hut); нет вдохновения — пробное на сутки. Проверить
  // отметку «💼» в ряду слаймов (GDD §8.6 п. 4). Аргументов нет; на смене — «уже».
  bot.command('admin_shift', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.shift_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminShift.prepareShift(db, slimeId, new Date()));
    if (!r.ok) {
      logAdminAction(ctx, 'shift', { slimeId, reason: r.reason });
      const key = r.reason === 'no_slime' ? 'admin.no_slime'
        : r.reason === 'taken' ? 'admin.shift_taken' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    if (!r.already) {
      const { systemClock } = require('../sim/clock');
      const { createActivityService } = require('../services/activityService');
      await (activity || createActivityService({ database, clock: systemClock })).startShift(slimeId);
    }
    logAdminAction(ctx, 'shift', { slimeId, buildingId: r.buildingId, already: Boolean(r.already), inspired: r.inspired });
    await ctx.reply(ctx.t(r.already ? 'admin.shift_already' : 'admin.shift_done', {
      kind: ctx.t(`building.${r.kind}`), ...coords.params(r)
    }));
  }));

  // /admin_last_share <ресурс> — «последнее не делят» (GDD §3.6.1, 2026-12-31): на клетке выбранного
  // слайма второй слайм рода добывает ресурс, запас ресурса на территории — 1. Дальше выбранному
  // включить АФК со сценарием добычи этого ресурса. Повтор — «уже».
  bot.command('admin_last_share', adminOnly(async (ctx) => {
    const resource = adminLastShare.parseResource(ctx.match);
    if (!resource) {
      await ctx.reply(ctx.t('admin.last_share_usage', { list: adminLastShare.resourceKeys().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminLastShare.prepare(db, slimeId, resource, new Date()));
    let minutes = null;
    if (r.ok && r.startMate) {
      const { systemClock } = require('../sim/clock');
      const { createActivityService } = require('../services/activityService');
      try {
        minutes = Math.round((await (activity || createActivityService({ database, clock: systemClock })).startGather(r.mateId, resource)).minutes);
      } catch (err) {
        if (!err.code) throw err;
        logAdminAction(ctx, 'last_share', { slimeId, resource, mateId: r.mateId, reason: err.code });
        await ctx.reply(ctx.t('admin.last_share_mate_failed', { name: r.mateName, reason: err.code }));
        return;
      }
    }
    logAdminAction(ctx, 'last_share', { slimeId, resource, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.last_share_${r.reason}`, { resource: ctx.t(`item.${resource}`) }));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.last_share_already' : 'admin.last_share_done', {
      name: r.mateName, resource: ctx.t(`item.${resource}`), minutes: minutes ?? '—', ...coords.params(r)
    }));
  }));

  // /admin_smelter — роду выбранного слайма усадьба и готовая плавильня рядом; склад плавильни пуст, на
  // складе усадьбы ровно 4 медной руды и 2 дерева; слайм нанят плавильщиком и стоит у плавильни.
  // Проверить, что работник берёт сырьё с других складов рода (GDD §3.9.9, 2026-12-31). Аргументов нет.
  bot.command('admin_smelter', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.smelter_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminSmelter.placeSmelter(db, slimeId, new Date()));
    logAdminAction(ctx, 'smelter', { slimeId, ...r });
    if (!r.ok) {
      const key = r.reason === 'no_slime' ? 'admin.no_slime' : r.reason === 'taken' ? 'admin.smelter_taken' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    await ctx.reply(ctx.t('admin.smelter_done', { ...coords.params(r.cell), ore: adminSmelter.ADMIN_RAW.copper_ore, wood: adminSmelter.ADMIN_RAW.wood }));
  }));

  // /admin_mint [качество 1–5] — роду выбранного слайма усадьба и готовый монетный двор рядом; на складе
  // двора ровно 1 слиток и 1 дерево этого качества (по умолчанию 1); слайм нанят на двор и стоит у него.
  // Проверить чеканку «качество × 3» (GDD §3.9.9, 2027-01-02).
  bot.command('admin_mint', adminOnly(async (ctx) => {
    const quality = adminMint.parseMintArgs(ctx.match);
    if (!quality) {
      await ctx.reply(ctx.t('admin.mint_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminMint.placeMint(db, slimeId, quality, new Date()));
    logAdminAction(ctx, 'mint', { slimeId, quality, ...r });
    if (!r.ok) {
      const key = r.reason === 'no_slime' ? 'admin.no_slime' : r.reason === 'taken' ? 'admin.mint_taken' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    await ctx.reply(ctx.t('admin.mint_done', { ...coords.params(r.cell), quality, coins: processingSim.yieldByQuality({ q: [{ quality, quantity: 1 }] }, BUILDINGS.mint.process.perQuality) }));
  }));

  // /admin_applicant [none] — чужой слайм «Мишень» (род «🎯 Мишень», правитель страны «🎯 Земли
  // Мишени»; none — без страны) подаёт заявку смотрителем в усадьбу рода выбранного слайма (нет
  // усадьбы — как /admin_manor_hut): проверить подпись заявителя родом и страной (GDD §3.14.1).
  // Повтор — заново (прежняя заявка Мишени снимается).
  bot.command('admin_applicant', adminOnly(async (ctx) => {
    const mode = adminApplicant.parseApplicantArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.applicant_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminApplicant.placeApplicant(db, ctx.from.id, slimeId, mode, new Date()));
    logAdminAction(ctx, 'applicant', { slimeId, mode, ...r });
    if (!r.ok) {
      const key = r.reason === 'no_slime' ? 'admin.no_slime'
        : r.reason === 'target_busy' ? 'admin.pvp_target_busy'
          : r.reason === 'taken' ? 'admin.applicant_taken' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    await ctx.reply(r.realm
      ? ctx.t('admin.applicant_done', { realm: escapeHtml(r.realm), ...coords.params(r) })
      : ctx.t('admin.applicant_done_none', coords.params(r)), { parse_mode: 'HTML' });
  }));

  // /admin_shelter [off] — выбранному слайму убежище в шалаше рода (усадьба и шалаш, как
  // /admin_manor_hut, слайм заселён) / off — убежища нет. Проверить воскрешение в убежище (GDD §3.3).
  bot.command('admin_shelter', adminOnly(async (ctx) => {
    const mode = parseShelterArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.shelter_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    if (mode === 'off') {
      const r = await database.transaction((db) => adminShelter.clearShelter(db, slimeId));
      logAdminAction(ctx, 'shelter_off', { slimeId, removed: r.removed });
      await ctx.reply(ctx.t(r.removed ? 'admin.shelter_off' : 'admin.shelter_off_already'));
      return;
    }
    const r = await database.transaction((db) => adminShelter.settleShelter(db, slimeId, new Date()));
    logAdminAction(ctx, 'shelter', { slimeId, ...r, territory: r.territory?.id });
    if (!r.ok) {
      const key = r.reason === 'no_slime' ? 'admin.no_slime'
        : r.reason === 'capacity' ? 'admin.shelter_capacity' : `admin.manor_hut_${r.reason}`;
      await ctx.reply(ctx.t(key));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.shelter_already' : 'admin.shelter_done', {
      ...coords.params(r.cell), territory: escapeHtml(pick(ctx.lang, r.territory.name_ru, r.territory.name_en))
    }), { parse_mode: 'HTML' });
  }));

  // /admin_neglect [off] — усадьба рода выбранного слайма в запустении, прочность −25 % / off —
  // работает, прочность полная: проверить «Сдать на содержание» и «Сдать на ремонт» (GDD §3.9.5).
  bot.command('admin_neglect', adminOnly(async (ctx) => {
    const mode = parseNeglectArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.neglect_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminNeglect.setNeglect(db, user.selected_slime_id, mode));
    logAdminAction(ctx, mode === 'off' ? 'neglect_off' : 'neglect', { slimeId: user.selected_slime_id, ok: r.ok, reason: r.reason, buildingId: r.building?.id, already: r.already });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : 'admin.neglect_no_manor'));
      return;
    }
    const key = `admin.neglect_${mode === 'off' ? 'off' : 'on'}${r.already ? '_already' : ''}`;
    await ctx.reply(ctx.t(key, { ...coords.params(r.building), durability: r.durability, max: r.max }));
  }));

  // /admin_die — выбранный живой слайм гибнет как от зверя (обычный штраф гибели), воскрешение —
  // через минуту: проверить, где он воскреснет (GDD §3.3). Аргументов нет.
  bot.command('admin_die', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.die_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id || !combat) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const slimeId = user.selected_slime_id;
    const r = await database.transaction((db) => adminShelter.killSlime(db, combat, slimeId, new Date()));
    logAdminAction(ctx, 'die', { slimeId, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'dead' ? 'admin.hp_dead' : 'admin.no_slime'));
      return;
    }
    await ctx.reply(ctx.t('admin.die_done'));
  }));

  // /admin_item <предмет> [n] — у выбранного слайма в сумке ровно n предмета (по умолчанию 10):
  // материалы для проверки ремесла и готовки на стенде.
  bot.command('admin_item', adminOnly(async (ctx) => {
    const args = parseItemArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.item_usage', {
        n: adminItem.ADMIN_ITEM_DEFAULT, max: adminItem.ADMIN_ITEM_MAX, items: adminItem.giveableItems().join(', ')
      }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const n = await database.transaction((db) => adminItem.setBagItem(db, user.selected_slime_id, args.item, args.n));
    logAdminAction(ctx, 'item', { slimeId: user.selected_slime_id, item: args.item, n });
    await ctx.reply(ctx.t('admin.item_done', { item: ctx.t(`item.${args.item}`), n }));
  }));

  // /admin_stacks [еда] — в сумке выбранного слайма ровно 4 🟢 этой еды из двух порций «от разных
  // поваров» (баг «не стакается», GDD §3.13.3): должна быть одна стопка ×4.
  bot.command('admin_stacks', adminOnly(async (ctx) => {
    const item = parseStacksArgs(ctx.match);
    if (!item) {
      await ctx.reply(ctx.t('admin.stacks_usage', { item: adminStack.ADMIN_STACKS_DEFAULT, items: adminStack.stackableFoods().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminStack.makeCookedStacks(db, slime, item));
    logAdminAction(ctx, 'stacks', { slimeId: slime.id, item, ...r });
    await ctx.reply(ctx.t('admin.stacks_done', { item: ctx.t(`item.${item}`), stacks: r.stacks, n: r.total }));
  }));

  // /admin_storage_fill — склад усадьбы рода выбранного слайма забит десятками стопок (вид × качество):
  // проверить, что длинный склад листается и кнопки внизу на месте (баг игрока 2026-12-16).
  // Аргументов нет; повтор — то же.
  bot.command('admin_storage_fill', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.storage_fill_usage', { n: adminStorageFill.ADMIN_FILL_KINDS.length * adminStorageFill.ADMIN_FILL_QUALITIES.length }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminStorageFill.fillManorStorage(db, user.selected_slime_id));
    logAdminAction(ctx, 'storage_fill', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : 'admin.storage_fill_no_manor'));
      return;
    }
    await ctx.reply(ctx.t('admin.storage_fill_done', { filled: r.filled, stacks: r.stacks, qty: adminStorageFill.ADMIN_FILL_QTY }));
  }));

  // /admin_fatigue [n] — у выбранного слайма усталость ровно n (по умолчанию максимум): чтобы
  // уложить спать кнопкой «💤 Поспать» и проверить, что во сне не едят (GDD §3.5.1).
  bot.command('admin_fatigue', adminOnly(async (ctx) => {
    const n = parseFatigueArgs(ctx.match);
    if (n === null) {
      await ctx.reply(ctx.t('admin.fatigue_usage', { max: FATIGUE.max }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    await players.updateSlimeNeeds(database, user.selected_slime_id, { fatigue: n });
    logAdminAction(ctx, 'fatigue', { slimeId: user.selected_slime_id, fatigue: n });
    await ctx.reply(ctx.t('admin.fatigue_done', { n, max: FATIGUE.max }));
  }));

  // /admin_hp [n] — у выбранного (живого) слайма здоровье ровно n, не выше максимума (по умолчанию 1):
  // проверить итог боя с гибелью — кнопку «Открыть экран» вместо «Охотиться ещё» (пожелание 2026-12-12).
  bot.command('admin_hp', adminOnly(async (ctx) => {
    const n = parseHpArgs(ctx.match);
    if (n === null) {
      await ctx.reply(ctx.t('admin.hp_usage', { max: ADMIN_HP_MAX }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    if (slime.state === 'dead') {
      await ctx.reply(ctx.t('admin.hp_dead'));
      return;
    }
    const now = new Date();
    const hp = Math.min(n, needs.maxStats(slime.food_slots, now).hp);
    await players.updateSlimeNeeds(database, slime.id, { hp, hp_at: now });
    logAdminAction(ctx, 'hp', { slimeId: slime.id, hp });
    await ctx.reply(ctx.t('admin.hp_done', { n: hp, max: needs.maxStats(slime.food_slots, now).hp }));
  }));

  // /admin_stamina [n] — у выбранного (живого) слайма выносливость ровно n, не выше максимума (по умолчанию 0):
  // проверить экран боя без сил — ⚡ в строке, «не хватило выносливости» и «только блок» (баг-репорт 2026-12-15).
  // Можно и посреди боя: следующий ход считает выносливость от этой отметки.
  bot.command('admin_stamina', adminOnly(async (ctx) => {
    const n = parseStaminaArgs(ctx.match);
    if (n === null) {
      await ctx.reply(ctx.t('admin.stamina_usage', { max: ADMIN_HP_MAX }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const slime = user?.selected_slime_id ? await players.getSlime(database, user.selected_slime_id) : null;
    if (!slime) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    if (slime.state === 'dead') {
      await ctx.reply(ctx.t('admin.hp_dead'));
      return;
    }
    const now = new Date();
    const max = needs.maxStats(slime.food_slots, now).stamina;
    const stamina = Math.min(n, max);
    await players.updateSlimeNeeds(database, slime.id, { stamina, stamina_at: now });
    logAdminAction(ctx, 'stamina', { slimeId: slime.id, stamina });
    await ctx.reply(ctx.t('admin.stamina_done', { n: stamina, max }));
  }));

  // /admin_slimes [n] — в роду вызвавшего не меньше n слаймов (по умолчанию 2): недостающие рождаются
  // в случайной клетке стартовой зоны, выбранный не меняется; хватает — «уже». Проверить переключатель
  // слаймов и его отметки (GDD §8.6) без порога нового слайма.
  bot.command('admin_slimes', adminOnly(async (ctx) => {
    const n = parseSlimesArgs(ctx.match);
    if (n === null) {
      await ctx.reply(ctx.t('admin.slimes_usage', { max: NEXT_SLIME.maxSlimes }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const house = user ? await players.getHouseByUser(database, ctx.from.id) : null;
    if (!house) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const created = await database.transaction(async (db) => {
      await db.query('SELECT id FROM houses WHERE id = $1 FOR UPDATE', [house.id]);
      const have = (await players.listSlimesOfHouse(db, house.id)).length;
      const born = [];
      for (let i = have; i < n; i++) {
        const spawn = await world.getRandomSpawnCell(db);
        born.push(await players.createSlime(db, { houseId: house.id, name: await uniqueRandomName(db, user.language, Math.random), q: spawn.q, r: spawn.r }));
      }
      return born;
    });
    logAdminAction(ctx, 'slimes', { houseId: house.id, n, created: created.map((x) => x.id) });
    await ctx.reply(created.length
      ? ctx.t('admin.slimes_done', { n, names: created.map((x) => escapeHtml(x.name)).join(', ') })
      : ctx.t('admin.slimes_already', { n }), { parse_mode: 'HTML' });
  }));

  // /admin_starter — выбранный (свободный) слайм встаёт в центр стартовой зоны: проверить
  // «🌾 Выйти из стартовой зоны» (GDD §15.5). Аргументов нет.
  bot.command('admin_starter', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim()) {
      await ctx.reply(ctx.t('admin.starter_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminStarter.moveToStarter(db, user.selected_slime_id));
    logAdminAction(ctx, 'starter', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.starter_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t('admin.starter_done', coords.params(r.cell)));
  }));

  // /admin_terrain <ландшафт> — выбранный (свободный) слайм встаёт на ближайшую клетку ландшафта:
  // проверить добычу на нём (холм — камень и медная руда, олова нет, GDD §15). Повтор — на месте.
  bot.command('admin_terrain', adminOnly(async (ctx) => {
    const terrain = parseTerrainArgs(ctx.match);
    if (!terrain) {
      await ctx.reply(ctx.t('admin.terrain_usage', { list: adminTerrain.terrainKeys().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminTerrain.moveToTerrain(db, user.selected_slime_id, terrain));
    logAdminAction(ctx, 'terrain', { slimeId: user.selected_slime_id, terrain, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.terrain_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.terrain_already' : 'admin.terrain_done', { terrain: ctx.t(`terrain.${terrain}`), ...coords.params(r.cell) }));
  }));

  // /admin_free_cell [ландшафт] — выбранный слайм встаёт на свободную клетку своей территории
  // (с ландшафтом — только такого): проверить «🏗 Заложить постройку» и выбор вида (2027-01-02).
  bot.command('admin_free_cell', adminOnly(async (ctx) => {
    const arg = String(ctx.match || '').trim();
    const terrain = arg ? parseTerrainArgs(arg) : null;
    if (arg && !terrain) {
      await ctx.reply(ctx.t('admin.free_cell_usage', { list: adminTerrain.terrainKeys().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminTerrain.moveToFreeOwnCell(db, user.selected_slime_id, terrain));
    logAdminAction(ctx, 'free_cell', { slimeId: user.selected_slime_id, terrain, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.free_cell_${r.reason}`, { terrain: terrain ? ` «${ctx.t(`terrain.${terrain}`)}»` : '' }));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.free_cell_already' : 'admin.free_cell_done', { terrain: ctx.t(`terrain.${r.cell.terrain}`), ...coords.params(r.cell) }));
  }));

  // /admin_path <1–8|done|reset> — путь новичка (GDD §9.2, §9.4) на шаг N: все до него закрыты,
  // открыто то, что положено шагу; done — путь пройден (всё открыто); reset — с начала.
  bot.command('admin_path', adminOnly(async (ctx) => {
    const arg = String(ctx.match || '').trim().toLowerCase();
    const ok = arg && await database.transaction((db) => tutorialService.setPath(db, ctx.from.id, arg, new Date()));
    if (!ok) {
      await ctx.reply(ctx.t('admin.path_usage'));
      return;
    }
    logAdminAction(ctx, 'path', { target: arg });
    await ctx.reply(ctx.t('admin.path_done', { target: arg }));
  }));

  // /admin_master <навык> — у выбранного слайма навык освоен: поставить его в сценарий и
  // включить АФК на стенде (GDD §5). Повтор — «уже освоен».
  bot.command('admin_master', adminOnly(async (ctx) => {
    const skill = parseSkillArgs(ctx.match);
    if (!skill) {
      await ctx.reply(ctx.t('admin.master_usage', { list: adminSkill.skillKeys().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminSkill.masterSkill(db, user.selected_slime_id, skill, new Date()));
    logAdminAction(ctx, 'master', { slimeId: user.selected_slime_id, skill, ...r });
    await ctx.reply(ctx.t(r.already ? 'admin.master_already' : 'admin.master_done', { skill: ctx.t(`skill.${skill}`) }));
  }));

  // /admin_practice <навык> <n> — у выбранного слайма практика навыка ровно n: дойти до вехи и
  // проверить «Грамотность», написание и переписку книг на стенде (GDD §5.1.2).
  bot.command('admin_practice', adminOnly(async (ctx) => {
    const args = parsePracticeArgs(ctx.match);
    if (!args) {
      await ctx.reply(ctx.t('admin.practice_usage', { max: adminSkill.PRACTICE_MAX, list: adminSkill.skillKeys().join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await database.transaction((db) => adminSkill.setPractice(db, user.selected_slime_id, args.skill, args.n, new Date()));
    logAdminAction(ctx, 'practice', { slimeId: user.selected_slime_id, skill: args.skill, n: r.practice });
    await ctx.reply(ctx.t('admin.practice_done', { skill: ctx.t(`skill.${args.skill}`), n: r.practice }));
  }));

  // /admin_stump — выбранный (свободный) слайм входит в самоиграйку и бьётся с пнём, как «Задира»:
  // проверить выход из самоиграйки ходом в бою (GDD §3.5.7, баг 2026-12-12). Аргументов нет.
  bot.command('admin_stump', adminOnly(async (ctx) => {
    if (String(ctx.match || '').trim() || !combat) {
      await ctx.reply(ctx.t('admin.stump_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await adminAutoplay.startStumpFight(database, combat, user.selected_slime_id, new Date());
    logAdminAction(ctx, 'stump', { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.stump_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(r.already ? 'admin.stump_already' : 'admin.stump_done'));
  }));

  // /admin_autoplay [off] — выбранный (свободный, без АФК, с вдохновением) слайм сразу входит в
  // самоиграйку; off — выходит. Проверить отметку «🌀» в переключателе (GDD §8.6 п. 4). Повтор — «уже».
  bot.command('admin_autoplay', adminOnly(async (ctx) => {
    const mode = adminAutoplay.parseAutoplayArgs(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.autoplay_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await adminAutoplay.toggleAutoplay(database, user.selected_slime_id, mode, new Date());
    logAdminAction(ctx, `autoplay_${mode}`, { slimeId: user.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_slime' ? 'admin.no_slime' : `admin.autoplay_${r.reason}`));
      return;
    }
    await ctx.reply(ctx.t(`admin.autoplay_${mode}${r.already ? '_already' : ''}`));
  }));

  // /admin_serenade — выбранный слайм сразу поёт серенаду чужому слайму на своей клетке (например,
  // мишени /admin_pvp_target), как «Менестрель»: проверить практику «Поручений» (GDD §5.2).
  // /admin_serenade me — наоборот: чужой слайм клетки поёт выбранному, сообщение-серенада приходит админу.
  bot.command('admin_serenade', adminOnly(async (ctx) => {
    const args = adminAutoplay.parseSerenadeArgs(ctx.match);
    if (!args || !afk) {
      await ctx.reply(ctx.t('admin.serenade_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const r = await adminAutoplay.serenade(database, afk, user.selected_slime_id, new Date(), args);
    logAdminAction(ctx, 'serenade', { slimeId: user.selected_slime_id, reverse: args.reverse, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(r.reason === 'no_audience' ? 'admin.serenade_no_audience' : 'admin.no_slime'));
      return;
    }
    await ctx.reply(ctx.t(args.reverse ? 'admin.serenade_done_me' : 'admin.serenade_done', { to: escapeHtml(r.to), n: r.practice }));
  }));

  // /admin_temperament <характер> — выбранному слайму характер самоиграйки (GDD §3.5.7): проверить
  // поведение характера на стенде (баг 2026-12-12, Задира на выбитой дичи). Повтор — «уже такой».
  bot.command('admin_temperament', adminOnly(async (ctx) => {
    const temperament = adminHunt.parseTemperament(ctx.match);
    if (!temperament) {
      await ctx.reply(ctx.t('admin.temperament_usage', { list: TEMPERAMENT_KEYS.join(', ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const r = user?.selected_slime_id
      ? await database.transaction((db) => adminHunt.setTemperament(db, user.selected_slime_id, temperament))
      : { ok: false };
    if (!r.ok) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    logAdminAction(ctx, 'temperament', { slimeId: user.selected_slime_id, temperament, ...r });
    await ctx.reply(ctx.t(r.already ? 'admin.temperament_already' : 'admin.temperament_done', { t: ctx.t(`temperament.${temperament}`) }));
  }));

  // /admin_game_out [off] — на территории выбранного слайма дичь выбита и проснулся вожак стаи, как
  // при настоящем истощении (GDD §3.6.1); off — дичь полная, вожак снят. Повтор — «уже».
  bot.command('admin_game_out', adminOnly(async (ctx) => {
    const mode = adminHunt.parseGameOut(ctx.match);
    if (!mode) {
      await ctx.reply(ctx.t('admin.game_out_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const r = user?.selected_slime_id
      ? await database.transaction((db) => adminHunt.setGameOut(db, user.selected_slime_id, mode, new Date()))
      : { ok: false, reason: 'no_slime' };
    logAdminAction(ctx, `game_${mode}`, { slimeId: user?.selected_slime_id, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t(`admin.${r.reason === 'no_game' ? 'game_out_no_game' : 'no_slime'}`));
      return;
    }
    const key = mode === 'off' ? 'game_out_off' : 'game_out_done';
    await ctx.reply(ctx.t(`admin.${key}${r.already ? '_already' : ''}`, { id: r.territoryId, boss: r.boss ? ctx.t(`monster.${r.boss}`) : '' }));
  }));

  // /admin_journal_fill [знаков] — в журнал своего рода тестовые записи на сводку ≈ N знаков
  // (по умолчанию 5000): проверить длинную сводку по кнопке и плановую (GDD §8.1.1). Повтор
  // заменяет прежние тестовые записи; настоящие записи журнала не трогает.
  bot.command('admin_journal_fill', adminOnly(async (ctx) => {
    const chars = adminDigest.parseFillChars(ctx.match);
    if (chars === null) {
      await ctx.reply(ctx.t('admin.journal_fill_usage', { n: adminDigest.FILL.default, min: adminDigest.FILL.min, max: adminDigest.FILL.max }));
      return;
    }
    const r = await database.transaction((db) => adminDigest.fillJournal(db, ctx.from.id, chars, new Date()));
    logAdminAction(ctx, 'journal_fill', { chars, ...r });
    if (!r.ok) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    await ctx.reply(ctx.t(r.short ? 'admin.journal_fill_short' : 'admin.journal_fill_done', { entries: r.entries, slimes: r.slimes, length: r.length, n: chars }));
  }));

  // /admin_digest [часов] — своя сводка прямо сейчас за последние N часов (по умолчанию 24), через
  // очередь воркера, как плановая: длинная — частями, кнопки под последней (GDD §8.1.1).
  bot.command('admin_digest', adminOnly(async (ctx) => {
    const hours = adminDigest.parseDigestHours(ctx.match);
    if (hours === null || !digest) {
      await ctx.reply(ctx.t('admin.digest_usage', { n: adminDigest.DIGEST_HOURS_ARG.default, max: adminDigest.DIGEST_HOURS_ARG.max }));
      return;
    }
    const r = await database.transaction((db) => adminDigest.digestNow(db, digest, ctx.from.id, hours));
    logAdminAction(ctx, 'digest', { hours, length: r.text?.length || 0 });
    await ctx.reply(r.text
      ? ctx.t('admin.digest_done', { hours, length: r.text.length, parts: splitLongText(r.text).length })
      : ctx.t('admin.digest_empty', { hours }));
  }));

  // /admin_news [провал] — «🗞 Весточка» выбранного слайма прямо сейчас, со случайной шуткой
  // (GDD §3.5.7, пожелание игрока 2026-12-12). В базу ничего не пишет; повтор — другая шутка.
  bot.command('admin_news', adminOnly(async (ctx) => {
    const kind = adminAutoplay.parseNewsKind(ctx.match);
    if (!kind) {
      await ctx.reply(ctx.t('admin.news_usage', { kinds: adminAutoplay.NEWS_KINDS.join(' | ') }));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    const r = user?.selected_slime_id ? await adminAutoplay.previewNews(database, user.selected_slime_id, kind) : { ok: false };
    if (!r.ok) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    logAdminAction(ctx, 'news', { slimeId: user.selected_slime_id, kind, joke: r.payload.joke.i });
    await ctx.reply(renderMessage(r.payload, ctx.lang), { parse_mode: 'HTML' });
  }));

  // /admin_reroll_name [ru|en] — выбранному слайму новое случайное стартовое имя.
  bot.command('admin_reroll_name', adminOnly(async (ctx) => {
    const language = parseNameLanguage(ctx.match, ctx.from.language_code);
    if (!language) {
      await ctx.reply(ctx.t('admin.reroll_name_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const name = await rerollSlimeName(database, user.selected_slime_id, language);
    logAdminAction(ctx, 'reroll_name', { slimeId: user.selected_slime_id, language, name });
    await ctx.reply(ctx.t('admin.reroll_name_done', { name: escapeHtml(name), language }), { parse_mode: 'HTML' });
  }));
}

module.exports = { registerAdminHandlers, parseHouseNameArgs, parseNameLanguage, parseLandArgs, parseBanditTargetArgs, parseHutsResetArgs, parseItemArgs, parseStacksArgs, parseTerrainArgs, parseSkillArgs, parsePracticeArgs, parseFatigueArgs, parseHpArgs, parseStaminaArgs, parseSlimesArgs, parseShelterArgs, parseNeglectArgs, adminOnly };
