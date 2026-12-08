'use strict';

// АФК-режим (GDD §3.4–3.5; техдизайн слоя 3). Событие `slime.think`: слайм решает, что делать,
// и решение исполняют готовые сервисы. Здесь же — включение АФК и правка поведения.

const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const world = require('../repositories/world');
const behaviorSim = require('../sim/behavior');
const needs = require('../sim/needs');
const inspirationSim = require('../sim/inspiration');
const gathering = require('../sim/gathering');
const worldService = require('./worldService');
const landService = require('./landService');
const { SEASONS } = require('../constants/world');
const { minutesToMs } = require('../sim/time');
const { AFK, PRESETS, HP_THRESHOLDS, STOP_HP_CHOICES } = require('../constants/afk');

const THINK_EVENT = 'slime.think';

class AfkError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // not_found | no_inspiration | no_scenarios | not_mastered | limit | dead
    this.details = details;
  }
}

/** Запланировать «подумать» (из любого сервиса, в его транзакции). */
async function scheduleThink(db, slimeId, dueAt) {
  await events.scheduleEvent(db, { type: THINK_EVENT, dueAt, payload: { slimeId } });
}

/** Подпись заметки АФК — чтобы не слать одну и ту же подряд. */
function noteSig(note) {
  return JSON.stringify([note.key, note.params || {}]);
}

/** Состояние сценария с последней отправленной заметкой (без неё — как было). */
function withNote(state, lastNote) {
  const rest = { ...(state || {}) };
  delete rest.last_note;
  if (lastNote) rest.last_note = lastNote;
  return Object.keys(rest).length ? rest : null;
}

/** Активно ли вдохновение слайма (техдизайн слоя 5). */
const inspirationActive = (slime, now) => inspirationSim.isActive(slime, now);

