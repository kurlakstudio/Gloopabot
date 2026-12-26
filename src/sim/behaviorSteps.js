'use strict';

// Проверка шагов сценария АФК, пришедших не с кнопок бота (сайт, GDD §13.8): форма шага и значения —
// только из тех же коротких списков, что у мастера шага в боте (constants/afk STEP_CHOICES, TACTICS,
// MARKET.coins/prices). Чистые функции, без БД.

const { STEP_CHOICES, TACTICS } = require('../constants/afk');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES } = require('../constants/recipes');
const { ITEM_TYPES, FOODS } = require('../constants/items');
const { MARKET } = require('../constants/buildings');
const { SETTLEMENT } = require('../constants/settlement');

class StepError extends Error {
  constructor(code = 'bad_step', details = {}) {
    super(code);
    this.code = code;
    this.details = details;
  }
}

/** Что возят и продают сценарии (слой 7c): ресурсы и еда — без снаряжения и монет (монеты — в казне, GDD §4.4.1). */
const TRADE_GOODS = Object.freeze(Object.keys(ITEM_TYPES).filter((k) => !['gear', 'coin'].includes(ITEM_TYPES[k].kind)));
/** Еда шага «Поесть со склада» (GDD §3.5.3): без хлама. */
const STORE_FOODS = Object.freeze(Object.keys(FOODS).filter((k) => !FOODS[k].junk && !FOODS[k].temperament));
const GO_KINDS = new Set(['starter', 'origin', 'shelter', 'storage', 'building', 'waypoint', 'territory']);
const CITY_ROLES = Object.keys(SETTLEMENT.roles);

const int = (v) => (Number.isInteger(Number(v)) ? Number(v) : NaN);
const oneOf = (v, list, what) => {
  if (!list.includes(v)) throw new StepError('bad_step', { what });
  return v;
};
const id = (v, what) => {
  const n = int(v);
  if (!(n > 0)) throw new StepError('bad_step', { what });
  return n;
};

/**
 * Нормализованный шаг из данных клиента или StepError('bad_step', { what }).
 * @param {object} step { type, … } как в behavior.scenarios[].steps
 */
function validateStep(step) {
  if (!step || typeof step !== 'object') throw new StepError('bad_step', { what: 'step' });
  const u = step.until || {};
  switch (step.type) {
    case 'go': {
      const kind = oneOf(step.target?.kind, [...GO_KINDS], 'target');
      return ['building', 'waypoint', 'territory'].includes(kind) ? { type: 'go', target: { kind, id: id(step.target.id, 'target') } } : { type: 'go', target: { kind } };
    }
    case 'gather': {
      const resource = oneOf(step.resource, Object.keys(GATHERABLES), 'resource');
      if (u.kind === 'full') return { type: 'gather', resource, until: { kind: 'full' } };
      const kind = oneOf(u.kind, ['count', 'times'], 'until');
      const n = oneOf(int(u.n), kind === 'count' ? STEP_CHOICES.gatherCount : STEP_CHOICES.gatherTimes, 'until');
      return { type: 'gather', resource, until: { kind, n } };
    }
    case 'craft': {
      const recipe = oneOf(step.recipe, Object.keys(RECIPES), 'recipe');
      if (u.kind === 'materials') return { type: 'craft', recipe, until: { kind: 'materials' } };
      oneOf(u.kind, ['times'], 'until');
      return { type: 'craft', recipe, until: { kind: 'times', n: oneOf(int(u.n), STEP_CHOICES.craftTimes, 'until') } };
    }
    case 'hunt': {
      const tactic = oneOf(step.tactic || 'counter', TACTICS, 'tactic');
      if (u.kind === 'hp_above') return { type: 'hunt', until: { kind: 'hp_above', pct: oneOf(int(u.pct), STEP_CHOICES.huntHpAbove, 'until') }, tactic };
      oneOf(u.kind, ['wins'], 'until');
      return { type: 'hunt', until: { kind: 'wins', n: oneOf(int(u.n), STEP_CHOICES.huntWins, 'until') }, tactic };
    }
    case 'eat': case 'collect': case 'deliver': case 'build': case 'siege':
      return { type: step.type };
    case 'eat_store': {
      const food = oneOf(step.food, ['any', ...STORE_FOODS], 'food');
      const minQuality = oneOf(int(step.minQuality), STEP_CHOICES.eatQuality, 'quality');
      return { type: 'eat_store', food, minQuality, slots: food === 'any' ? oneOf(int(step.slots), STEP_CHOICES.eatSlots, 'slots') : 1 };
    }
    case 'store':
      return { type: 'store', resource: 'all' };
    case 'fetch':
      return { type: 'fetch', resource: oneOf(step.resource, TRADE_GOODS, 'resource'), n: oneOf(int(step.n), STEP_CHOICES.gatherCount, 'n') };
    case 'sell':
      return {
        type: 'sell', resource: oneOf(step.resource, TRADE_GOODS, 'resource'), n: oneOf(int(step.n), STEP_CHOICES.sellQty, 'n'),
        coin: oneOf(step.coin, MARKET.coins, 'coin'), price: oneOf(int(step.price), MARKET.prices, 'price')
      };
    case 'quest':
      return { type: 'quest', questId: id(step.questId, 'quest') };
    case 'research':
      return { type: 'research', until: { kind: 'times', n: 3 } };
    case 'city':
      return { type: 'city', role: oneOf(step.role, CITY_ROLES, 'role'), until: { kind: 'times', n: 3 } };
    default:
      throw new StepError('bad_step', { what: 'type' });
  }
}

/** Один шаг или несколько подряд (стройка: идти + сдать + строить). */
function validateSteps(steps) {
  const list = Array.isArray(steps) ? steps : [steps];
  if (!list.length || list.length > 3) throw new StepError('bad_step', { what: 'steps' });
  return list.map(validateStep);
}

module.exports = { validateStep, validateSteps, StepError, TRADE_GOODS, STORE_FOODS, GO_KINDS, CITY_ROLES };
