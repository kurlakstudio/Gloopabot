'use strict';

// Действия игрока с сайта (GDD §13.8, docs/tech/web-client.md §3.2): POST /api/action/<name> —
// одно действие = один вызов того же сервиса, что у кнопки бота. Ошибки сервисов — кодом
// (ActivityError → { error: code }), текст подбирает клиент по локали. Путь новичка — те же
// правила sim/tutorial.js: закрытая возможность → too_early. Ручное действие (сбор, сон, ремесло,
// починка) выключает АФК и сбрасывает простой — как manual-takeover в боте.

const players = require('../repositories/players');
const items = require('../repositories/items');
const world = require('../repositories/world');
const hex = require('../sim/hex');
const tutorialSim = require('../sim/tutorial');
const { ActivityError } = require('../services/activityService');
const { MovementError } = require('../services/movementService');
const waypoints = require('../services/waypointService');
const { starterExit } = require('../services/starterExitService');
const { AfkError } = require('../services/afkService');
const { validateSteps, StepError } = require('../sim/behaviorSteps');
const { PRESETS } = require('../constants/afk');
const { ITEM_TYPES } = require('../constants/items');
const { translate } = require('../locales');
const { GEAR, SLOTS } = require('../constants/equipment');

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
  craft: 'cook', equip: 'equip', unequip: 'equip', repair: 'repair',
  step: 'map_move', move: 'map_move', goto: 'goto', waypoint_add: 'waypoints', waypoint_remove: 'waypoints', waypoint_rename: 'waypoints',
  afk_on: 'afk_on', scenario_add: 'scenarios', scenario_toggle: 'scenarios', scenario_up: 'scenarios', scenario_delete: 'scenarios',
  scenario_rename: 'scenarios', scenario_repeat: 'scenarios', step_add: 'scenarios', step_delete: 'scenarios',
  scenario_stop_hp: 'scenario_extras', scenario_seasons: 'scenario_extras', scenario_stock: 'scenario_extras', reaction: 'reactions'
});

/** Ручные действия: выключают АФК и самоиграйку (те же, что MANUAL_ACTIONS бота: s:mv, s:goto, a:g, a:sleep, a:c, a:rp). */
const MANUAL = new Set(['gather', 'sleep', 'craft', 'repair', 'step', 'move', 'goto']);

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

function int(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || Math.abs(n) > 100000) throw new ActionError('bad_request', { param: name }, 400);
  return n;
}

const DIRS = new Set(['nw', 'ne', 'w', 'e', 'sw', 'se']);

function createActions({ database, activity, movement, afk }) {
  const handlers = {
    sleep: (slime) => activity.startSleep(slime.id),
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
    step_delete: (slime, body) => afk.deleteStep(slime.id, scenarioId(body), int(body.index, 'index')),
    reaction: (slime, body) => {
      if (!['hpLow', 'toolBroken', 'attacked', 'badFood'].includes(body.key)) throw new ActionError('bad_request', { param: 'key' }, 400);
      return afk.setReaction(slime.id, body.key, typeof body.value === 'number' ? body.value : str(body.value, 'value'));
    }
  });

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
    await players.touchActive(database, user.user_id);
    if (MANUAL.has(name)) await takeover(slime);
    try {
      const result = await handler(slime, body);
      return { ok: true, result: result ?? null };
    } catch (err) {
      if (err instanceof ActivityError) throw new ActionError(err.code, err.details);
      if (err instanceof MovementError) throw new ActionError(err.code, {}, 409, `move.error_${err.code}`);
      if (err instanceof waypoints.WaypointError) throw new ActionError(err.code, err.details, 409, `slime.wp_error_${err.code}`);
      if (err instanceof AfkError) throw new ActionError(err.code, err.details, 409, `afk.error_${err.code}`);
      throw err;
    }
  }

  return { perform, names: Object.keys(handlers) };
}

module.exports = { createActions, ActionError, FEATURE_OF, MANUAL };