function createAfkService({ database, clock, movement, activity, combat }) {
  const masteredSet = (skills) => new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill));

  /** Клетки-цели шагов «Идти» всех сценариев: ключ «сценарий:номер шага». */
  async function resolveTargets(db, behavior, afkState, slime) {
    const targets = {};
    for (const sc of behavior.scenarios) {
      for (let i = 0; i < (sc.steps || []).length; i++) {
        const step = sc.steps[i];
        if (step.type !== 'go') continue;
        const key = `${sc.id}:${i}`;
        if (step.target.kind === 'starter') targets[key] = await world.getSpawnCell(db);
        else if (step.target.kind === 'territory') targets[key] = await world.getTerritoryCenterCell(db, step.target.id);
        else if (step.target.kind === 'origin') {
          // «Туда, где сценарий начался»: точка старта текущего прохода, иначе — текущая клетка.
          targets[key] = (afkState?.scenario_id === sc.id && afkState.origin) || { q: slime.q, r: slime.r };
        }
      }
    }
    return targets;
  }

  /** Ресурсы клетки, которых сейчас не добыть: не сезон или запас истощён (слой 6). */
  async function blockedResources(cell, now, slime) {
    const out = {};
    // Чужая закрытая земля или нечем платить пошлину — добывать нельзя ничего (слой 7).
    const access = await landService.gatherAccess(database, cell, slime);
    for (const resource of gathering.gatherablesAt(cell.terrain)) {
      if (access.blocker) { out[resource] = access.blocker; continue; }
      const reason = await worldService.gatherBlocker(database, cell, resource, now);
      if (reason) out[resource] = reason;
    }
    return out;
  }

  async function notifyOwner(db, slime, note) {
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'afk.note', params: note });
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: { key: note.key, params: { name: slime.name, ...(note.params || {}) }, buttons: [{ key: 'afk.btn_open', data: 'm:afk' }] }
    });
  }

  /**
   * Подумать и начать следующее занятие. Вызывается обработчиком `slime.think`.
   * Не держит блокировку слайма: занятия запускают сервисы своими транзакциями.
   * @returns {string} что решено (для логов и тестов)
   */
  async function think(slimeId) {
    const now = clock.now();
    const slime = await players.getSlime(database, slimeId);
    if (!slime || !slime.afk) return 'off';
    if (slime.state === 'dead' || slime.activity) return 'busy';
    if (!inspirationActive(slime, now)) {
      await players.setAfk(database, slime.id, false);
      await notifyOwner(database, slime, { key: 'afk.inspiration_ended' });
      return 'no_inspiration';
    }

    const behavior = behaviorSim.normalizeBehavior(slime.behavior);
    const [cell, inventory, equipped, skills] = await Promise.all([
      world.getCellInfo(database, slime.q, slime.r),
      items.listInventory(database, slime.id),
      items.listEquipped(database, slime.id),
      items.listSkills(database, slime.id)
    ]);
    const counts = {};
    for (const it of inventory) counts[it.type_key] = (counts[it.type_key] || 0) + Number(it.quantity);
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now });

    const decision = behaviorSim.decide({
      behavior,
      afkState: slime.afk_state,
      hpPct: (hp / max.hp) * 100,
      fatigue: slime.fatigue,
      foodSlots: slime.food_slots,
      q: slime.q, r: slime.r,
      cell, inventory, counts, equipped,
      mastered: masteredSet(skills),
      targets: await resolveTargets(database, behavior, slime.afk_state, slime),
      blocked: await blockedResources(cell, now, slime),
      now
    });

    // Одинаковая заметка подряд не повторяется: слайм в простое перепроверяет сценарии каждые
    // 15 игровых минут, и без этого «инвентарь полон» приходил бы каждый раз (баг 2026-12-08).
    // Снова сообщать можно, когда слайм занялся делом или причина сменилась.
    const prevNote = slime.afk_state?.last_note || null;
    let lastNote = decision.action.type === 'wait' ? prevNote : null;
    if (decision.note) {
      const sig = noteSig(decision.note);
      if (sig !== prevNote) await notifyOwner(database, slime, decision.note);
      lastNote = sig;
    }
    await players.setAfkState(database, slime.id, withNote(decision.state, lastNote));

    const a = decision.action;
    try {
      if (a.type === 'sleep') await activity.startSleep(slime.id);
      else if (a.type === 'gather') await activity.startGather(slime.id, a.resource);
      else if (a.type === 'craft') await activity.startCraft(slime.id, a.recipe);
      else if (a.type === 'move') await movement.startMove(slime.id, a.to);
      else if (a.type === 'hunt') await combat.startHunt(slime.id, { afk: true, tactic: a.tactic });
      else if (a.type === 'eat') {
        await activity.eat(slime.id, a.itemId);
        await scheduleThink(database, slime.id, now); // еда мгновенна — сразу думать дальше
      } else {
        await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(a.minutes)));
      }
    } catch (err) {
      // Занятие не началось (занят, нет пути, полный инвентарь…): сценарий сбрасываем,
      // причину — игроку, подумать снова позже. Мир не зацикливается.
      if (!err.code) throw err;
      const note = { key: 'afk.fail_start', params: { reason: err.code } };
      if (noteSig(note) !== prevNote) await notifyOwner(database, slime, note);
      await players.setAfkState(database, slime.id, withNote(null, noteSig(note)));
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AFK.idleRecheckMinutes)));
      return `failed:${err.code}`;
    }
    return a.type;
  }

  /** Обработчик события `slime.think`. */
  async function handleThinkEvent(db, event) {
    await think(event.payload.slimeId);
    return 'done';
  }

  // ── Включение АФК ─────────────────────────────────────────────────────────────

  async function setAfk(slimeId, on) {
    const now = clock.now();
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new AfkError('not_found');
      if (on) {
        if (!inspirationActive(slime, now)) throw new AfkError('no_inspiration');
        const behavior = behaviorSim.normalizeBehavior(slime.behavior);
        const mastered = masteredSet(await items.listSkills(db, slime.id));
        const ready = behavior.scenarios.filter((s) => s.enabled && !behaviorSim.missingMastery(s, mastered).length);
        if (!ready.length) throw new AfkError('no_scenarios');
        await players.setAfk(db, slime.id, true);
        await scheduleThink(db, slime.id, now);
      } else {
        await players.setAfk(db, slime.id, false);
      }
      return on;
    });
  }

  // ── Правка поведения ─────────────────────────────────────────────────────────

  /** Изменить поведение слайма функцией fn(behavior, ctx) в транзакции. */
  async function editBehavior(slimeId, fn) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new AfkError('not_found');
      const behavior = behaviorSim.normalizeBehavior(slime.behavior);
      const skills = await items.listSkills(db, slime.id);
      const result = fn(behavior, { limits: behaviorSim.behaviorLimits(skills), mastered: masteredSet(skills) });
      await players.setBehavior(db, slime.id, behavior);
      // Правка активного сценария — начать его заново, чтобы не исполнять старые шаги.
      if (slime.afk_state && !behavior.scenarios.some((s) => s.id === slime.afk_state.scenario_id)) {
        await players.setAfkState(db, slime.id, null);
      }
      return result;
    });
  }

  const findScenario = (behavior, id) => {
    const sc = behavior.scenarios.find((s) => s.id === id);
    if (!sc) throw new AfkError('not_found');
    return sc;
  };

  function addPreset(slimeId, presetKey, name) {
    return editBehavior(slimeId, (b, { limits }) => {
      if (b.scenarios.length >= limits.scenarios) throw new AfkError('limit', { max: limits.scenarios });
      const preset = PRESETS[presetKey];
      if (!preset) throw new AfkError('not_found');
      const id = `s${clock.now().getTime().toString(36)}`;
      b.scenarios.push({
        id, name, enabled: false,
        steps: JSON.parse(JSON.stringify(preset.steps)),
        refine: { repeat: preset.repeat, start_if: [], stop_if: [] }
      });
      return id;
    });
  }

  function toggleScenario(slimeId, id) {
    return editBehavior(slimeId, (b, { mastered }) => {
      const sc = findScenario(b, id);
      if (!sc.enabled) {
        const missing = behaviorSim.missingMastery(sc, mastered);
        if (missing.length) throw new AfkError('not_mastered', { missing });
      }
      sc.enabled = !sc.enabled;
      return sc.enabled;
    });
  }

  function moveScenarioUp(slimeId, id) {
    return editBehavior(slimeId, (b) => {
      const i = b.scenarios.findIndex((s) => s.id === id);
      if (i > 0) [b.scenarios[i - 1], b.scenarios[i]] = [b.scenarios[i], b.scenarios[i - 1]];
    });
  }

  function deleteScenario(slimeId, id) {
    return editBehavior(slimeId, (b) => {
      b.scenarios = b.scenarios.filter((s) => s.id !== id);
    });
  }

  function addStep(slimeId, id, step) {
    return editBehavior(slimeId, (b, { limits }) => {
      const sc = findScenario(b, id);
      if (sc.steps.length >= limits.steps) throw new AfkError('limit', { max: limits.steps });
      sc.steps.push(step);
      // Новый неосвоенный шаг выключает сценарий (GDD §3.5.3: не молча пропускать).
      return sc;
    });
  }

  function deleteStep(slimeId, id, index) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      sc.steps.splice(index, 1);
    });
  }

  function toggleRepeat(slimeId, id) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      sc.refine = { ...(sc.refine || {}), repeat: !sc.refine?.repeat };
    });
  }

  /** «Остановить, если здоровье < X %»: перебор 0 / 30 / 50 / 70. */
  function cycleStopHp(slimeId, id) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      const cur = (sc.refine?.stop_if || []).find((c) => c.field === 'hp_pct')?.n || 0;
      const next = STOP_HP_CHOICES[(STOP_HP_CHOICES.indexOf(cur) + 1) % STOP_HP_CHOICES.length];
      sc.refine = { ...(sc.refine || {}), stop_if: next ? [{ field: 'hp_pct', op: '<', n: next }] : [] };
    });
  }

  /** Сезоны работы сценария: вкл/выкл сезон в условии запуска (GDD §3.11.5). */
  function toggleSeason(slimeId, id, season) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      const startIf = (sc.refine?.start_if || []).filter((c) => c.field !== 'season');
      const cur = (sc.refine?.start_if || []).find((c) => c.field === 'season')?.seasons || [...SEASONS];
      const next = cur.includes(season) ? cur.filter((s) => s !== season) : [...cur, season];
      const seasons = SEASONS.filter((s) => next.includes(s));
      // Все четыре или ни одного — условия нет (сценарий работает всегда).
      if (seasons.length && seasons.length < SEASONS.length) startIf.push({ field: 'season', seasons });
      sc.refine = { ...(sc.refine || {}), start_if: startIf };
    });
  }

  function cycleHpReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      const cur = b.reactions.hpLow.threshold;
      b.reactions.hpLow = { threshold: HP_THRESHOLDS[(HP_THRESHOLDS.indexOf(cur) + 1) % HP_THRESHOLDS.length] };
    });
  }

  function toggleToolReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      b.reactions.toolBroken = { action: b.reactions.toolBroken.action === 'skip' ? 'continue' : 'skip' };
    });
  }

  return {
    think, handleThinkEvent, setAfk, addPreset, toggleScenario, moveScenarioUp, deleteScenario,
    addStep, deleteStep, toggleRepeat, toggleSeason, cycleStopHp, cycleHpReaction, toggleToolReaction,
    THINK_EVENT
  };
}

module.exports = { createAfkService, AfkError, THINK_EVENT, scheduleThink, inspirationActive };
