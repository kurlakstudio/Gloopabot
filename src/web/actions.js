'use strict';

// Действия игрока с сайта (GDD §13.8, docs/tech/web-client.md §3.2): POST /api/action/<name> —
// одно действие = один вызов того же сервиса, что у кнопки бота. Ошибки сервисов — кодом
// (ActivityError → { error: code }), текст подбирает клиент по локали. Путь новичка — те же
// правила sim/tutorial.js: закрытая возможность → too_early. Ручное действие (сбор, сон, ремесло,
// починка) выключает АФК и сбрасывает простой — как manual-takeover в боте.

const players = require('../repositories/players');
const { dailyActive } = require('../services/analytics');
const { PLATFORMS } = require('../constants/analytics');
const items = require('../repositories/items');
const world = require('../repositories/world');
const hex = require('../sim/hex');
const tutorialSim = require('../sim/tutorial');
const { ActivityError } = require('../services/activityService');
const { MovementError } = require('../services/movementService');
const waypoints = require('../services/waypointService');
const { starterExit } = require('../services/starterExitService');
const { AfkError } = require('../services/afkService');
const { untilText } = require('../handlers/screens');
const { BellError } = require('../services/bellService');
const sharedScenarios = require('../services/sharedScenarioService');
const { validateSteps, StepError } = require('../sim/behaviorSteps');
const { PRESETS } = require('../constants/afk');
const { ITEM_TYPES } = require('../constants/items');
const { translate } = require('../locales');
const { GEAR, SLOTS } = require('../constants/equipment');
const land = require('../repositories/land');
const landService = require('../services/landService');
const houseService = require('../services/houseService');
const jobService = require('../services/jobService');
const { InspirationError } = require('../services/inspirationService');
const { normalizeSlimeName, uniqueRandomName } = require('../services/playerService');
const { SLIME_EMOJI } = require('../constants/slimes');
const { SLIME_NAME } = require('../constants/sim');
const { LAND, TAVERN, BUILDINGS } = require('../constants/buildings');
const { FOODS } = require('../constants/items');
const marketService = require('../services/marketService');
const auctionService = require('../services/auctionService');
const questService = require('../services/questService');
const realmService = require('../services/realmService');
const warService = require('../services/warService');
const partyService = require('../services/partyService');
const realmRepo = require('../repositories/realm');
const worldFeed = require('../services/worldFeedService');
const { TradeError } = require('../services/tradeService');
const { PvpError } = require('../services/pvpService');
const { MARKET, QUESTS } = require('../constants/buildings');
const { AUCTION, TAX } = require('../constants/realm');
const PARTY_MAX = require('../constants/war').PARTY.maxSize;
const { CombatError } = require('../services/combatService');
const bookService = require('../services/bookService');
const tutorialService = require('../services/tutorialService');
const { setAccessible } = require('../middlewares/accessible');
const digestSim = require('../sim/digest');
const { MILESTONES } = require('../constants/skills');
const { INSPIRATION_ITEMS } = require('../constants/inspiration');
const { DIGEST_HOURS, ALERT_CATEGORIES } = require('../constants/digest');
const { TZ_LIMIT } = require('../views/profileView');
const demolishService = require('../services/demolishService');
const gearService = require('../services/gearService');
const husbandry = require('../services/husbandryService');
const renames = require('../services/renameService');
const seatService = require('../services/seatService');
const { peaceAt } = require('../services/realmPeace');
const { RENAME } = require('../constants/renames');
const { FIGHT_ACTIONS } = require('../views/workView');

/**
 * Ошибка действия: code — код сервиса, details — параметры текста, status — HTTP, key — ключ локали
 * текста (нет — клиент берёт activity.error_<code>, как алерт бота).
 */
class ActionError extends Error {
  constructor(code, details = {}, status = 409, key = null) {
    super(code);
    this.code = code;
    this.details = details;
    this.status = status;
    this.key = key;
  }
}

/** Действие → возможность пути новичка (sim/tutorial.js UNLOCK); нет в списке — открыто всегда. */
const FEATURE_OF = Object.freeze({
  craft: 'cook', equip: 'equip', unequip: 'equip', equip_best: 'equip', unequip_all: 'equip', repair: 'repair',
  step: 'map_move', move: 'map_move', goto: 'goto', waypoint_add: 'waypoints', waypoint_remove: 'waypoints', waypoint_rename: 'waypoints',
  afk_on: 'afk_on', scenario_add: 'scenarios', scenario_toggle: 'scenarios', scenario_up: 'scenarios', scenario_delete: 'scenarios',
  scenario_rename: 'scenarios', scenario_repeat: 'scenarios', step_add: 'scenarios', step_delete: 'scenarios',
  scenario_share: 'slimes', shared_apply: 'slimes', shared_delete: 'slimes', bell_ring: 'slimes',
  scenario_stop_hp: 'scenario_extras', scenario_seasons: 'scenario_extras', scenario_stock: 'scenario_extras', reaction: 'reactions', hold: 'hold',
  house_rename: 'slimes', slime_emoji: 'slimes', slime_new: 'slimes',
  road: 'land', site_new: 'land', site_deliver: 'land', site_cancel: 'land', build: 'land', land_access: 'land', land_pk: 'land',
  storage_take: 'storage', storage_put: 'storage', storage_put_all: 'storage', storage_discard: 'storage', storage_accept: 'storage',
  job_open: 'shift', job_terms: 'shift', job_order: 'shift', job_close: 'shift', job_apply: 'shift', job_decide: 'shift', job_hire_own: 'shift', job_fire: 'shift', job_quit: 'shift', shift: 'shift',
  market_buy: 'market', market_collect: 'market', market_take: 'market', market_list: 'market', market_commission: 'market',
  auction_bid: 'auction', auction_cancel: 'auction', auction_list: 'auction',
  trade_open: 'trade', trade_open_remote: 'trade', trade_put: 'trade', trade_put_inspiration: 'trade', trade_put_coins: 'trade', trade_take_back: 'trade', trade_confirm: 'trade', trade_cancel: 'trade',
  quest_take: 'quest_board', quest_hand_in: 'quests', quest_cancel: 'quest_board', quest_pickup: 'quest_board', quest_post: 'quest_board', quest_fee: 'quest_board',
  realm_propose: 'realm', realm_respond: 'realm', realm_leave: 'realm', realm_break: 'realm', realm_release: 'realm', realm_tax: 'realm', realm_name: 'realm', land_rename: 'realm', land_buy: 'realm', seat_upgrade: 'land',
  war_declare: 'siege', war_call: 'siege', war_peace: 'siege', siege: 'siege',
  party_invite: 'party', party_respond: 'party', party_guard: 'party', party_leave: 'party', party_attack: 'party',
  pvp_attack: 'pvp', pvp_turn: 'pvp', banditry: 'pvp',
  hunt: 'hunt', raid: 'bosses', demolish: 'land', evict: 'holdings', building_product: 'land', yard_op: 'land', yard_animal: 'land', yard_keep: 'land', building_name: 'holdings',
  book_literacy: 'books', book_read: 'books', book_copy: 'books', book_write: 'books',
  inspiration_activate: 'inspiration', inspiration_auto: 'inspiration', inspiration_seen: 'inspiration',
  digest_now: 'digest', notify_freq: 'notify', notify_category: 'notify', notify_dnd: 'notify', notify_dnd_hours: 'notify', notify_tz: 'notify'
});

