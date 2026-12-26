'use strict';

// Перемещение слаймов: команды игрока и обработка события «шаг» (техдизайн слоя 1, §3).

const coords = require('../sim/coords');
const hex = require('../sim/hex');
const { planMove, advanceMove } = require('../sim/movement');
const world = require('../repositories/world');
const roadsRepo = require('../repositories/roads');
const { roadFactor } = require('../sim/roads');
const players = require('../repositories/players');
const events = require('../repositories/events');
const needs = require('../sim/needs');
const bedSim = require('../sim/bed');
const { stepMinutes } = require('../sim/terrain');
const worldSim = require('../sim/world');
const items = require('../repositories/items');
const equipment = require('../sim/equipment');
const { isAuto } = require('../sim/autoplay');
const { TEMPERAMENTS, JUNK } = require('../constants/autoplay');
const { practice } = require('./practice');
const partyService = require('./partyService');
const { scheduleThink } = require('./afkService');
const intruderService = require('./intruderService');
const bedService = require('./bedService');
const gearService = require('./gearService');
const { BED } = require('../constants/afk');
const { minutesToMs } = require('../sim/time');

const STEP_EVENT = 'slime.step';

class MovementError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // no_path | busy_other | not_found | already_moving | exhausted | dead | no_bed | too_far
  }
}

