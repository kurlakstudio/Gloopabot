'use strict';

// ПК: бой слайма со слаймом (GDD §6.3; техдизайн слоя 8, §4). Нападение — на слайма другого рода
// на той же клетке, вне стартовой зоны. Раунды — как в бою с монстром; у каждой стороны свой
// ход: вручную (30 секунд, иначе блок) или в АФК (сильнее прошлого хода соперника либо бегство
// по реакции). Проигравший гибнет и отдаёт победителю 30 % переносимых ресурсов и монет.
// Нападение там, где владелец запретил ПК, — преступление: метка «преступник» на 3 дня.
// Сбежавший из боя минуту под защитой: не нападает и не атакуем (GDD §6.3.1).

const { isAuto } = require('../sim/autoplay');
const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const world = require('../repositories/world');
const land = require('../repositories/land');
const realm = require('../repositories/realm');
const needs = require('../sim/needs');
const pvp = require('../sim/pvp');
const combatSim = require('../sim/combat');
const equipment = require('../sim/equipment');
const gathering = require('../sim/gathering');
const behaviorSim = require('../sim/behavior');
const { practice } = require('./practice');
const partyService = require('./partyService');
const warService = require('./warService');
const { peaceAt } = require('./realmPeace');
const { minutesToMs } = require('../sim/time');
const { COMBAT } = require('../constants/monsters');
const { AFK } = require('../constants/afk');
const { ITEM_TYPES } = require('../constants/items');

const TURN_EVENT = 'pvp.turn';
const DAY = 24 * 60 * 60 * 1000;

class PvpError extends Error {
  constructor(code, params = {}) {
    super(code);
    this.code = code; // not_found | same_house | not_here | starter_zone | busy | dead | not_fighting | chosen | fled_self | fled_target
    this.params = params; // для текста отказа: seconds, name
  }
}

/** Защита после бегства: отказ, если нападающий или жертва недавно сбежали из ПК. */
function checkFleeProtection(a, b, now) {
  const self = pvp.fleeProtectionLeft(a.fled_until, now);
  if (self) throw new PvpError('fled_self', { seconds: self });
  const target = pvp.fleeProtectionLeft(b.fled_until, now);
  if (target) throw new PvpError('fled_target', { seconds: target, name: b.name });
}