/** Ручные действия: выключают АФК и самоиграйку (те же, что MANUAL_ACTIONS бота: s:mv, s:goto, a:g, a:sleep, a:c, a:rp). */
const MANUAL = new Set(['gather', 'sleep', 'bed', 'craft', 'repair', 'step', 'move', 'goto', 'build', 'yard_op', 'road', 'siege', 'pvp_attack', 'pvp_turn', 'banditry', 'party_attack', 'hunt', 'raid']);

const ALL_SLOTS = new Set([...SLOTS.combat, ...SLOTS.civil]);

function str(v, name) {
  if (typeof v !== 'string' || !/^[a-z0-9_]{1,40}$/.test(v)) throw new ActionError('bad_request', { param: name }, 400);
  return v;
}

function id(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ActionError('bad_request', { param: name }, 400);
  return n;
}

/** Список id (слаймы рода): до 100. */
function idList(v, name) {
  if (!Array.isArray(v) || !v.length || v.length > 100) throw new ActionError('bad_request', { param: name }, 400);
  return v.map((x) => id(x, name));
}

function int(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || Math.abs(n) > 100000) throw new ActionError('bad_request', { param: name }, 400);
  return n;
}

const DIRS = new Set(['nw', 'ne', 'w', 'e', 'sw', 'se']);

