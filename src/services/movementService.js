'use strict';

// Перемещение слаймов: команды игрока и обработка события «шаг» (техдизайн слоя 1, §3).

const coords = require('../sim/coords');
const hex = require('../sim/hex');
const { planMove, advanceMove } = require('../sim/movement');
const world = require('../repositories/world');
const players = require('../repositories/players');
const events = require('../repositories/events');
const needs = require('../sim/needs');
const { stepMinutes } = require('../sim/terrain');
const worldSim = require('../sim/world');
const items = require('../repositories/items');
const equipment = require('../sim/equipment');
const { WEAR_PER_USE } = require('../constants/equipment');
const { isAuto } = require('../sim/autoplay');
const { TEMPERAMENTS, JUNK } = require('../constants/autoplay');
const { practice } = require('./practice');
const partyService = require('./partyService');
const { scheduleThink } = require('./afkService');
const intruderService = require('./intruderService');
const { minutesToMs } = require('../sim/time');

const STEP_EVENT = 'slime.step';

class MovementError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // no_path | busy_other | not_found | already_moving | exhausted | dead
  }
}

function createMovementService({ database, clock, random = Math.random }) {
  /** Начать путь к клетке target. Прерывает текущий путь. */
  /** Пойти к цели. Командир отряда ведёт за собой участников со своей клетки (слой 9b). */
  async function startMove(slimeId, target, { dir = null, follower = false } = {}) {
    const res = await moveOne(slimeId, target, { dir });
    if (!follower) {
      const leader = await players.getSlime(database, slimeId);
      for (const f of await partyService.followers(database, { ...leader, q: leader.q, r: leader.r })) {
        try {
          await moveOne(f.slime_id, target, { dir });
        } catch (err) {
          if (!(err instanceof MovementError)) throw err; // не смог — остаётся, командир идёт
        }
      }
    }
    return res;
  }

  async function moveOne(slimeId, target, { dir = null } = {}) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new MovementError('not_found');
      if (slime.state === 'dead') throw new MovementError('dead');
      if (slime.activity && slime.activity.type !== 'move') throw new MovementError('busy_other');
      if (needs.isExhausted(slime.fatigue)) throw new MovementError('exhausted');
      // Повторное нажатие той же цели не должно сбрасывать таймер текущего шага.
      const current = slime.activity?.target;
      if (current && current.q === target.q && current.r === target.r) throw new MovementError('already_moving');

      // Сезон: затопленные поймы непроходимы, шаг быстрее или медленнее (GDD §3.11).
      const fx = worldSim.effectsAt(clock.now());
      const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(db), fx.flooded);
      // Перегруз (GDD §3.13.2) — шаг вдвое дольше; черевички (§3.13.1) — быстрее.
      const slow = (await items.stepFactorOf(db, slime.id)).factor;
      const plan = planMove({ q: slime.q, r: slime.r }, target, terrainAt, fx.stepMultiplier * slow);
      if (!plan) throw new MovementError('no_path');

      await events.cancelEvent(db, slime.activity_event_id);
      const stepAt = clock.now();
      const dueAt = new Date(stepAt.getTime() + plan.firstStepMs);
      const eventId = await events.scheduleEvent(db, {
        type: STEP_EVENT, dueAt, payload: { slimeId }
      });
      // dir — шаг стрелкой (на экране «Шаг на запад»); next_at — когда слайм будет в следующей клетке;
      // step_at — когда этот шаг начался (анимация хода на сайте).
      const activity = { ...plan.activity, dir, step_at: stepAt.toISOString(), next_at: dueAt.toISOString() };
      await players.updateSlimeState(db, slimeId, {
        q: slime.q, r: slime.r, activity, activityEventId: eventId
      });
      // Чужой идёт к усадьбе, складу рода или шалашу — хозяину сообщение (GDD §6.3.3).
      await intruderService.onRouteStart(db, slime, target, minutesToMs(plan.activity.totalMinutes * fx.stepMultiplier * slow), stepAt);
      return { activity, firstStepAt: dueAt };
    });
  }

  /** Шаг на соседнюю клетку в направлении dir. */
  async function startStep(slimeId, dir, { q, r }) {
    return startMove(slimeId, hex.neighbor(q, r, dir), { dir });
  }

  /** Остановиться на текущей клетке. */
  async function stop(slimeId) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime || !slime.activity || slime.activity.type !== 'move') return false;
      await events.cancelEvent(db, slime.activity_event_id);
      await players.updateSlimeState(db, slimeId, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
      return true;
    });
  }

  /**
   * Обработчик события «шаг» (вызывается планировщиком внутри транзакции события).
   * Идемпотентен: событие, которое больше не является текущим занятием слайма, игнорируется.
   * @returns {'done'|'cancelled'}
   */
  async function handleStepEvent(db, event) {
    const slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true });
    if (!slime || String(slime.activity_event_id) !== String(event.id) || slime.activity?.type !== 'move') {
      return 'cancelled';
    }
    const fx = worldSim.effectsAt(clock.now());
    // Разлив: шаг по затопленной пойме вдвое дольше и утомляет вдвое сильнее.
    const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(db), fx.flooded);
    const { factor: slow, load } = await items.stepFactorOf(db, slime.id); // перегруз и обувь (GDD §3.13)
    const result = advanceMove(slime.activity, terrainAt, fx.stepMultiplier * slow);
    // Ходьба утомляет (техдизайн слоя 2, §3.1); летом и в жару — сильнее (слой 6).
    const stepTerrain = terrainAt(result.position.q, result.position.r);
    await players.updateSlimeNeeds(db, slime.id, {
      fatigue: needs.fatigueAfter(slime.fatigue, 'move', stepMinutes(stepTerrain) * fx.fatigueMultiplier)
    });
    // «Странствие» растёт от шагов и увеличивает грузоподъёмность (слой 7c).
    await practice(db, slime, 'travel', { manual: !isAuto(slime), now: clock.now() });
    // Обувь для дороги (хитиновые черевички) изнашивается на каждом шаге (GDD §3.13.1).
    const shoes = equipment.itemsWornBy(await items.listEquipped(db, slime.id), { move: true });
    await items.wearItems(db, shoes.map((i) => i.id), WEAR_PER_USE);
    // Хомяк в самоиграйке (GDD §3.5.7): с перегрузом на каждом шаге может уронить стопку.
    if (slime.autoplay_since && slime.temperament === 'hamster' && load.over && random() < TEMPERAMENTS.hamster.dropChance) {
      const loose = (await items.listInventory(db, slime.id)).filter((i) => !i.equipped_slot && i.type_key !== 'book');
      const lost = loose[Math.floor(random() * loose.length)];
      if (lost) {
        await db.query('DELETE FROM items WHERE id = $1', [lost.id]);
        await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.dropped', params: { item: lost.type_key, quantity: Number(lost.quantity) } });
      }
    }

    if (result.arrived) {
      await players.updateSlimeState(db, slime.id, {
        q: result.position.q, r: result.position.r, activity: null, activityEventId: null
      });
      const owner = await players.getSlimeOwner(db, slime.id);
      const cell = await world.getCellInfo(db, result.position.q, result.position.r);
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: 'move.arrived',
        params: { q: result.position.q, r: result.position.r, territoryId: cell?.territory_id || null }
      });
      // Турист в самоиграйке (GDD §3.5.7): на новом месте — сувенир (хлам с подписью места).
      if (slime.autoplay_since && slime.temperament === 'tourist' && random() < TEMPERAMENTS.tourist.souvenirChance) {
        const item = JUNK.tourist[Math.floor(random() * JUNK.tourist.length)];
        await items.addToInventory(db, slime.id, { typeKey: item, quantity: 1, quality: 1 });
        await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'autoplay.souvenir', params: { item, q: result.position.q, r: result.position.r } });
      }
      // В АФК — не сообщать о каждом приходе, а думать дальше.
      if (isAuto(slime)) { // АФК и самоиграйка — без сообщения, думать дальше
        await scheduleThink(db, slime.id, clock.now());
        return 'done';
      }
      await events.enqueueMessage(db, {
        chatId: owner.user_id,
        payload: {
          key: 'move.arrived', slimeId: slime.id,
          params: { name: slime.name, ...coords.params(result.position) },
          localized: { territory: { ru: cell?.territory_ru, en: cell?.territory_en } },
          keys: { terrain: `terrain.${cell?.terrain}` },
          mapOf: Number(slime.id),  // прикрепить карту окрестности (GDD §15.5)
          mapScreen: true           // выбранный слайм — сразу экран карты со стрелками, идти дальше (GDD §15.5)
        }
      });
      return 'done';
    }

    const stepAt = clock.now();
    const dueAt = new Date(stepAt.getTime() + result.nextStepMs);
    const nextEventId = await events.scheduleEvent(db, {
      type: STEP_EVENT, dueAt, payload: { slimeId: slime.id }
    });
    await players.updateSlimeState(db, slime.id, {
      q: result.position.q, r: result.position.r,
      activity: { ...result.activity, step_at: stepAt.toISOString(), next_at: dueAt.toISOString() }, activityEventId: nextEventId
    });
    return 'done';
  }

  return { startMove, startStep, stop, handleStepEvent, STEP_EVENT };
}

module.exports = { createMovementService, MovementError, STEP_EVENT };