function createPvpService({ database, clock, activity, combat, rng = null }) {
  const random = () => (rng ? rng.next() : Math.random());

  function vitals(slime, now) {
    const max = needs.maxStats(slime.food_slots, now);
    return {
      max,
      hp: needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping: slime.activity?.type === 'sleep' }),
      stamina: needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now, sleeping: slime.activity?.type === 'sleep' })
    };
  }

  async function isOutlaw(db, slimeId, now) {
    const { rows } = await db.query('SELECT 1 FROM outlaws WHERE slime_id = $1 AND until > $2', [slimeId, now]);
    return rows.length > 0;
  }

  /** Срок раунда: если хоть одна сторона играет вручную — 30 секунд, иначе игровая минута. */
  function turnMs(a, b) {
    return a.afk && b.afk ? minutesToMs(AFK.roundMinutes) : COMBAT.manualTurnSeconds * 1000;
  }

  async function scheduleTurn(db, fight, a, b) {
    await events.cancelEvent(db, fight.turn_event_id);
    const id = await events.scheduleEvent(db, {
      type: TURN_EVENT, dueAt: new Date(clock.now().getTime() + turnMs(a, b)), payload: { fightId: Number(fight.id) }
    });
    await db.query('UPDATE pvp_fights SET turn_event_id = $2 WHERE id = $1', [fight.id, id]);
  }

  /**
   * Снимок боя для сообщения стороне side ('a' | 'b'). themHouse — имя рода соперника, у рода
   * без имени — null («безфамильный» подставит вид на языке игрока; GDD §6.3.1).
   */
  async function snapshot(db, fight, a, b, side, outcome = null) {
    const other = side === 'a' ? b : a;
    const house = await realm.getHouse(db, other.house_id);
    return {
      fightId: Number(fight.id), side, round: fight.round, outcome: outcome || fight.outcome || null,
      me: side === 'a' ? a.name : b.name, them: other.name, themHouse: house?.name || null,
      myHp: Math.max(0, Math.round(Number(fight[`${side}_hp`]))), myMax: Math.round(Number(fight[`${side}_max`])),
      theirHp: Math.max(0, Math.round(Number(fight[`${side === 'a' ? 'b' : 'a'}_hp`]))),
      theirMax: Math.round(Number(fight[`${side === 'a' ? 'b' : 'a'}_max`])),
      last: fight.last, crime: fight.crime,
      myAction: fight[`${side}_action`] || null,
      // Что победитель забрал у проигравшего — только в итоге боя (GDD §6.3.1).
      ...(fight.loot ? { loot: fight.loot } : {})
    };
  }

  /** Сколько секунд осталось до конца раунда (срок события хода); нет события — null. */
  async function secondsLeft(db, fight) {
    if (!fight.turn_event_id) return null;
    const { rows: [ev] } = await db.query("SELECT due_at FROM scheduled_events WHERE id = $1 AND status = 'pending'", [fight.turn_event_id]);
    if (!ev) return null;
    return Math.max(0, Math.ceil((new Date(ev.due_at).getTime() - clock.now().getTime()) / 1000));
  }

  /** Сообщение стороне боя (только если она играет вручную или бой кончился). */
  async function tell(db, slime, fight, a, b, side, key, outcome = null) {
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.enqueueMessage(db, {
      chatId: owner.user_id, kind: 'pvp',
      payload: { key, slimeId: slime.id, params: { name: slime.name }, pvp: await snapshot(db, fight, a, b, side, outcome) }
    });
  }

  /**
   * Напасть на слайма на своей клетке.
   * @returns {{ fight, view }} вид для нападающего
   */
  async function attack(attackerId, victimId) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const [x, y] = [attackerId, victimId].sort((m, n) => m - n);
      await players.getSlime(db, x, { forUpdate: true });
      await players.getSlime(db, y, { forUpdate: true });
      const a = await players.getSlime(db, attackerId);
      let b = await players.getSlime(db, victimId);
      if (!a || !b) throw new PvpError('not_found');
      checkFleeProtection(a, b, now);
      // Охранник отряда жертвы на той же клетке принимает бой вместо неё (слой 9b).
      const guard = a.q === b.q && a.r === b.r ? await partyService.interceptor(db, b, a.house_id) : null;
      if (guard) {
        await players.getSlime(db, guard.id, { forUpdate: true });
        await practice(db, guard, 'guarding', { manual: !guard.afk, now });
        b = guard;
      }
      if (a.house_id === b.house_id) throw new PvpError('same_house');
      if (a.q !== b.q || a.r !== b.r) throw new PvpError('not_here');
      if (a.state === 'dead' || b.state === 'dead') throw new PvpError('dead');
      checkFleeProtection(a, b, now); // охранник вместо жертвы — тоже не из только что сбежавших
      const cell = await world.getCellInfo(db, a.q, a.r);
      if (cell.is_starter_zone) throw new PvpError('starter_zone');
      if (await (await peaceAt(db, a))(b.house_id)) throw new PvpError('own_country'); // GDD §6.3.1
      if (a.activity && a.activity.type !== 'move') throw new PvpError('busy');
      if (['fight', 'pvp', 'dead'].includes(b.activity?.type)) throw new PvpError('busy');

      // Прервать занятия обеих сторон (взятое на них — вернуть).
      if (a.activity) await activity.interrupt(db, a);
      if (b.activity) await activity.interrupt(db, b);

      const t = cell.territory_id ? await land.getTerritory(db, cell.territory_id) : null;
      // На войне бой между сторонами — не преступление (слой 9b).
      const crime = Boolean(t?.pk_forbidden) && !(await isOutlaw(db, b.id, now)) && !(await warService.atWar(db, a.house_id, b.house_id));
      if (crime) {
        const already = await isOutlaw(db, a.id, now); // продление метки — не новость
        await db.query(
          `INSERT INTO outlaws (slime_id, until) VALUES ($1, $2)
           ON CONFLICT (slime_id) DO UPDATE SET until = GREATEST(outlaws.until, EXCLUDED.until)`,
          [a.id, new Date(now.getTime() + pvp.OUTLAW_DAYS * DAY)]
        );
        if (!already) await require('./worldFeedService').onOutlaw(db, a, t); // летопись: новый преступник
      }
      const va = vitals(a, now);
      const vb = vitals(b, now);
      const { rows: [fight] } = await db.query(
        `INSERT INTO pvp_fights (a_slime_id, b_slime_id, a_hp, b_hp, a_max, b_max, a_stamina, b_stamina, crime, started_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
        [a.id, b.id, va.hp, vb.hp, va.max.hp, vb.max.hp, va.stamina, vb.stamina, crime, now]
      );
      const act = (other) => ({ type: 'pvp', fightId: Number(fight.id), opponent: other.name, started_at: now.toISOString() });
      await players.updateSlimeState(db, a.id, { q: a.q, r: a.r, activity: act(b), activityEventId: null });
      await players.updateSlimeState(db, b.id, { q: b.q, r: b.r, activity: act(a), activityEventId: null });
      await scheduleTurn(db, fight, a, b);
      for (const [s, type] of [[a, 'pvp.attacked'], [b, 'pvp.was_attacked']]) {
        const owner = await players.getSlimeOwner(db, s.id);
        await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: s.id, type, params: { with: (s === a ? b : a).name, withId: (s === a ? b : a).id } });
      }
      await tell(db, b, fight, a, b, 'b', b.afk ? 'pvp.attacked_afk' : 'pvp.attacked');
      return { fight, view: await snapshot(db, fight, a, b, 'a') };
    });
  }

  /** Ход АФК-стороны: бегство по реакции «напали», иначе — сильнее прошлого хода соперника. */
  function afkMove(slime, fight, side) {
    const reaction = behaviorSim.normalizeBehavior(slime.behavior).reactions.attacked?.action || 'fight';
    if (reaction === 'flee') return 'flee';
    const theirs = fight.last?.[side === 'a' ? 'bAction' : 'aAction'];
    return pvp.autoAction(theirs);
  }

  /** Разыграть раунд (обе стороны выбрали или вышел срок). */
  async function playRound(db, fight) {
    const now = clock.now();
    const a = await players.getSlime(db, fight.a_slime_id, { forUpdate: true });
    const b = await players.getSlime(db, fight.b_slime_id, { forUpdate: true });
    const moveOf = (s, side) => fight[`${side}_action`] || (s.afk ? afkMove(s, fight, side) : 'block');
    const sideOf = async (s, side) => {
      const bonus = equipment.combatBonuses(await items.listEquipped(db, s.id));
      const action = moveOf(s, side);
      const skill = action === 'flee' ? null : await items.getSkill(db, s.id, action);
      return { action, practice: skill ? skill.practice : 0, weaponBonus: bonus.damage[action] || 0, armor: bonus.armor, stamina: Number(fight[`${side}_stamina`]) };
    };
    const sa = await sideOf(a, 'a');
    const sb = await sideOf(b, 'b');
    const r = pvp.resolvePvpRound(sa, sb);
    // Бегство: удалось — бой кончается без потерь.
    // Навык «Бегство» (GDD §3.12.3): шанс от практики, растёт от каждой попытки — удачной и нет.
    const fleeOf = async (s, act) => {
      if (act !== 'flee') return false;
      const skill = await items.getSkill(db, s.id, 'flee');
      const ok = combatSim.tryFlee({ next: random }, skill.practice);
      await practice(db, s, 'flee', { success: ok, manual: !s.afk, now });
      return ok;
    };
    const aFled = await fleeOf(a, r.aAction);
    const bFled = await fleeOf(b, r.bAction);
    const fled = aFled ? a : bFled ? b : null;
    const next = {
      a_hp: Number(fight.a_hp) - r.toA, b_hp: Number(fight.b_hp) - r.toB,
      a_stamina: Math.max(0, Number(fight.a_stamina) - r.aSpent), b_stamina: Math.max(0, Number(fight.b_stamina) - r.bSpent)
    };
    const last = { aAction: r.aAction, bAction: r.bAction, toA: r.toA, toB: r.toB };
    for (const [s, act] of [[a, r.aAction], [b, r.bAction]]) {
      if (act !== 'flee') await practice(db, s, act, { manual: !s.afk, now });
      await practice(db, s, 'tactics', { manual: !s.afk, now });
    }
    let outcome = null;
    if (fled && next.a_hp > 0 && next.b_hp > 0) outcome = 'fled';
    else if (next.b_hp <= 0 && next.a_hp > 0) outcome = 'a_won';
    else if (next.a_hp <= 0 && next.b_hp > 0) outcome = 'b_won';
    else if (next.a_hp <= 0 && next.b_hp <= 0) outcome = next.a_hp >= next.b_hp ? 'a_won' : 'b_won';
    else if (fight.round >= COMBAT.maxRounds) outcome = 'draw';

    const { rows: [updated] } = await db.query(
      `UPDATE pvp_fights SET a_hp = $2, b_hp = $3, a_stamina = $4, b_stamina = $5, a_action = NULL, b_action = NULL,
              round = round + 1, last = $6, status = $7, outcome = $8, ended_at = $9 WHERE id = $1 RETURNING *`,
      [fight.id, next.a_hp, next.b_hp, next.a_stamina, next.b_stamina, JSON.stringify(last),
        outcome ? 'done' : 'active', outcome, outcome ? now : null]
    );
    if (!outcome) {
      await scheduleTurn(db, updated, a, b);
      if (!a.afk) await tell(db, a, updated, a, b, 'a', 'pvp.round');
      if (!b.afk) await tell(db, b, updated, a, b, 'b', 'pvp.round');
      return updated;
    }
    // Сбежавший — минуту под защитой (GDD §6.3.1).
    if (outcome === 'fled') {
      await db.query('UPDATE slimes SET fled_until = $2 WHERE id = $1', [fled.id, new Date(now.getTime() + pvp.FLEE_PROTECTION_SECONDS * 1000)]);
    }
    await finishFight(db, updated, a, b, outcome, now);
    return updated;
  }

  /** Итог: погибший теряет 30 % груза победителю; оба выходят из боя. */
  async function finishFight(db, fight, a, b, outcome, now) {
    await events.cancelEvent(db, fight.turn_event_id);
    const winner = outcome === 'a_won' ? a : outcome === 'b_won' ? b : null;
    const loser = outcome === 'a_won' ? b : outcome === 'b_won' ? a : null;
    for (const [s, side] of [[a, 'a'], [b, 'b']]) {
      if (s === loser) continue;
      await players.updateSlimeNeeds(db, s.id, {
        hp: Math.max(1, Number(fight[`${side}_hp`])), hp_at: now, stamina: Number(fight[`${side}_stamina`]), stamina_at: now
      });
      await players.updateSlimeState(db, s.id, { q: s.q, r: s.r, activity: null, activityEventId: null });
    }
    let loot = [];
    if (loser) {
      loot = await takeLoot(db, loser, winner);
      fight.loot = loot; // в снимок итога: сообщения обеим сторонам и ответ на последний ход
      await combat.die(db, { ...loser, activity_event_id: null }, { now, monster: null, killer: winner.name });
      const wOwner = await players.getSlimeOwner(db, winner.id);
      await events.addJournalEntry(db, { houseId: wOwner.house_id, slimeId: winner.id, type: 'pvp.kill', params: { victim: loser.name, victimId: loser.id, loot } });
    }
    for (const [s, side] of [[a, 'a'], [b, 'b']]) {
      const key = !winner ? `pvp.end_${outcome}` : s === winner ? 'pvp.end_won' : 'pvp.end_lost';
      await tell(db, s, fight, a, b, side, key, outcome);
      // АФК и самоиграйка после боя — думать дальше (без этого самоиграйка замирала навсегда).
      if (isAuto(s) && s !== loser) await events.scheduleEvent(db, { type: 'slime.think', dueAt: now, payload: { slimeId: s.id } });
    }
  }

  /** 30 % переносимых ресурсов проигравшего — победителю (что влезет в сумку). Казну ПК не трогает (GDD §4.4.1, §4.4.4). */
  async function takeLoot(db, loser, winner) {
    const inv = await items.listInventory(db, loser.id);
    const winInv = await items.listInventory(db, winner.id);
    const limits = await items.inventoryLimits(db, winner.id);
    const loot = [];
    for (const it of inv) {
      const kind = ITEM_TYPES[it.type_key]?.kind;
      if (kind !== 'resource') continue;
      let q = Math.floor(it.quantity * pvp.LOOT_SHARE);
      while (q > 0 && gathering.inventoryFits(winInv, it.type_key, q, limits)) q -= 1;
      if (q <= 0) continue;
      const parts = await items.takeFromInventory(db, loser.id, it.type_key, q);
      for (const p of parts || []) await items.addToInventory(db, winner.id, { typeKey: it.type_key, quantity: p.quantity, quality: p.quality, rarity: p.rarity });
      winInv.push({ type_key: it.type_key, quantity: q });
      loot.push({ item: it.type_key, quantity: q });
    }
    return loot;
  }

  /** Ход вручную. Обе стороны выбрали (или соперник в АФК) — раунд разыгрывается сразу. */
  async function choose(slimeId, action) {
    return database.transaction(async (db) => {
      const s = await players.getSlime(db, slimeId);
      if (s?.activity?.type !== 'pvp') throw new PvpError('not_fighting');
      const { rows: [fight] } = await db.query("SELECT * FROM pvp_fights WHERE id = $1 AND status = 'active' FOR UPDATE", [s.activity.fightId]);
      if (!fight) throw new PvpError('not_fighting');
      const side = fight.a_slime_id === s.id ? 'a' : 'b';
      if (fight[`${side}_action`]) throw new PvpError('chosen');
      await db.query(`UPDATE pvp_fights SET ${side}_action = $2 WHERE id = $1`, [fight.id, action]);
      const other = await players.getSlime(db, side === 'a' ? fight.b_slime_id : fight.a_slime_id);
      const ready = fight[`${side === 'a' ? 'b' : 'a'}_action`] || other.afk;
      if (!ready) {
        const [a, b] = side === 'a' ? [s, other] : [other, s];
        const view = { ...(await snapshot(db, { ...fight, [`${side}_action`]: action }, a, b, side)), secondsLeft: await secondsLeft(db, fight) };
        return { waiting: true, side, view };
      }
      const after = await playRound(db, { ...fight, [`${side}_action`]: action });
      const a = await players.getSlime(db, after.a_slime_id);
      const b = await players.getSlime(db, after.b_slime_id);
      return { waiting: false, side, view: await snapshot(db, after, a, b, side) };
    });
  }

  /** Срок раунда вышел (worker): кто не выбрал — блок, АФК — по своей тактике. */
  async function handleTurnEvent(db, event) {
    const { rows: [fight] } = await db.query("SELECT * FROM pvp_fights WHERE id = $1 AND status = 'active' FOR UPDATE", [event.payload.fightId]);
    if (!fight || String(fight.turn_event_id) !== String(event.id)) return 'stale';
    await playRound(db, fight);
    return 'done';
  }

  /** Текущий бой слайма для экрана. */
  async function view(slimeId) {
    const s = await players.getSlime(database, slimeId);
    if (s?.activity?.type !== 'pvp') return null;
    const { rows: [fight] } = await database.query('SELECT * FROM pvp_fights WHERE id = $1', [s.activity.fightId]);
    const a = await players.getSlime(database, fight.a_slime_id);
    const b = await players.getSlime(database, fight.b_slime_id);
    const snap = await snapshot(database, fight, a, b, fight.a_slime_id === s.id ? 'a' : 'b');
    if (fight.status === 'active') snap.secondsLeft = await secondsLeft(database, fight);
    return snap;
  }

  // Правило — в landService (сайт зовёт его напрямую); здесь — для кнопки p:pk бота.
  const setPkForbidden = (db, slime, territoryId, on) => require('./landService').setPkForbidden(db, slime, territoryId, on);

  return { attack, choose, view, handleTurnEvent, isOutlaw: (slimeId, now) => isOutlaw(database, slimeId, now), setPkForbidden, TURN_EVENT };
}

module.exports = { createPvpService, PvpError, TURN_EVENT };