function createActions({ database, activity, movement, afk, inspiration = null, trade = null, pvp = null, combat = null, digest = null }) {
  /** «Надеть лучшее» / «Снять всё» (GDD §3.13.1). */
  async function gearAll(fn, slime) {
    try {
      return await fn(database, slime.id);
    } catch (err) {
      if (err instanceof gearService.GearError) throw new ActionError('gear_cannot');
      throw err;
    }
  }

  const handlers = {
    sleep: (slime) => activity.startSleep(slime.id),
    // «Идти и спать» (GDD §3.5.8): home — своё убежище, near — ближайшее место у рода, work — рабочее место.
    bed: (slime, body) => {
      if (!['home', 'near', 'work'].includes(body.where)) throw new ActionError('bad_request', { param: 'where' }, 400);
      return movement.goToBed(slime.id, body.where);
    },
    // «Стоп» из любого раздела: путь останавливает movementService, занятие — activityService.
    stop: async (slime) => {
      if (slime.activity?.type === 'move') { await movement.stop(slime.id); return { stopped: true }; }
      return { stopped: Boolean(await activity.stop(slime.id)) };
    },
    gather: (slime, body) => activity.startGather(slime.id, str(body.resource, 'resource')),
    eat: (slime, body) => activity.eat(slime.id, id(body.itemId, 'itemId')),
    craft: (slime, body) => activity.startCraft(slime.id, str(body.recipe, 'recipe')),
    repair: (slime, body) => activity.startRepair(slime.id, id(body.itemId, 'itemId')),
    // Надеть/снять — мгновенно, как a:eq / a:uq у бота: не в бою и не погибшему.
    equip: async (slime, body) => {
      const itemId = id(body.itemId, 'itemId');
      const it = (await items.listInventory(database, slime.id)).find((i) => Number(i.id) === itemId);
      if (!it || !GEAR[it.type_key] || ['fight', 'dead'].includes(slime.activity?.type) || slime.state === 'dead') throw new ActionError('gear_cannot');
      const slot = GEAR[it.type_key].slot;
      await database.transaction((db) => items.equip(db, slime.id, it.id, slot));
      return { slot };
    },
    equip_best: (slime) => gearAll(gearService.wearBest, slime),
    unequip_all: (slime) => gearAll(gearService.takeOffAll, slime),
    unequip: async (slime, body) => {
      const slot = str(body.slot, 'slot');
      if (!ALL_SLOTS.has(slot) || ['fight', 'dead'].includes(slime.activity?.type) || slime.state === 'dead') throw new ActionError('gear_cannot');
      await items.unequip(database, slime.id, slot);
      return { slot };
    }
  };

  /** Пойти к клетке: «уже здесь» — не ошибка сервиса, а ответ (как в боте), ошибки пути — ключами move.error_*. */
  async function moveTo(slime, target) {
    if (hex.distance(target, slime) === 0) throw new ActionError('already_here', {}, 409, 'move.already_here');
    return movement.startMove(slime.id, { q: target.q, r: target.r });
  }

  // Карта (GDD §15.5): шаг стрелкой, идти в клетку (клик по карте), «Идти к…» — как s:mv / s:goto у бота.
  Object.assign(handlers, {
    step: (slime, body) => {
      const dir = str(body.dir, 'dir');
      if (!DIRS.has(dir)) throw new ActionError('bad_request', { param: 'dir' }, 400);
      return movement.startStep(slime.id, dir, { q: slime.q, r: slime.r });
    },
    move: (slime, body) => moveTo(slime, { q: int(body.q, 'q'), r: int(body.r, 'r') }),
    goto: async (slime, body) => {
      const key = String(body.target || '');
      const m = /^(start|exit|[bmt])(\d+)?$/.exec(key);
      if (!m) throw new ActionError('bad_request', { param: 'target' }, 400);
      let target = null;
      if (m[1] === 'start') target = await world.getSpawnCell(database);
      else if (m[1] === 'exit') {
        target = await starterExit(database, slime);
        if (!target) throw new ActionError('goto_exit_outside', {}, 409, 'slime.goto_exit_outside');
      } else if (m[1] === 't') target = await world.getTerritoryCenterCell(database, Number(m[2]));
      else if (m[1] === 'b') {
        const b = (await waypoints.houseBuildings(database, slime.house_id)).find((x) => Number(x.id) === Number(m[2]));
        target = b ? { q: b.q, r: b.r } : null;
      } else target = await waypoints.get(database, slime.house_id, Number(m[2]));
      if (!target) throw new ActionError('no_path', {}, 409, 'move.error_no_path');
      return moveTo(slime, target);
    },
    waypoint_add: (slime, body) => database.transaction((db) => waypoints.add(db, slime, { q: int(body.q, 'q'), r: int(body.r, 'r') })),
    waypoint_remove: (slime, body) => database.transaction(async (db) => { await waypoints.remove(db, slime, id(body.id, 'id')); return { removed: true }; }),
    waypoint_rename: (slime, body) => database.transaction(async (db) => ({ name: await waypoints.rename(db, slime, id(body.id, 'id'), String(body.name ?? '')) }))
  });

  // 🧠 АФК (GDD §3.5): включение, сценарии, шаги, уточнения, реакции — afkService, как кнопки k:* бота.
  // Ошибки AfkError — ключом afk.error_<код>; шаг не из списков мастера — bad_step (400).
  const scenarioId = (body) => str(body.id, 'id');
  Object.assign(handlers, {
    afk_on: (slime) => afk.setAfk(slime.id, true),
    afk_off: (slime) => afk.setAfk(slime.id, false),
    hold: (slime, body) => afk.setHold(slime.id, bool(body.on, 'on')), // «⚓ Стоять здесь» (GDD §3.5.9)
    scenario_add: async (slime, body) => {
      const preset = body.preset == null ? null : str(body.preset, 'preset');
      if (preset !== null && !PRESETS[preset]) throw new ActionError('bad_request', { param: 'preset' }, 400);
      const resource = body.resource == null ? null : str(body.resource, 'resource');
      const lang = ['ru', 'en'].includes(body.lang) ? body.lang : 'ru';
      // Имя — как у бота: заготовка по ключу (с ресурсом) или «Мой сценарий N»; своё имя — scenario_rename.
      const n = (slime.behavior?.scenarios || []).length + 1;
      const name = preset === null ? translate(lang, 'afk.own_name', { n })
        : resource ? translate(lang, 'afk.preset_forage_res', { resource: translate(lang, `item.${resource}`) }) : translate(lang, `afk.preset_${preset}`);
      return { id: await afk.addPreset(slime.id, preset, name, { resource }) };
    },
    scenario_toggle: async (slime, body) => ({ enabled: await afk.toggleScenario(slime.id, scenarioId(body)) }),
    scenario_up: (slime, body) => afk.moveScenarioUp(slime.id, scenarioId(body)),
    scenario_delete: (slime, body) => afk.deleteScenario(slime.id, scenarioId(body)),
    scenario_rename: async (slime, body) => ({ name: await afk.renameScenario(slime.id, scenarioId(body), String(body.name ?? '')) }),
    scenario_repeat: (slime, body) => afk.toggleRepeat(slime.id, scenarioId(body)),
    scenario_stop_hp: (slime, body) => afk.setStopHp(slime.id, scenarioId(body), int(body.n, 'n')),
    scenario_seasons: (slime, body) => {
      if (!Array.isArray(body.seasons) || !body.seasons.every((s) => typeof s === 'string')) throw new ActionError('bad_request', { param: 'seasons' }, 400);
      return afk.setSeasons(slime.id, scenarioId(body), body.seasons);
    },
    scenario_stock: (slime, body) => {
      if (body.item == null) return afk.setStockCondition(slime.id, scenarioId(body), null);
      const item = str(body.item, 'item');
      if (!ITEM_TYPES[item] || !['>=', '<'].includes(body.op)) throw new ActionError('bad_request', { param: 'stock' }, 400);
      return afk.setStockCondition(slime.id, scenarioId(body), { item, op: body.op, n: id(body.n, 'n') });
    },
    step_add: (slime, body) => {
      let steps;
      try { steps = validateSteps(body.steps ?? body.step); } catch (err) {
        if (err instanceof StepError) throw new ActionError('bad_step', err.details, 400);
        throw err;
      }
      return afk.addStep(slime.id, scenarioId(body), steps).then(() => ({ added: steps.length }));
    },
    // Общие сценарии рода (GDD §3.5.10).
    scenario_share: (slime, body) => database.transaction((db) => sharedScenarios.save(db, slime, scenarioId(body), { replace: body.replace === true })),
    shared_apply: (slime, body) => database.transaction((db) => sharedScenarios.apply(db, slime.house_id, id(body.id, 'id'), idList(body.slimeIds, 'slimeIds'))),
    shared_delete: async (slime, body) => { await sharedScenarios.remove(database, slime.house_id, id(body.id, 'id')); return { removed: true }; },
    // Колокол (GDD §3.5.11).
    bell_ring: async (slime, body) => {
      const { called, failed } = await afk.ringBell(slime.house_id, str(body.point, 'point'), idList(body.slimeIds, 'slimeIds'));
      return { called, failed };
    },
    step_delete: (slime, body) => afk.deleteStep(slime.id, scenarioId(body), int(body.index, 'index')),
    reaction: (slime, body) => {
      if (!['hpLow', 'toolBroken', 'attacked', 'badFood', 'sleepPlace'].includes(body.key)) throw new ActionError('bad_request', { param: 'key' }, 400);
      return afk.setReaction(slime.id, body.key, typeof body.value === 'number' ? body.value : str(body.value, 'value'));
    }
  });

  // 👪 Род (GDD §3.7, §8.3, §8.7): имя рода, значки, новый слайм — как s:hn / s:es / s:new у бота.
  // Ошибки имени — ключами slimes.house_name_*; нового слайма — inspiration.error_<код>.
  Object.assign(handlers, {
    house_rename: async (slime, body) => {
      const { name, price } = await renaming((db) => renames.renameHouse(db, slime.house_id, body.name), {
        invalid: ['house_name_invalid', 409, 'slimes.house_name_invalid'], taken: ['house_name_taken', 409, 'slimes.house_name_taken']
      });
      return { name, price };
    },
    // Значок — слайму из body.slimeId (он же выбранный для действия): из набора или null — убрать.
    slime_emoji: async (slime, body) => {
      const emoji = body.emoji == null ? null : String(body.emoji);
      if (emoji !== null && !SLIME_EMOJI.includes(emoji)) throw new ActionError('bad_request', { param: 'emoji' }, 400);
      await players.setSlimeEmoji(database, slime.id, emoji);
      return { emoji };
    },
    slime_new: async (slime, body, me) => {
      if (!inspiration) throw new ActionError('no_service', {}, 503);
      const lang = ['ru', 'en'].includes(body.lang) ? body.lang : 'ru';
      const born = await inspiration.createNextSlime(me.user.user_id, (db) => uniqueRandomName(db, lang, Math.random));
      return { id: Number(born.id), name: born.name };
    }
  });

  // 🏰 Земля и стройка (GDD §3.8.1, §3.9): заложить, сдать, строить, отменить, доступ — как l:* у бота.
  // Ошибки LandError — ключом land.error_<код>; чужая стройка — помощь (GDD §3.9.2), подтверждает клиент.
  async function ownTerritory(slime) {
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const t = cell?.territory_id ? await land.getTerritory(database, cell.territory_id) : null;
    if (!t || Number(t.owner_house_id) !== Number(slime.house_id)) throw new ActionError('not_owner', {}, 409, 'land.error_not_owner');
    return t;
  }
  Object.assign(handlers, {
    site_new: (slime, body) => {
      const kind = str(body.kind, 'kind');
      if (!BUILDINGS[kind]) throw new ActionError('unknown', {}, 409, 'land.error_unknown');
      return database.transaction(async (db) => ({ id: Number((await landService.startSite(db, slime, kind)).id) }));
    },
    site_deliver: (slime, body) => {
      const only = body.type == null ? null : { type: str(body.type, 'type'), quantity: body.quantity == null ? null : id(body.quantity, 'quantity') };
      return database.transaction((db) => landService.deliver(db, slime, id(body.id, 'id'), only)).then((moved) => ({ moved }));
    },
    site_cancel: (slime, body) => database.transaction(async (db) => {
      const b = await land.getBuilding(db, id(body.id, 'id'), { forUpdate: true });
      if (!b || b.status !== 'site' || Number(b.house_id) !== Number(slime.house_id)) throw new ActionError('not_site', {}, 409, 'land.error_not_site');
      await landService.cancelSite(db, b, new Date());
      return { cancelled: true };
    }),
    build: (slime, body) => activity.startBuild(slime.id, id(body.id, 'id')),
    land_access: async (slime, body) => {
      const t = await ownTerritory(slime);
      const access = str(body.access, 'access');
      if (!LAND.accessModes.includes(access)) throw new ActionError('bad_request', { param: 'access' }, 400);
      const tollCoin = body.tollCoin == null ? (t.toll_coin || LAND.tollCoins[0]) : str(body.tollCoin, 'tollCoin');
      const tollAmount = body.tollAmount == null ? (t.toll_amount || LAND.tollAmounts[0]) : int(body.tollAmount, 'tollAmount');
      if (!LAND.tollCoins.includes(tollCoin) || !LAND.tollAmounts.includes(tollAmount)) throw new ActionError('bad_request', { param: 'toll' }, 400);
      await land.setAccess(database, t.id, { access, tollCoin, tollAmount });
      return { access, tollCoin, tollAmount };
    },
    land_pk: async (slime, body) => {
      const t = await ownTerritory(slime);
      const forbidden = Boolean(body.forbidden);
      await database.transaction((db) => landService.setPkForbidden(db, slime, t.id, forbidden));
      return { forbidden };
    }
  });

  // 🏠 Постройка: склад (взять, положить, всё), ночлег (заселиться, снять, цена) — как h:* у бота.
  // Ошибки HouseError — ключом house.error_<код>.
  const qty = (body) => (body.quantity == null ? Infinity : id(body.quantity, 'quantity'));
  Object.assign(handlers, {
    storage_take: (slime, body) => database.transaction((db) => houseService.takeFromStorage(db, slime, id(body.itemId, 'itemId'), qty(body), id(body.storageId, 'storageId'))),
    storage_put: (slime, body) => database.transaction((db) => houseService.putToStorage(db, slime, id(body.itemId, 'itemId'), qty(body), id(body.storageId, 'storageId'))),
    // Издалека (GDD §4.4.2): выбросить и что склад принимает — как ho:dx / ho:at у бота.
    storage_discard: (slime, body) => database.transaction((db) => houseService.discardFromStorage(db, slime, id(body.storageId, 'storageId'), id(body.itemId, 'itemId'), qty(body))),
    storage_accept: (slime, body) => database.transaction(async (db) => ({
      refused: await houseService.setStorageAccept(db, slime.house_id, id(body.storageId, 'storageId'), str(body.typeKey, 'typeKey'), Boolean(body.accept))
    })),
    storage_put_all: (slime, body) => {
      const storageId = id(body.storageId, 'storageId');
      const nofood = body.mode === 'nofood';
      return database.transaction(async (db) => {
        let moved = 0;
        let full = false;
        for (const it of await items.listInventory(db, slime.id)) {
          if (nofood && FOODS[it.type_key]) continue;
          try {
            await houseService.putToStorage(db, slime, it.id, it.quantity, storageId);
            moved++;
          } catch (err) {
            if (err instanceof houseService.HouseError && ['full', 'only_kind', 'refused'].includes(err.code)) { full = true; continue; } // места нет / не свой ресурс — остальное кладём
            throw err;
          }
        }
        return { moved, full };
      });
    },
    settle: (slime, body) => database.transaction(async (db) => { await houseService.settleHome(db, slime, id(body.id, 'id'), new Date()); return { settled: true }; }),
    // Выселить своего и назвать постройку — издалека (GDD §3.5.1, §3.9.8).
    evict: (slime, body) => database.transaction(async (db) => { await houseService.evict(db, slime, id(body.id, 'id'), id(body.residentId, 'residentId'), new Date()); return { evicted: true }; }),
    building_product: (slime, body) => database.transaction(async (db) => ({ product: await houseService.setProduct(db, slime, id(body.id, 'id'), str(body.product, 'product')) })),
    yard_op: (slime, body) => activity.startFarm(slime.id, id(body.id, 'id'), str(body.op, 'op')),
    yard_animal: (slime, body) => database.transaction(async (db) => ({ animal: await husbandry.setAnimal(db, slime, id(body.id, 'id'), str(body.animal, 'animal'), new Date()) })),
    yard_keep: (slime, body) => database.transaction(async (db) => ({ keep: await husbandry.setKeep(db, slime, id(body.id, 'id'), int(body.keep, 'keep')) })),
    building_name: (slime, body) => database.transaction((db) => houseService.renameBuilding(db, slime, id(body.id, 'id'), typeof body.name === 'string' ? body.name : null)),
    rent: (slime, body) => database.transaction(async (db) => ({ until: (await houseService.rentRoom(db, slime, id(body.id, 'id'), new Date())).toISOString() })),
    room_price: (slime, body) => {
      const coin = str(body.coin, 'coin');
      const price = int(body.price, 'price');
      if (!LAND.tollCoins.includes(coin) || !TAVERN.prices.includes(price)) throw new ActionError('bad_request', { param: 'price' }, 400);
      return database.transaction(async (db) => { await houseService.setTavernPrice(db, slime, id(body.id, 'id'), { coin, price }); return { coin, price }; });
    }
  });

  // 💼 Работа и наём (GDD §3.14): как j:* у бота; условия и заказ — явными значениями из списков.
  // Ошибки JobError — ключом job.error_<код>.
  const jobId = (body) => id(body.jobId, 'jobId');
  Object.assign(handlers, {
    job_open: (slime, body) => database.transaction(async (db) => ({ id: Number((await jobService.openVacancy(db, slime, id(body.buildingId, 'buildingId'))).id) })),
    job_terms: (slime, body) => database.transaction(async (db) => {
      const j = await jobService.setTerms(db, slime, jobId(body), { minPractice: body.minPractice == null ? null : int(body.minPractice, 'minPractice'), salaryAmount: body.salaryAmount == null ? null : int(body.salaryAmount, 'salaryAmount') });
      return { minPractice: j.min_practice, salaryAmount: j.salary_amount };
    }),
    job_order: (slime, body) => database.transaction(async (db) => {
      const j = await jobService.setOrder(db, slime, jobId(body), { recipe: body.recipe == null ? null : str(body.recipe, 'recipe'), count: body.count == null ? null : int(body.count, 'count') });
      return { recipe: j.order_recipe, left: j.order_left };
    }),
    job_close: (slime, body) => database.transaction(async (db) => { await jobService.closeVacancy(db, slime, jobId(body)); return { closed: true }; }),
    job_apply: (slime, body) => database.transaction(async (db) => ({ id: Number((await jobService.apply(db, slime, jobId(body))).id) })),
    job_decide: (slime, body) => database.transaction(async (db) => {
      const r = await jobService.decide(db, slime, id(body.applicationId, 'applicationId'), Boolean(body.accept));
      return { accepted: r.accepted, name: r.slime.name };
    }),
    job_hire_own: (slime, body) => database.transaction(async (db) => ({ name: (await jobService.hireOwn(db, slime, jobId(body), id(body.workerId, 'workerId'))).name })),
    job_fire: (slime, body) => database.transaction(async (db) => ({ name: (await jobService.fire(db, slime, jobId(body))).name })),
    job_quit: (slime) => database.transaction(async (db) => { await jobService.quit(db, slime); return { quit: true }; }),
    shift: (slime) => activity.startShift(slime.id)
  });

  // 💰 Торг (GDD §6.1, §6.5, §7.1.1): рынок, аукцион, обмен, квесты — как mk:* / au:* / t:* / qb:* у бота.
  const lotId = (body) => id(body.lotId, 'lotId');
  const tradeId = (body) => id(body.tradeId, 'tradeId');
  const need = (svc, code) => { if (!svc) throw new ActionError(code, {}, 503); return svc; };
  Object.assign(handlers, {
    market_buy: (slime, body) => database.transaction((db) => marketService.buy(db, slime, lotId(body), body.quantity == null ? Infinity : id(body.quantity, 'quantity'), new Date())),
    market_collect: (slime) => database.transaction(async (db) => { await marketService.collect(db, slime); return { collected: true }; }),
    market_take: (slime, body) => database.transaction(async (db) => { await marketService.takeBack(db, slime, lotId(body), new Date()); return { taken: true }; }),
    market_list: (slime, body) => {
      const coin = str(body.coin, 'coin');
      const price = int(body.price, 'price');
      if (!MARKET.coins.includes(coin) || !MARKET.prices.includes(price)) throw new ActionError('bad_request', { param: 'price' }, 400);
      return database.transaction((db) => marketService.listLot(db, slime, { itemId: id(body.itemId, 'itemId'), quantity: id(body.quantity, 'quantity'), coin, price, now: new Date() }))
        .then((r) => ({ fee: r.fee, coin }));
    },
    market_commission: async (slime, body) => {
      const pct = int(body.pct, 'pct');
      if (!MARKET.commissions.includes(pct)) throw new ActionError('bad_request', { param: 'pct' }, 400);
      const here = await marketService.marketHere(database, slime);
      await database.transaction((db) => marketService.setCommission(db, slime, here.building.id, pct));
      return { pct };
    },
    auction_bid: (slime, body) => database.transaction((db) => auctionService.bid(db, slime.house_id, lotId(body), id(body.days, 'days'), new Date())),
    auction_cancel: (slime, body) => database.transaction(async (db) => { await auctionService.cancel(db, slime.house_id, lotId(body), new Date()); return { cancelled: true }; }),
    auction_list: (slime, body) => {
      const kind = str(body.kind, 'kind');
      const startDays = int(body.startDays, 'startDays');
      const mul = int(body.buyoutMul ?? 0, 'buyoutMul');
      const days = int(body.days, 'days');
      if (!['territory', 'slime'].includes(kind) || !AUCTION.starts.includes(startDays) || !AUCTION.buyouts.includes(mul) || !AUCTION.days.includes(days)) throw new ActionError('bad_request', { param: 'auction' }, 400);
      return database.transaction(async (db) => ({ id: Number((await auctionService.list(db, slime.house_id, {
        kind, territoryId: kind === 'territory' ? id(body.id, 'id') : null, slimeId: kind === 'slime' ? id(body.id, 'id') : null,
        startDays, buyoutDays: mul ? startDays * mul : null, days, now: new Date()
      })).id) }));
    },
    trade_open: async (slime, body) => ({ id: Number((await need(trade, 'no_trade').open(slime.id, id(body.targetId, 'targetId'))).id) }),
    trade_open_remote: async (slime, body) => {
      const target = await need(trade, 'no_trade').findSlimeByName(String(body.name ?? ''));
      if (!target) throw new ActionError('not_found', { name: String(body.name ?? '').slice(0, 40) }, 409, 'trade.remote_not_found');
      return { id: Number((await trade.open(slime.id, Number(target.id), { remote: true })).id) };
    },
    trade_put: async (slime, body, me) => { await need(trade, 'no_trade').put(me.user.user_id, tradeId(body), id(body.itemId, 'itemId'), body.quantity == null ? Infinity : id(body.quantity, 'quantity')); return { put: true }; },
    trade_put_coins: async (slime, body, me) => { await need(trade, 'no_trade').putCoins(me.user.user_id, tradeId(body), str(body.typeKey, 'typeKey'), id(body.quantity, 'quantity')); return { put: true }; },
    trade_put_inspiration: async (slime, body, me) => { await need(trade, 'no_trade').putInspiration(me.user.user_id, tradeId(body), str(body.typeKey, 'typeKey')); return { put: true }; },
    trade_take_back: async (slime, body, me) => { await need(trade, 'no_trade').takeBack(me.user.user_id, tradeId(body), id(body.itemId, 'itemId')); return { taken: true }; },
    trade_confirm: async (slime, body, me) => ({ done: (await need(trade, 'no_trade').confirm(me.user.user_id, tradeId(body))).done }),
    trade_cancel: async (slime, body, me) => { await need(trade, 'no_trade').cancel(me.user.user_id, tradeId(body)); return { cancelled: true }; },
    quest_take: (slime, body) => database.transaction(async (db) => ({ id: Number((await questService.take(db, slime, id(body.id, 'id'), new Date())).id) })),
    quest_hand_in: (slime, body) => database.transaction((db) => questService.handIn(db, slime, id(body.id, 'id'), new Date())),
    quest_cancel: (slime, body) => database.transaction(async (db) => { await questService.cancel(db, slime, id(body.id, 'id')); return { cancelled: true }; }),
    quest_pickup: (slime) => database.transaction(async (db) => { await questService.pickup(db, slime); return { picked: true }; }),
    quest_fee: async (slime, body) => {
      const coin = str(body.coin, 'coin');
      const amount = int(body.amount, 'amount');
      if (!MARKET.coins.includes(coin) || !QUESTS.fees.includes(amount)) throw new ActionError('bad_request', { param: 'fee' }, 400);
      const here = await questService.boardHere(database, slime);
      await database.transaction((db) => questService.setFee(db, slime, here.building.id, { coin, amount }));
      return { coin, amount };
    },
    quest_post: (slime, body) => {
      const template = str(body.template, 'template');
      if (!QUESTS.templates.includes(template)) throw new ActionError('bad_request', { param: 'template' }, 400);
      const params = template === 'bounty' ? { target: id(body.target, 'target'), n: 1 }
        : template === 'escort' ? { territory: id(body.target, 'target'), n: 1 }
          : template === 'hunt' ? { monster: str(body.target, 'target'), n: id(body.n, 'n') }
            : { item: str(body.target, 'target'), n: id(body.n, 'n'), ...(template === 'craft' ? { quality: id(body.quality, 'quality') } : {}) };
      return database.transaction(async (db) => {
        const r = await questService.post(db, slime, {
          template, params, rewardCoin: str(body.coin, 'coin'), rewardAmount: id(body.amount, 'amount'),
          days: id(body.days, 'days'), repeats: body.repeats == null ? 1 : id(body.repeats, 'repeats'), now: new Date()
        });
        return { id: Number(r.quest.id), fee: r.fee };
      });
    }
  });

  // 🏳 Страна (GDD §3.8.3–3.8.5, §3.12.4, §6.3): вассалитет, союз, название, налог; война; отряд; ПК.
  Object.assign(handlers, {
    realm_propose: (slime, body) => {
      const kind = str(body.kind, 'kind');
      if (!['oath', 'invite', 'alliance'].includes(kind)) throw new ActionError('bad_request', { param: 'kind' }, 400);
      return database.transaction(async (db) => {
        // Из карточки — по id рода, из формы — по имени.
        const target = body.houseId != null ? id(body.houseId, 'houseId') : await realmRepo.houseByLabel(db, String(body.house ?? ''));
        return { id: Number((await realmService.propose(db, slime.house_id, target, kind)).id) };
      });
    },
    realm_respond: (slime, body) => database.transaction(async (db) => { await realmService.respond(db, slime.house_id, id(body.id, 'id'), Boolean(body.accept)); return { accepted: Boolean(body.accept) }; }),
    realm_break: (slime, body) => database.transaction(async (db) => ({ endingAt: (await realmService.breakAlliance(db, slime.house_id, id(body.houseId, 'houseId'), new Date())).toISOString() })),
    realm_leave: (slime) => database.transaction(async (db) => { await realmService.leave(db, slime.house_id); return { left: true }; }),
    realm_release: (slime, body) => database.transaction(async (db) => { await realmService.release(db, slime.house_id, id(body.houseId, 'houseId')); return { released: true }; }),
    realm_tax: (slime, body) => {
      const rate = int(body.rate, 'rate');
      if (!TAX.rates.includes(rate)) throw new ActionError('bad_request', { param: 'rate' }, 400);
      return database.transaction(async (db) => { await realmService.setTax(db, slime.house_id, id(body.houseId, 'houseId'), rate); return { rate }; });
    },
    realm_name: async (slime, body) => {
      const name = normalizeSlimeName(body.name);
      const rules = { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength };
      if (!name) throw new ActionError('country_invalid', rules, 409, 'realm.country_invalid');
      const h = await realmRepo.getHouse(database, slime.house_id);
      if (h.liege_house_id) throw new ActionError('country_only_ruler', {}, 409, 'realm.country_only_ruler');
      if (!(await realmRepo.hasRealm(database, slime.house_id))) throw new ActionError('no_realm', {}, 409, 'realm.error_no_realm');
      if (!(await realmRepo.setRealmName(database, slime.house_id, name))) throw new ActionError('country_taken', { name }, 409, 'realm.country_taken');
      await worldFeed.onRealmNamed(database, slime.house_id, name);
      return { name };
    },
    // Владение по титулу (GDD §3.8.3, §4.2): kind — титул, id — единица карты.
    land_rename: (slime, body) => {
      const kind = str(body.kind, 'kind');
      if (!RENAME.land[kind]) throw new ActionError('bad_request', { param: 'kind' }, 400);
      return renaming((db) => renames.renameLand(db, slime.house_id, kind, id(body.id, 'id'), body.newName));
    },
    // Замок, цитадель, дворец и выкуп ничьей земли (GDD §3.9.3a).
    seat_upgrade: (slime, body) => database.transaction(async (db) => ({ id: Number((await seatService.startUpgrade(db, slime, id(body.id, 'id'))).id) })),
    land_buy: (slime, body) => database.transaction((db) => seatService.buyLand(db, slime.house_id, id(body.id, 'id'), new Date())),
    war_declare: async (slime, body) => {
      if (!(await realmRepo.hasRealm(database, slime.house_id))) throw new ActionError('no_realm', {}, 409, 'realm.error_no_realm');
      return database.transaction(async (db) => ({ id: Number((await warService.declare(db, slime.house_id, { casus: str(body.casus, 'casus'), defenderId: id(body.defenderId, 'defenderId'), territoryId: id(body.territoryId, 'territoryId') }, new Date())).id) }));
    },
    war_call: (slime, body) => database.transaction(async (db) => { await warService.respondCall(db, slime.house_id, id(body.id, 'id'), Boolean(body.join)); return { joined: Boolean(body.join) }; }),
    war_peace: (slime, body) => database.transaction(async (db) => ({ made: Boolean(await warService.proposePeace(db, slime.house_id, id(body.warId, 'warId'), new Date())) })),
    siege: (slime) => activity.startSiege(slime.id),
    road: (slime, body) => activity.startRoad(slime.id, str(body.op, 'op'), str(body.dir, 'dir')),
    party_invite: (slime, body) => database.transaction(async (db) => {
      const { rows: [target] } = await db.query('SELECT id FROM slimes WHERE lower(name) = lower($1)', [String(body.name ?? '').trim()]);
      if (!target) throw new partyService.PartyError('not_found');
      await partyService.invite(db, slime, Number(target.id));
      return { invited: true };
    }),
    party_respond: (slime, body) => database.transaction(async (db) => { await partyService.respond(db, slime.house_id, id(body.id, 'id'), Boolean(body.accept)); return { accepted: Boolean(body.accept) }; }),
    party_guard: (slime) => database.transaction(async (db) => ({ guard: await partyService.toggleGuard(db, slime) })),
    party_leave: (slime) => database.transaction(async (db) => { await partyService.leave(db, slime); return { left: true }; }),
    // Напасть отрядом: каждый свободный участник на клетке — на своего противника (как p:pa у бота).
    party_attack: async (slime) => {
      const m = await partyService.membershipOf(database, slime.id);
      if (!m) throw new partyService.PartyError('no_party');
      const members = (await partyService.membersOf(database, m.party_id)).filter((x) => x.q === slime.q && x.r === slime.r && x.state !== 'dead' && (!x.activity || x.activity.type === 'move'));
      const houses = new Set(members.map((x) => Number(x.house_id)));
      const enemies = (await players.listSlimesAtCell(database, slime.q, slime.r, slime.id)).filter((s) => !houses.has(Number(s.house_id)) && !['fight', 'pvp'].includes(s.activity?.type));
      const peace = await peaceAt(database, slime);
      const targets = [];
      for (const e of enemies) if (!(await peace(e.house_id))) targets.push(e);
      let started = 0;
      for (let i = 0; i < Math.min(members.length, targets.length); i++) {
        try { await need(pvp, 'no_pvp').attack(members[i].slime_id, targets[i].id); started++; } catch (err) { if (!err.code) throw err; }
      }
      return { started };
    },
    pvp_attack: async (slime, body) => ({ fight: (await need(pvp, 'no_pvp').attack(slime.id, id(body.targetId, 'targetId'))).view }),
    pvp_turn: async (slime, body) => {
      const action = str(body.action, 'action');
      if (!['melee', 'ranged', 'block', 'flee'].includes(action)) throw new ActionError('bad_request', { param: 'action' }, 400);
      const r = await need(pvp, 'no_pvp').choose(slime.id, action);
      return { waiting: r.waiting, fight: r.view };
    },
    banditry: (slime, body) => activity.startBanditry(slime.id, id(body.buildingId, 'buildingId'))
  });

  // ── Этап 7: охота и бой, книги, вдохновение, путь новичка, уведомления, режим для незрячих ──
  /** Бой для клиента: занятие, здоровье и исход — как сообщение боя у бота (fight-view). */
  const fightResult = (r) => ({
    found: r.found ?? true, outcome: r.outcome || 'start', monster: r.monster || r.activity?.monster || null, round: r.round || null,
    activity: r.activity ? { round: r.activity.round, monsterHp: Math.max(0, r.activity.monster_hp), monsterMax: r.activity.monster_max || null, turnUntil: r.activity.turn_until || null } : null,
    hp: r.hp == null ? null : Math.round(r.hp), hpMax: r.hpMax == null ? null : Math.round(r.hpMax),
    loot: r.loot || [], lost: r.lost || [], worn: r.worn || [], mastered: r.mastered || [], bossMet: Boolean(r.bossMet), sneaked: r.sneaked || null, minutes: r.minutes ?? null
  });
  /** Настройки уведомлений: изменить и переставить сводки — как change() у бота (notify-handlers). */
  async function changeNotify(user, fn) {
    return database.transaction(async (db) => {
      const fresh = await players.getUser(db, user.user_id);
      const settings = digestSim.normalizeSettings(fresh.notification_settings);
      const offset = digestSim.tzOffset(fresh);
      const next = fn(settings, offset);
      if (next.offset !== undefined && next.offset !== offset) await players.setTimezoneOffset(db, user.user_id, next.offset);
      await players.setNotificationSettings(db, user.user_id, next.settings || settings);
      if (digest) await digest.reschedule(db, user.user_id);
      return { settings: next.settings || settings, offset: next.offset ?? offset };
    });
  }
  const bool = (v, name) => { if (typeof v !== 'boolean') throw new ActionError('bad_request', { field: name }, 400); return v; };
  Object.assign(handlers, {
    // Охота (GDD §3.6.1): дичь есть — бой сразу; нет — поиск положенное время (итог придёт уведомлением).
    hunt: async (slime) => fightResult(await need(combat, 'no_combat').startHunt(slime.id)),
    // Рейд-босс или страж руин территории: бой вручную, здоровье босса общее.
    raid: async (slime, body) => fightResult(await need(combat, 'no_combat').startRaid(slime.id, id(body.bossId, 'bossId'))),
    // Ход в бою с монстром (кнопки f:* бота). Исход — в ответе; бой окончен — занятие снято.
    fight_turn: async (slime, body) => {
      const action = str(body.action, 'action');
      if (!FIGHT_ACTIONS.includes(action)) throw new ActionError('bad_request', { field: 'action' }, 400);
      return fightResult(await need(combat, 'no_combat').act(slime.id, action));
    },
    // Книги (GDD §5.1.2): перк «Грамотность», прочесть, переписать, написать — те же занятия, что у бота.
    book_literacy: async (slime) => {
      const ok = await database.transaction((db) => bookService.takeLiteracy(db, slime.id));
      if (!ok) throw new ActionError('literacy_locked', { milestone: MILESTONES[0] }, 409, 'book.literacy_locked');
      return { literate: true };
    },
    book_read: (slime, body) => activity.startRead(slime.id, id(body.id, 'id')),
    book_copy: (slime, body) => activity.startCopy(slime.id, id(body.id, 'id')),
    book_write: (slime, body) => {
      const milestone = int(body.milestone, 'milestone');
      if (!MILESTONES[milestone]) throw new ActionError('bad_request', { field: 'milestone' }, 400);
      return activity.startWrite(slime.id, str(body.skill, 'skill'), milestone);
    },
    // Вдохновение (GDD §7.1): активировать из запаса рода, автопродление. Покупка — только в боте.
    inspiration_activate: async (slime, body, me) => {
      const typeKey = str(body.typeKey, 'typeKey');
      if (!INSPIRATION_ITEMS[typeKey]) throw new ActionError('bad_request', { field: 'typeKey' }, 400);
      const until = await need(inspiration, 'no_inspiration').activate(me.user.user_id, slime.id, typeKey);
      return { until: new Date(until).toISOString() };
    },
    inspiration_auto: async (slime, body, me) => {
      const on = bool(body.on, 'on');
      await need(inspiration, 'no_inspiration').setAutoRenew(me.user.user_id, slime.id, on);
      return { autoRenew: on };
    },
    // Заглянул в «✨ Вдохновение» на сайте — шаг пути закрыт (как i:open у бота).
    inspiration_seen: async (slime, body, me) => ({ done: await database.transaction((db) => tutorialService.complete(db, { userId: me.user.user_id, step: 'inspiration', platform: 'web' })) }),
    // Имя слайма — форма вместо текстового ввода бота; закрывает первый шаг пути (GDD §9.2).
    slime_rename: async (slime, body, me) => {
      const { name, price } = await renaming((db) => renames.renameSlime(db, slime.house_id, slime.id, body.name), {
        invalid: ['bad_name', 400, 'slime.rename_invalid'], taken: ['name_taken', 409, 'slime.rename_taken']
      });
      await database.transaction((db) => tutorialService.complete(db, { userId: me.user.user_id, step: 'name', platform: 'web' }));
      return { name, price };
    },
    tutorial_keep_name: async (slime, body, me) => ({ done: await database.transaction((db) => tutorialService.complete(db, { userId: me.user.user_id, step: 'name', platform: 'web' })) }),
    tutorial_skip: async (slime, body, me) => ({ skipped: await database.transaction((db) => tutorialService.skip(db, me.user.user_id)) }),
    // Сводка по запросу (GDD §8.1): собирается сейчас; текст — в ответе, следующая плановая — как обычно.
    digest_now: async (slime, body, me) => ({ text: await database.transaction((db) => need(digest, 'no_digest').sendDigest(db, me.user.user_id, { enqueue: false })) }),
    // Уведомления (GDD §8.1): явные значения вместо перебора по кругу.
    notify_freq: (slime, body, me) => {
      const n = int(body.n, 'n');
      if (!DIGEST_HOURS[n]) throw new ActionError('bad_request', { field: 'n' }, 400);
      return changeNotify(me.user, (s) => ({ settings: { ...s, digestPerDay: n } }));
    },
    notify_category: (slime, body, me) => {
      const c = str(body.category, 'category');
      if (!ALERT_CATEGORIES.includes(c)) throw new ActionError('bad_request', { field: 'category' }, 400);
      const on = bool(body.on, 'on');
      return changeNotify(me.user, (s) => ({ settings: { ...s, categories: { ...s.categories, [c]: on } } }));
    },
    notify_dnd: (slime, body, me) => {
      const enabled = bool(body.enabled, 'enabled');
      return changeNotify(me.user, (s) => ({ settings: { ...s, dnd: { ...s.dnd, enabled } } }));
    },
    notify_dnd_hours: (slime, body, me) => {
      const start = int(body.start, 'start');
      const end = int(body.end, 'end');
      if (start < 0 || end < 0 || start > 23 || end > 23) throw new ActionError('bad_request', { field: 'hours' }, 400);
      return changeNotify(me.user, (s) => ({ settings: { ...s, dnd: { ...s.dnd, start, end } } }));
    },
    notify_tz: (slime, body, me) => {
      const offset = Number(body.offset);
      if (!Number.isInteger(offset) || offset % 60 !== 0 || offset < TZ_LIMIT.min || offset > TZ_LIMIT.max) throw new ActionError('bad_request', { field: 'offset' }, 400);
      return changeNotify(me.user, () => ({ offset }));
    },
    // Снос постройки (GDD §3.9.7): сразу, издалека; подтверждение — на клиенте.
    demolish: (slime, body) => database.transaction((db) => demolishService.demolish(db, slime, id(body.id, 'id'), new Date())),
    // Режим для незрячих (GDD §8.4): карта текстом; действует и в боте.
    accessible: async (slime, body, me) => ({ accessible: await setAccessible(database, me.user.user_id, bool(body.on, 'on')) })
  });

  /** Переименование (GDD §4.2) в транзакции; keys — код ошибки → [код API, статус, ключ текста]. */
  async function renaming(work, keys = {}) {
    try {
      return await database.transaction(work);
    } catch (err) {
      if (!(err instanceof renames.RenameError)) throw err;
      const [code, status, key] = keys[err.code] || [err.code, 409, `rename.error_${err.code}`];
      throw new ActionError(code, err.details, status, key);
    }
  }

  /** Ручное действие: АФК — выкл. (с записью, как в боте), простой — заново, самоиграйка — выкл. */
  async function takeover(slime) {
    if (slime.afk) await afk.setAfk(slime.id, false);
    await players.touchBusy(database, slime.id);
  }

  /**
   * Выполнить действие name для игрока me над слаймом body.slimeId (нет — выбранный в боте).
   * @returns {Promise<{ ok: true, result }>}
   * @throws {ActionError}
   */
  async function perform(name, { user, house }, body = {}) {
    const handler = handlers[name];
    if (!handler) throw new ActionError('unknown_action', {}, 404);
    const feature = FEATURE_OF[name];
    if (feature && !tutorialSim.unlocked(user.tutorial, feature)) {
      const step = tutorialSim.currentStep(user.tutorial);
      throw new ActionError('too_early', { step, n: tutorialSim.stepNumber(step), total: tutorialSim.STEPS.length });
    }
    const slimes = await players.listSlimesOfHouse(database, house.id);
    const slime = body.slimeId != null ? slimes.find((s) => Number(s.id) === Number(body.slimeId)) : slimes.find((s) => s.id === user.selected_slime_id) || slimes[0];
    if (!slime) throw new ActionError('not_found', {}, 404);
    // Игрок что-то нажал: last_active_at — не чаще раза в минуту (GDD §13.4), как у кнопок бота.
    const { firstToday } = await players.touchActive(database, user.user_id);
    if (firstToday) dailyActive(user, PLATFORMS.web); // daily_active (GDD §12.2)
    if (MANUAL.has(name)) await takeover(slime);
    try {
      const result = await handler(slime, body, { user, house });
      return { ok: true, result: result ?? null };
    } catch (err) {
      // Веха теории — числом вехи, как в алерте бота (book-handlers): {{theory}} в activity.error_wrong_book.
      if (err instanceof ActivityError) throw new ActionError(err.code, err.details?.theory != null ? { ...err.details, theory: MILESTONES[err.details.theory] ?? '—' } : err.details);
      if (err instanceof MovementError) throw new ActionError(err.code, {}, 409, `move.error_${err.code}`);
      if (err instanceof waypoints.WaypointError) throw new ActionError(err.code, err.details, 409, `slime.wp_error_${err.code}`);
      if (err instanceof BellError) throw new ActionError(err.code, { ...err.details, left: err.details.readyAt ? untilText(err.details.readyAt) : undefined }, 409, `bell.error_${err.code}`);
      if (err instanceof AfkError) throw new ActionError(err.code, err.details, 409, `afk.error_${err.code}`);
      if (err instanceof landService.LandError) throw new ActionError(err.code, err.details, 409, `land.error_${err.code}`);
      if (err instanceof houseService.HouseError) throw new ActionError(err.code, err.details, 409, `house.error_${err.code}`);
      if (err instanceof jobService.JobError) throw new ActionError(err.code, err.details, 409, `job.error_${err.code}`);
      if (err instanceof InspirationError) throw new ActionError(err.code, {}, 409, `inspiration.error_${err.code}`);
      if (err instanceof marketService.MarketError) throw new ActionError(err.code, err.details, 409, `market.error_${err.code}`);
      if (err instanceof auctionService.AuctionError) throw new ActionError(err.code, err.details, 409, `auction.error_${err.code}`);
      if (err instanceof TradeError) throw new ActionError(err.code, {}, 409, `trade.error_${err.code}`);
      if (err instanceof questService.QuestError) throw new ActionError(err.code, err.details, 409, `quest.error_${err.code}`);
      if (err instanceof realmService.RealmError) throw new ActionError(err.code, {}, 409, `realm.error_${err.code}`);
      if (err instanceof warService.WarError) throw new ActionError(err.code, err.details, 409, `war.error_${err.code}`);
      if (err instanceof partyService.PartyError) throw new ActionError(err.code, { max: PARTY_MAX }, 409, `party.error_${err.code}`);
      if (err instanceof PvpError) throw new ActionError(err.code, err.params || {}, 409, `pvp.error_${err.code}`);
      if (err instanceof seatService.SeatError) throw new ActionError(err.code, err.details, 409, `seat.error_${err.code}`);
      if (err instanceof demolishService.DemolishError) throw new ActionError(err.code, err.details, 409, `demolish.error_${err.code}`);
      if (err instanceof CombatError) throw new ActionError(err.code, {}, 409, `fight.error_${err.code}`);
      throw err;
    }
  }

  return { perform, names: Object.keys(handlers) };
}

module.exports = { createActions, ActionError, FEATURE_OF, MANUAL };
