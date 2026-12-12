'use strict';

// Действия игрока с сайта (GDD §13.8, docs/tech/web-client.md §3.2): POST /api/action/<name> —
// одно действие = один вызов того же сервиса, что у кнопки бота. Ошибки сервисов — кодом
// (ActivityError → { error: code }), текст подбирает клиент по локали. Путь новичка — те же
// правила sim/tutorial.js: закрытая возможность → too_early. Ручное действие (сбор, сон, ремесло,
// починка) выключает АФК и сбрасывает простой — как manual-takeover в боте.

const players = require('../repositories/players');
const items = require('../repositories/items');
const tutorialSim = require('../sim/tutorial');
const { ActivityError } = require('../services/activityService');
const { GEAR, SLOTS } = require('../constants/equipment');

class ActionError extends Error {
  constructor(code, details = {}, status = 409) {
    super(code);
    this.code = code;
    this.details = details;
    this.status = status;
  }
}

/** Действие → возможность пути новичка (sim/tutorial.js UNLOCK); нет в списке — открыто всегда. */
const FEATURE_OF = Object.freeze({ craft: 'cook', equip: 'equip', unequip: 'equip', repair: 'repair' });

/** Ручные действия: выключают АФК и самоиграйку (те же, что MANUAL_ACTIONS бота: a:g, a:sleep, a:c, a:rp). */
const MANUAL = new Set(['gather', 'sleep', 'craft', 'repair']);

const ALL_SLOTS = new Set([...SLOTS.combat, ...SLOTS.civil]);

function str(v, name) {
  if (typeof v !== 'string' || !/^[a-z_]{1,40}$/.test(v)) throw new ActionError('bad_request', { param: name }, 400);
  return v;
}

function id(v, name) {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ActionError('bad_request', { param: name }, 400);
  return n;
}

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
      throw err;
    }
  }

  return { perform, names: Object.keys(handlers) };
}

module.exports = { createActions, ActionError, FEATURE_OF, MANUAL };