function createMovementService({ database, clock, random = Math.random }) {
  /** Начать путь к клетке target. Прерывает текущий путь. */
  /** Пойти к цели. Командир отряда ведёт за собой участников со своей клетки (слой 9b). */
  /** bed — дошёл и сразу спит (GDD §3.5.8): {} — в своём убежище, { guestOf } — гостем в постройке рода. */
  async function startMove(slimeId, target, { dir = null, follower = false, bed = null } = {}) {
    const res = await moveOne(slimeId, target, { dir, bed });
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

  async function moveOne(slimeId, target, { dir = null, bed = null } = {}) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new MovementError('not_found');
      if (slime.state === 'dead') throw new MovementError('dead');
      if (slime.activity && slime.activity.type !== 'move') throw new MovementError('busy_other');
      // Последние силы (GDD §3.5.8): на усталости 100 — недалеко и вдвое медленнее. В постель — до
      // 6 клеток всегда; просто идти — 6 клеток на всё время до сна и только по приказу игрока.
      const weary = needs.isExhausted(slime.fatigue);
      const strength = bed ? BED.lastStrengthCells : bedSim.strengthLeft(slime.fatigue);
      if (weary && !bed && (isAuto(slime) || strength < 1)) throw new MovementError('exhausted');
      // Повторное нажатие той же цели не должно сбрасывать таймер текущего шага.
      const current = slime.activity?.target;
      if (current && current.q === target.q && current.r === target.r) {
        if (!bed || slime.activity.bed) throw new MovementError('already_moving');
        // Уже идёт туда — только ляжет спать, когда дойдёт.
        const activity = { ...slime.activity, bed };
        await db.query('UPDATE slimes SET activity = $2 WHERE id = $1', [slime.id, JSON.stringify(activity)]);
        return { activity, firstStepAt: new Date(activity.next_at) };
      }

      // Сезон: затопленные поймы непроходимы, шаг быстрее или медленнее (GDD §3.11).
      const fx = worldSim.effectsAt(clock.now());
      const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(db), fx.flooded);
      // Перегруз (GDD §3.13.2) — шаг вдвое дольше; черевички (§3.13.1) — быстрее.
      const slow = (await items.stepFactorOf(db, slime.id)).factor * (weary ? BED.lastStrengthStep : 1);
      const plan = planMove({ q: slime.q, r: slime.r }, target, terrainAt, fx.stepMultiplier * slow, await roadsRepo.activeRoads(db));
      if (!plan) throw new MovementError('no_path');
      if (weary && plan.activity.path.length > strength) throw new MovementError('too_far');

      await events.cancelEvent(db, slime.activity_event_id);
      const stepAt = clock.now();
      const dueAt = new Date(stepAt.getTime() + plan.firstStepMs);
      const eventId = await events.scheduleEvent(db, {
        type: STEP_EVENT, dueAt, payload: { slimeId }
      });
      // dir — шаг стрелкой (на экране «Шаг на запад»); next_at — когда слайм будет в следующей клетке;
      // step_at — когда этот шаг начался (анимация хода на сайте).
      const activity = { ...plan.activity, dir, ...(bed ? { bed } : {}), ...(weary ? { weary } : {}), step_at: stepAt.toISOString(), next_at: dueAt.toISOString() };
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

  /**
   * «Идти и спать» (GDD §3.5.8): where — home (своё убежище), near (ближайшее место у рода, гостем) или work (рабочее место, §3.14.8).
   * Уже на месте — засыпает сразу. @returns {{ sleeping: boolean }}
   */
  async function goToBed(slimeId, where) {
    const slime = await players.getSlime(database, slimeId);
    if (!slime) throw new MovementError('not_found');
    if (slime.state === 'dead') throw new MovementError('dead');
    const to = (await bedService.bedOptions(database, slime, clock.now())).find((b) => b.where === where);
    if (!to) throw new MovementError('no_bed');
    const bed = where === 'near' ? { guestOf: to.buildingId } : {};
    if (to.steps > 0) {
      await startMove(slimeId, { q: to.q, r: to.r }, { bed });
      return { sleeping: false };
    }
    await stop(slimeId);
    await database.transaction(async (db) => {
      const s = await players.getSlime(db, slimeId, { forUpdate: true });
      if (s.activity) throw new MovementError('busy_other');
      if (Number(s.fatigue) > 0) await bedService.beginSleep(db, s, clock.now(), bed);
    });
    return { sleeping: true };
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
    const { factor, load } = await items.stepFactorOf(db, slime.id); // перегруз и обувь (GDD §3.13)
    const slow = factor * (slime.activity.weary ? BED.lastStrengthStep : 1); // последние силы (GDD §3.5.8)
    // Дороги клетки, куда слайм пришёл: и пройденный шаг, и следующий (GDD §3.9.10).
    const roads = await roadsRepo.activeRoadsAt(db, slime.activity.path[slime.activity.step]);
    const result = advanceMove(slime.activity, terrainAt, fx.stepMultiplier * slow, roads);
    // Ходьба утомляет (техдизайн слоя 2, §3.1); летом и в жару — сильнее (слой 6).
    const stepTerrain = terrainAt(result.position.q, result.position.r);
    if (slime.activity.weary) {
      // Прогулка на последних силах: каждая клетка — +1 сверх 100, так считается их запас (GDD §3.5.8).
      if (!slime.activity.bed) {
        slime.fatigue = Number(slime.fatigue) + 1;
        await players.updateSlimeNeeds(db, slime.id, { fatigue: slime.fatigue });
      }
    } else {
      slime.fatigue = needs.fatigueAfter(slime.fatigue, 'move', stepMinutes(stepTerrain) * roadFactor(roads, slime, result.position) * fx.fatigueMultiplier);
      await players.updateSlimeNeeds(db, slime.id, { fatigue: slime.fatigue });
    }
    // «Странствие» растёт от шагов и увеличивает грузоподъёмность (слой 7c).
    await practice(db, slime, 'travel', { manual: !isAuto(slime), now: clock.now() });
    // Обувь для дороги (хитиновые черевички) изнашивается на каждом шаге (GDD §3.13.1).
    const shoes = equipment.itemsWornBy(await items.listEquipped(db, slime.id), { move: true });
    await gearService.wear(db, slime, shoes);
    // Хомяк в самоиграйке (GDD §3.5.7): с перегрузом на каждом шаге может уронить стопку.
    if (slime.autoplay_since && !slime.hold && slime.temperament === 'hamster' && load.over && random() < TEMPERAMENTS.hamster.dropChance) {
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
      // При простое в АФК — нет: сумка нужна сценариям.
      if (slime.autoplay_since && !slime.afk && !slime.hold && slime.temperament === 'tourist' && random() < TEMPERAMENTS.tourist.souvenirChance) {
        const item = JUNK.tourist[Math.floor(random() * JUNK.tourist.length)];
        await items.addToInventory(db, slime.id, { typeKey: item, quantity: 1, quality: 1 });
        await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'autoplay.souvenir', params: { item, q: result.position.q, r: result.position.r } });
      }
      // Шёл в постель (GDD §3.5.8) — засыпает; места не осталось — где стоит, игроку причина.
      if (slime.activity.bed) {
        const at = { ...slime, q: result.position.q, r: result.position.r, activity: null };
        const { shelter } = await bedService.beginSleep(db, at, clock.now(), slime.activity.bed);
        if (!shelter && !isAuto(slime)) {
          await events.enqueueMessage(db, { chatId: owner.user_id, payload: { key: 'bed.no_room', slimeId: slime.id, params: { name: slime.name } } });
        }
        return 'done';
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
          joke: { key: 'move.arrived_jokes', i: Math.floor(random() * 1e6) },
          mapOf: Number(slime.id),  // прикрепить карту окрестности (GDD §15.5)
          mapScreen: true           // выбранный слайм — сразу экран карты со стрелками, идти дальше (GDD §15.5)
        }
      });
      await bedService.noteWeary(db, slime.id, clock.now());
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

  return { startMove, startStep, goToBed, stop, handleStepEvent, STEP_EVENT };
}

module.exports = { createMovementService, MovementError, STEP_EVENT };
