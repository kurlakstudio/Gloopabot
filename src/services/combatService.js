'use strict';

// Охота и бой с монстрами, гибель и воскрешение (GDD §3.3, §3.12; техдизайн слоя 2, §8–§9).
//
// Охота начинается с поиска зверя — занятия `hunt_search` (событие `slime.hunt_search`, GDD §3.6.1);
// в конце поиска — встреча с боссом, бой со зверем или «зверя не нашли».
// Бой — занятие `fight`, раунды идут по кнопкам игрока. У каждого раунда есть таймаут
// (событие `slime.fight_turn`, 30 реальных секунд): игрок не выбрал — за него «Защита».
// Поражение — занятие `dead` и событие `slime.revive` через 30 игровых минут.

const { RUINS } = require('../constants/ruins');
const { GAME } = require('../constants/world');
const players = require('../repositories/players');
const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const events = require('../repositories/events');
const world = require('../repositories/world');
const needs = require('../sim/needs');
const combat = require('../sim/combat');
const equipment = require('../sim/equipment');
const skills = require('../sim/skills');
const gathering = require('../sim/gathering');
const worldSim = require('../sim/world');
const coords = require('../sim/coords');
const reserves = require('../repositories/reserves');
const worldService = require('./worldService');
const houseService = require('./houseService');
const { createRng } = require('../sim/rng');
const { minutesToMs } = require('../sim/time');
const { MONSTERS, COMBAT, DEATH, BOSS_ENCOUNTER, HUNT_SEARCH } = require('../constants/monsters');
const { AFK } = require('../constants/afk');
const behaviorSim = require('../sim/behavior');
const { scheduleThink } = require('./afkService');
const gearService = require('./gearService');
const { isAuto } = require('../sim/autoplay');
const bedService = require('./bedService');
const { TEMPERAMENTS } = require('../constants/autoplay');
const worldFeed = require('./worldFeedService');
const { ITEM_TYPES } = require('../constants/items');

const TURN_EVENT = 'slime.fight_turn';
const REVIVE_EVENT = 'slime.revive';
const SEARCH_EVENT = 'slime.hunt_search';

class CombatError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // not_found | dead | busy | exhausted | no_monsters | not_fighting | no_boss | not_here | not_searching
  }
}

function createCombatService({ database, clock, rng = null }) {
  const rngFor = () => rng || createRng((clock.now().getTime() ^ Math.floor(Math.random() * 1e9)) >>> 0);

  function vitals(slime, now) {
    const max = needs.maxStats(slime.food_slots, now);
    return {
      max,
      hp: needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping: slime.activity?.type === 'sleep' }),
      stamina: needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now, sleeping: slime.activity?.type === 'sleep' })
    };
  }

  /** Таймер хода: вручную — 30 реальных секунд на выбор; в АФК — раунд в игровую минуту. */
  function turnDelayMs(afk) {
    return afk ? minutesToMs(AFK.roundMinutes) : COMBAT.manualTurnSeconds * 1000;
  }

  async function scheduleTurn(db, slimeId, afk = false) {
    const dueAt = new Date(clock.now().getTime() + turnDelayMs(afk));
    return events.scheduleEvent(db, { type: TURN_EVENT, dueAt, payload: { slimeId } });
  }

  /**
   * Начать охоту (GDD §3.6.1). Исход решается сразу (resolveSearch): дичь нашлась (или босс) —
   * бой начинается немедленно; дичи нет — поиск на HUNT_SEARCH.minutes игровых минут (при дефиците
   * дольше), в конце — «не нашли». Вручную нашёл — одно сообщение боя (как раньше по окончании поиска).
   * @param {{afk?:boolean, tactic?:string}} opts afk — бой ведёт тактика, раунд в игровую минуту
   * @returns {{found:true, activity, hp, hpMax, bossMet?, sneaked?}|{found:false, activity, minutes}}
   */
  async function startHunt(slimeId, { afk = false, tactic = 'block' } = {}) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new CombatError('not_found');
      if (slime.state === 'dead') throw new CombatError('dead');
      if (slime.activity && slime.activity.type !== 'move') throw new CombatError('busy');
      if (needs.isExhausted(slime.fatigue)) throw new CombatError('exhausted');
      const cell = await world.getCellInfo(db, slime.q, slime.r);
      const pool = combat.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, now });
      if (!pool.length) throw new CombatError('no_monsters');
      const game = cell.territory_id ? await reserves.lockReserve(db, cell.territory_id, GAME.resource) : null;
      const minutes = HUNT_SEARCH.minutes * worldSim.scarcity(game).time
        * needs.durationMultiplier(slime.food_slots, now) * worldSim.effectsAt(now).gatherMultiplier;
      if (slime.activity?.type === 'move') await events.cancelEvent(db, slime.activity_event_id);
      const searching = { ...slime, activity: { type: 'hunt_search', afk, tactic, minutes } };
      const r = await resolveSearch(db, searching, now);
      if (!r.noGame) {
        if (!afk) await announceSearch(db, searching, r);
        return { found: true, ...r };
      }
      // Дичи точно нет — ищет зря положенное время; итог «не нашли» — в конце (handleSearchEvent).
      const dueAt = new Date(now.getTime() + minutesToMs(minutes));
      const eventId = await events.scheduleEvent(db, { type: SEARCH_EVENT, dueAt, payload: { slimeId: slime.id } });
      const activity = { type: 'hunt_search', afk, tactic, minutes, miss: r.noGame, ...(r.sneaked ? { sneaked: r.sneaked } : {}), started_at: now.toISOString() };
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity, activityEventId: eventId });
      return { found: false, activity, minutes };
    });
  }

  /** Исход поиска, решённый при старте: «не нашли» (+ прокрался мимо босса). Занятие снимается. */
  async function settleMiss(db, slime) {
    await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
    return { noGame: slime.activity.miss, ...(slime.activity.sneaked ? { sneaked: slime.activity.sneaked } : {}) };
  }

  /** Начать бой (в транзакции): с монстром или с боссом территории. */
  async function beginFight(db, slime, { monster, monsterHp, monsterMax = null, bossId = null, afk, tactic, now }) {
    const v = vitals(slime, now);
    await players.updateSlimeNeeds(db, slime.id, { hp: v.hp, hp_at: now, stamina: v.stamina, stamina_at: now });
    const eventId = await scheduleTurn(db, slime.id, afk);
    const activity = {
      type: 'fight', monster, monster_hp: monsterHp, ...(bossId ? { monster_max: monsterMax, raid_boss_id: Number(bossId) } : {}),
      round: 1, last: null, afk, tactic, started_at: now.toISOString(), turn_until: new Date(now.getTime() + turnDelayMs(afk)).toISOString()
    };
    await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity, activityEventId: eventId });
    return { activity, hp: v.hp, hpMax: v.max.hp, stamina: v.stamina, staminaMax: v.max.stamina };
  }

  /**
   * Конец поиска зверя (в транзакции, слайм заблокирован, занятие — hunt_search). Усталость за
   * поиск — как у работы. Порядок: живой босс → встреча (или прокрался — «Скрытность»);
   * дичь выбита / дефицит → «не нашли»; иначе — бой со зверем.
   * @returns {{activity, hp, hpMax, bossMet?, sneaked?}|{noGame:'depleted'|'no_game_found', sneaked?}}
   */
  async function resolveSearch(db, slime, now) {
    const { afk, tactic, minutes } = slime.activity;
    const fatigue = needs.fatigueAfter(slime.fatigue, 'work', minutes * worldSim.effectsAt(now).fatigueMultiplier);
    await players.updateSlimeNeeds(db, slime.id, { fatigue });
    slime = { ...slime, fatigue };
    const cell = await world.getCellInfo(db, slime.q, slime.r);

    // Босс на территории (рейд-босс, страж руин): шанс наткнуться на него; прокрался — растёт
    // «Скрытность». В АФК — только если слайм уже бился с боссом (освоенный рейд, GDD §3.6.1).
    const bosses = cell.territory_id ? await reserves.listAliveBosses(db, cell.territory_id) : [];
    let sneaked = null;
    if (bosses.length) {
      const boss = bosses[0];
      const stealth = await items.getSkill(db, slime.id, BOSS_ENCOUNTER.skill);
      const chance = Math.max(BOSS_ENCOUNTER.minChance, BOSS_ENCOUNTER.chance - stealth.practice * BOSS_ENCOUNTER.perPractice);
      const veteran = !afk || (await db.query('SELECT 1 FROM raid_damage WHERE slime_id = $1 LIMIT 1', [slime.id])).rows.length > 0;
      if (rngFor().next() < chance && veteran) {
        const started = await beginFight(db, slime, {
          monster: boss.boss_key, monsterHp: boss.hp, monsterMax: boss.max_hp, bossId: boss.id, afk, tactic, now
        });
        await journal(db, slime, 'hunt.boss_met', { monster: boss.boss_key });
        return { ...started, bossMet: true };
      }
      await addPractice(db, slime, BOSS_ENCOUNTER.skill, true, now, !afk);
      sneaked = boss.boss_key;
    }

    // Дичь — запас территории: выбита — зверя нет; мало — чаще не найти (GDD §3.6.1).
    const pool = combat.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, now });
    const game = cell.territory_id ? await reserves.lockReserve(db, cell.territory_id, GAME.resource) : null;
    const scarce = worldSim.scarcity(game);
    const noGame = game && game.amount <= 0 ? 'depleted'
      : !pool.length || (scarce.fail && rngFor().next() < scarce.fail * 2) ? 'no_game_found' : null;
    if (noGame) {
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
      await journal(db, slime, 'hunt.miss', { reason: noGame, ...(sneaked ? { sneaked } : {}) });
      return { noGame, ...(sneaked ? { sneaked } : {}) };
    }
    // Задира в самоиграйке (GDD §3.5.7): вместо зверя — пень.
    const stumpy = slime.autoplay_since && slime.temperament === 'brawler' && rngFor().next() < TEMPERAMENTS.brawler.stumpChance;
    const monster = stumpy ? 'stump' : combat.pickMonster(rngFor(), pool, cell.pollution);
    if (stumpy) await journal(db, slime, 'autoplay.stump', {});
    const started = await beginFight(db, slime, { monster, monsterHp: MONSTERS[monster].hp, afk, tactic, now });
    return { ...started, ...(sneaked ? { sneaked } : {}) };
  }

  /**
   * Бой без поиска (самоиграйка, GDD §3.5.7): Задира с пнём, храп Сони будит зверя клетки.
   * @returns {{activity, hp, hpMax}}
   */
  async function startDirectFight(slimeId, monster, { afk = true, tactic = 'block' } = {}) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime || slime.state === 'dead') throw new CombatError('dead');
      if (slime.activity && !['move', 'sleep'].includes(slime.activity.type)) throw new CombatError('busy');
      if (slime.activity) await events.cancelEvent(db, slime.activity_event_id);
      return beginFight(db, slime, { monster, monsterHp: MONSTERS[monster].hp, afk, tactic, now });
    });
  }

  /** Закончить поиск сейчас (тесты; то же, что событие, без сообщений). */
  async function finishSearch(slimeId) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (slime?.activity?.type !== 'hunt_search') throw new CombatError('not_searching');
      await events.cancelEvent(db, slime.activity_event_id);
      return slime.activity.miss ? settleMiss(db, slime) : resolveSearch(db, slime, clock.now());
    });
  }

  /**
   * Событие «поиск окончен» (worker). Вручную — одно сообщение: нашёл (бой с кнопками ходов,
   * 30 с на ход — с этого сообщения), наткнулся на босса или не нашёл (кнопка «Искать снова»).
   * В АФК сообщений нет: не нашёл — обычный круг (думать снова), в счёт «побед» шага не идёт.
   */
  async function handleSearchEvent(db, event) {
    const now = clock.now();
    const slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true });
    if (!slime || String(slime.activity_event_id) !== String(event.id) || slime.activity?.type !== 'hunt_search') return 'cancelled';
    const afk = slime.activity.afk;
    const r = slime.activity.miss ? await settleMiss(db, slime) : await resolveSearch(db, slime, now);
    if (afk) {
      if (r.noGame) {
        const st = slime.afk_state;
        if (st?.started > 0) await players.setAfkState(db, slime.id, { ...st, started: st.started - 1 });
        if (isAuto(slime)) await scheduleThink(db, slime.id, now);
      }
      return 'done';
    }
    await announceSearch(db, slime, r);
    return 'done';
  }

  /** Сообщение игроку об исходе поиска: нашёл (бой с кнопками ходов), босс или «не нашёл». */
  async function announceSearch(db, slime, r) {
    const owner = await players.getSlimeOwner(db, slime.id);
    const sneakKeys = r.sneaked ? { boss: `monster.${r.sneaked}` } : {};
    if (r.noGame) {
      await events.enqueueMessage(db, {
        chatId: owner.user_id,
        payload: {
          key: r.sneaked ? 'hunt.miss_sneaked' : 'hunt.miss', slimeId: slime.id, params: { name: slime.name },
          joke: { key: 'journal.hunt_miss', i: Math.floor(Math.random() * 1e6) },
          keys: { reason: `hunt.reason_${r.noGame}`, ...sneakKeys },
          buttons: [{ key: 'hunt.btn_again', data: 'a:hunt' }]
        }
      });
      return;
    }
    const monster = r.activity.monster;
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      kind: 'fight',
      payload: {
        key: r.bossMet ? 'hunt.found_boss' : r.sneaked ? 'hunt.found_sneaked' : 'hunt.found', slimeId: slime.id,
        params: { name: slime.name }, keys: { monster: `monster.${monster}`, ...sneakKeys },
        fight: { outcome: 'start', activity: r.activity, monster, hp: r.hp, hpMax: r.hpMax, stamina: r.stamina, staminaMax: r.staminaMax }
      }
    });
  }

  /**
   * Вступить в бой с рейд-боссом своей территории (GDD §3.6.1; техдизайн слоя 6, §2).
   * Здоровье босса общее (raid_bosses); бой — обычные раунды, урон копится в raid_damage.
   * afk — бой ведёт тактика, раунд в игровую минуту (указ «🐉 Боссы», GDD §3.15.3); иначе — вручную.
   */
  async function startRaid(slimeId, bossId, { afk = false, tactic = 'block' } = {}) {
    return database.transaction(async (db) => {
      const now = clock.now();
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new CombatError('not_found');
      if (slime.state === 'dead') throw new CombatError('dead');
      if (slime.activity && slime.activity.type !== 'move') throw new CombatError('busy');
      if (needs.isExhausted(slime.fatigue)) throw new CombatError('exhausted');
      const cell = await world.getCellInfo(db, slime.q, slime.r);
      const boss = await reserves.getBoss(db, bossId);
      if (!boss || boss.defeated_at) throw new CombatError('no_boss');
      if (boss.territory_id !== cell.territory_id) throw new CombatError('not_here');
      if (slime.activity?.type === 'move') await events.cancelEvent(db, slime.activity_event_id);

      const v = vitals(slime, now);
      await players.updateSlimeNeeds(db, slime.id, { hp: v.hp, hp_at: now, stamina: v.stamina, stamina_at: now });
      const eventId = await scheduleTurn(db, slime.id, afk);
      const activity = {
        type: 'fight', monster: boss.boss_key, monster_hp: boss.hp, monster_max: boss.max_hp, raid_boss_id: Number(boss.id),
        round: 1, last: null, afk, tactic,
        started_at: now.toISOString(), turn_until: new Date(now.getTime() + turnDelayMs(afk)).toISOString()
      };
      await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity, activityEventId: eventId });
      return { activity, hp: v.hp, hpMax: v.max.hp, stamina: v.stamina, staminaMax: v.max.stamina };
    });
  }

  async function addPractice(db, slime, skill, success, now, manual = true) {
    const before = await items.getSkill(db, slime.id, skill);
    const after = skills.applyAction(before, { success, manual, now, multiplier: houseService.restMultiplier(slime, now) });
    await items.saveSkill(db, slime.id, skill, after, now);
    await worldFeed.onSkillProgress(db, slime, skill, before, after); // первым в мире на вехе — в летопись
    if (after.justMastered) {
      await worldFeed.onSkillMastered(db, slime, skill);
      // Отдельным сообщением: строку в экране боя стирает следующий раунд.
      const owner = await players.getSlimeOwner(db, slime.id);
      await events.enqueueMessage(db, { chatId: owner.user_id, payload: { key: 'skill.mastered', slimeId: slime.id, params: { name: slime.name }, keys: { skill: `skill.${skill}` } } });
      await require('./tutorialService').complete(db, { userId: owner.user_id, step: 'master', now }); // путь новичка (GDD §9.2)
    }
    return after;
  }

  /**
   * Сыграть раунд (в транзакции db). action: melee | ranged | block | flee.
   * @returns {{outcome:'continue'|'win'|'fled'|'dead', activity?, round?, loot?, hp, hpMax, mastered: string[]}}
   */
  async function playRound(db, slime, action) {
    const now = clock.now();
    const act = slime.activity;
    const m = MONSTERS[act.monster];
    const r = rngFor();
    const v = vitals(slime, now);
    const equipped = await items.listEquipped(db, slime.id);
    const bonus = equipment.combatBonuses(equipped);
    const mastered = [];
    let hp = v.hp;
    let stamina = v.stamina;
    let monsterHp = act.monster_hp;
    let round;

    if (action === 'flee') {
      // Навык «Бегство»: шанс от практики, растёт от каждой попытки — удачной и нет (GDD §3.12.3).
      const fleeSkill = await items.getSkill(db, slime.id, 'flee');
      const fled = combat.tryFlee(r, fleeSkill.practice);
      const fleeAfter = await addPractice(db, slime, 'flee', fled, now, !act.afk);
      if (fleeAfter.justMastered) mastered.push('flee');
      if (fled) {
        await finishFight(db, slime, { hp, stamina, now, rounds: act.round });
        await journal(db, slime, 'fight.fled', { monster: act.monster });
        return { outcome: 'fled', hp, hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered };
      }
      // Неудачное бегство — пропуск раунда: монстр бьёт без ответа.
      const dmg = m.damage > 0 ? Math.max(1, Math.round(m.damage - bonus.armor)) : 0; // пень не бьёт
      hp -= dmg;
      round = { slimeAction: 'flee', monsterAction: combat.monsterAction(r, act.monster), damageToMonster: 0, damageToSlime: dmg };
    } else {
      const skill = await items.getSkill(db, slime.id, action);
      const res = combat.resolveRound({
        slime: { action, practice: skill.practice, weaponBonus: bonus.damage[action] || 0, armor: bonus.armor, stamina },
        monster: { key: act.monster, action: combat.monsterAction(r, act.monster) }
      });
      round = res;
      monsterHp -= res.damageToMonster;
      hp -= res.damageToSlime;
      stamina = Math.max(0, stamina - res.staminaSpent);
      const after = await addPractice(db, slime, res.slimeAction, true, now, !act.afk);
      if (after.justMastered) mastered.push(res.slimeAction);
    }

    // Рейд: урон — по общему здоровью босса; его могли добить другие (слой 6).
    if (act.raid_boss_id) {
      const boss = await reserves.hitBoss(db, act.raid_boss_id, slime.id, Math.max(0, Math.round(round.damageToMonster)));
      if (!boss || boss.hp <= 0) {
        let loot = [];
        if (boss?.resource === RUINS.resource) {
          // Страж руин (слой 9d-2): лут руин по доле урона.
          loot = (await require('./ruinsService').defeat(db, boss, now)).get(Number(slime.id)) || [];
        } else {
          const got = boss ? await worldService.defeatBoss(db, boss, now) : new Map();
          const mine = got.get(Number(slime.id)) || 0;
          const res = (boss || await reserves.getBoss(db, act.raid_boss_id)).resource;
          loot = mine ? [{ typeKey: worldSim.raidRewardItem(res, act.monster), quantity: mine }] : [];
        }
        await finishFight(db, slime, { hp: Math.max(1, hp), stamina, now, rounds: act.round });
        return { outcome: boss ? 'win' : 'raid_over', round, loot, hp: Math.max(1, hp), hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered };
      }
      monsterHp = boss.hp;
    }

    if (monsterHp <= 0) {
      const taken = await takeLoot(db, slime, combat.rollLoot(r, act.monster), r);
      // Победа забирает единицу дичи; кончилась — просыпается босс (GDD §3.6.1).
      const huntCell = await world.getCellInfo(db, slime.q, slime.r);
      const wild = m.where.terrains.length > 0; // пень — не дичь
      const gameLeft = wild ? await worldService.takeFromReserve(db, huntCell, GAME.resource, 1, now, { killed: act.monster }) : { depleted: false };
      if (gameLeft.depleted) {
        const o = await players.getSlimeOwner(db, slime.id);
        await events.enqueueMessage(db, { chatId: o.user_id, payload: {
          key: gameLeft.boss ? 'hunt.depleted' : 'hunt.depleted_plain', slimeId: slime.id, params: { name: slime.name },
          ...(gameLeft.boss ? { keys: { boss: `monster.${gameLeft.boss.boss_key}` } } : {})
        } });
        if (gameLeft.boss) {
          await events.addJournalEntry(db, {
            houseId: o.house_id, slimeId: slime.id, type: 'world.depleted', params: { resource: GAME.resource, boss: gameLeft.boss.boss_key }
          });
        }
      }
      const hunt = await addPractice(db, slime, 'hunting', true, now, !act.afk);
      if (hunt.justMastered) mastered.push('hunting');
      await finishFight(db, slime, { hp: Math.max(1, hp), stamina, now, rounds: act.round });
      const owner = await players.getSlimeOwner(db, slime.id);
      await events.addJournalEntry(db, {
        houseId: owner.house_id, slimeId: slime.id, type: 'fight.win', params: { monster: act.monster, loot: taken }
      });
      await worldFeed.onMonsterKilled(db, slime, act.monster); // первая в мире победа над видом — в летопись
      return { outcome: 'win', round, loot: taken, hp: Math.max(1, hp), hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered };
    }

    if (hp <= 0) {
      const penalty = await die(db, slime, { now, monster: act.monster });
      return { outcome: 'dead', round, hp: 0, hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered, ...penalty };
    }

    if (act.round >= (m.maxRounds || COMBAT.maxRounds)) { // пень — 10 раундов, «по очкам»
      // Затянувшийся бой: монстр уходит, слайм остаётся с тем, что есть.
      const loot = m.drawLoot ? await takeLoot(db, slime, combat.rollLoot(r, act.monster, m.drawLoot), r) : [];
      await finishFight(db, slime, { hp, stamina, now, rounds: act.round });
      await journal(db, slime, 'fight.fled', { monster: act.monster, ...(loot.length ? { loot } : {}) });
      return { outcome: 'fled', round, loot, hp, hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered };
    }

    await events.cancelEvent(db, slime.activity_event_id);
    const eventId = await scheduleTurn(db, slime.id, act.afk);
    const next = {
      ...act, monster_hp: monsterHp, round: act.round + 1, last: round,
      turn_until: new Date(now.getTime() + turnDelayMs(act.afk)).toISOString()
    };
    await players.updateSlimeNeeds(db, slime.id, { hp, hp_at: now, stamina, stamina_at: now });
    await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: next, activityEventId: eventId });
    return { outcome: 'continue', activity: next, round, hp, hpMax: v.max.hp, stamina, staminaMax: v.max.stamina, mastered };
  }

  /** Добыча боя — в сумку, сколько влезет; монеты — в казну. @returns {{ typeKey, quantity }[]} что взял */
  async function takeLoot(db, slime, loot, r) {
    const inv = await items.listInventory(db, slime.id);
    const limits = await items.inventoryLimits(db, slime.id);
    const taken = [];
    for (const l of loot) {
      let q = l.quantity;
      // Монеты — сразу в казну рода (GDD §4.4.1): место в сумке им не нужно.
      while (q > 0 && !treasury.isCoin(l.typeKey) && gathering.inventoryFits(inv, l.typeKey, q, limits)) q -= 1;
      if (q > 0) {
        // Лут — природный ресурс: качество по единице (GDD §3.13.3); монеты — без качества.
        const parts = gathering.hasNaturalQuality(l.typeKey) ? gathering.rollNaturalQuality(r, q) : [{ quality: 3, quantity: q }];
        for (const p of parts) await items.addToInventory(db, slime.id, { typeKey: l.typeKey, quantity: p.quantity, quality: p.quality });
        inv.push({ type_key: l.typeKey, quantity: q });
        taken.push({ typeKey: l.typeKey, quantity: q });
      }
    }
    return taken;
  }

  async function journal(db, slime, type, params) {
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type, params });
  }

  async function finishFight(db, slime, { hp, stamina, now, rounds }) {
    await events.cancelEvent(db, slime.activity_event_id);
    const worn = equipment.itemsWornBy(await items.listEquipped(db, slime.id), { combat: true });
    await gearService.wear(db, slime, worn);
    await players.updateSlimeNeeds(db, slime.id, {
      hp, hp_at: now, stamina, stamina_at: now,
      fatigue: needs.fatigueAfter(slime.fatigue, 'fight', rounds * COMBAT.minutesPerRound * worldSim.effectsAt(now).fatigueMultiplier)
    });
    await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
    if (isAuto(slime)) await scheduleThink(db, slime.id, now);
    else await bedService.noteWeary(db, slime.id, now);
  }

  /** Гибель: штраф и воскрешение через 30 игровых минут (GDD §3.3). */
  /** Текст гибели в АФК: с потерями и износом — или «ничего не потеряно». */
  function deathKey(r) {
    const lost = r.lost?.length;
    const worn = r.worn?.length;
    return lost && worn ? 'fight.dead_afk_both' : lost ? 'fight.dead_afk_lost' : worn ? 'fight.dead_afk_worn' : 'fight.dead_afk';
  }

  async function die(db, slime, { now, monster, killer = null, reviveAt: reviveAtOverride = null }) {
    await events.cancelEvent(db, slime.activity_event_id);
    const lost = await items.loseResourcesShare(db, slime.id, DEATH.lostResourcesShare,
      (k) => ITEM_TYPES[k]?.kind === 'resource');
    const worn = await items.wearEquippedShare(db, slime.id, DEATH.gearWearShare, (it) => equipment.fullDurability(it.type_key, it.quality));
    const reviveAt = reviveAtOverride || new Date(now.getTime() + minutesToMs(DEATH.reviveMinutes));
    const eventId = await events.scheduleEvent(db, { type: REVIVE_EVENT, dueAt: reviveAt, payload: { slimeId: slime.id } });
    await players.updateSlimeNeeds(db, slime.id, { hp: 0, hp_at: now, state: 'dead', revive_at: reviveAt });
    await players.updateSlimeState(db, slime.id, {
      q: slime.q, r: slime.r, activity: { type: 'dead', monster, revive_at: reviveAt.toISOString() }, activityEventId: eventId
    });
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'death', params: { monster, lost, worn, ...(killer ? { killer } : {}) } });
    return { lost, worn };
  }

  /** Ход игрока (кнопка в бою). */
  async function act(slimeId, action) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new CombatError('not_found');
      if (slime.activity?.type !== 'fight') throw new CombatError('not_fighting');
      // Игрок сам сделал ход в бою АФК/самоиграйки — дальше бой его: 30 с на ход, без тактики.
      if (slime.activity.afk && !isAuto(slime)) slime.activity = { ...slime.activity, afk: false };
      const result = await playRound(db, slime, action);
      return { ...result, monster: slime.activity.monster };
    });
  }

  /**
   * Раунд по таймеру (worker). В АФК — ход по тактике (и бегство по реакции «мало здоровья»);
   * вручную — игрок не выбрал за 30 с, значит «Защита», результат — сообщением.
   */
  async function handleTurnEvent(db, event) {
    const slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true });
    if (!slime || String(slime.activity_event_id) !== String(event.id) || slime.activity?.type !== 'fight') return 'cancelled';
    const monster = slime.activity.monster;
    if (slime.activity.afk) {
      const now = clock.now();
      const v = vitals(slime, now);
      const reactions = behaviorSim.normalizeBehavior(slime.behavior).reactions;
      const flee = reactions.hpLow.threshold > 0 && (v.hp / v.max.hp) * 100 < reactions.hpLow.threshold;
      // Трусливый охотник (GDD §3.5.7): первый раунд — плевок, дальше — бежать, пока не выйдет.
      const coward = slime.activity.tactic === 'coward';
      const action = flee || (coward && slime.activity.round > 1) ? 'flee'
        : coward ? 'ranged' : behaviorSim.tacticAction(slime.activity.tactic, MONSTERS[monster].habit, COMBAT.beats);
      const result = await playRound(db, slime, action);
      if (coward && result.outcome === 'fled') await journal(db, slime, 'autoplay.fled', { monster });
      if (result.outcome === 'dead') {
        const owner = await players.getSlimeOwner(db, slime.id);
        await events.enqueueMessage(db, {
          chatId: owner.user_id,
          payload: {
            key: deathKey(result), slimeId: slime.id, params: { name: slime.name },
            joke: { key: 'journal.death', i: Math.floor(Math.random() * 1e6) },
            keys: { monster: `monster.${monster}` }, lists: { lost: result.lost || [], worn: result.worn || [] }
          }
        });
      }
      return 'done';
    }
    const result = await playRound(db, slime, 'block');
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      kind: 'fight',
      payload: { key: 'fight.timeout', slimeId: slime.id, params: { name: slime.name }, fight: { ...result, monster } }
    });
    return 'done';
  }

  /**
   * Воскрешение (worker), половина здоровья: в клетке действующего убежища слайма, без него —
   * в случайной клетке стартовой зоны (GDD §3.3, решение владельца 2026-12-14).
   */
  async function handleReviveEvent(db, event) {
    const now = clock.now();
    const slime = await players.getSlime(db, event.payload.slimeId, { forUpdate: true });
    if (!slime || String(slime.activity_event_id) !== String(event.id) || slime.state !== 'dead') return 'cancelled';
    const shelter = await houseService.activeShelter(db, slime.id, now);
    const spawn = shelter ? { q: Number(shelter.q), r: Number(shelter.r) } : await world.getRandomSpawnCell(db);
    const max = needs.maxStats(slime.food_slots, now);
    await players.updateSlimeNeeds(db, slime.id, {
      state: 'alive', revive_at: null, hp: max.hp * DEATH.reviveHpShare, hp_at: now
    });
    await players.updateSlimeState(db, slime.id, { q: spawn.q, r: spawn.r, activity: null, activityEventId: null });
    const owner = await players.getSlimeOwner(db, slime.id);
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'revive' });
    await events.enqueueMessage(db, {
      chatId: owner.user_id,
      payload: {
        key: shelter ? 'fight.revived_shelter' : 'fight.revived',
        slimeId: slime.id,
        params: { name: slime.name, ...(shelter ? coords.params(spawn) : {}) },
        ...(shelter ? { keys: { kind: `building.${shelter.kind}` } } : {}),
        joke: { key: 'journal.revive', i: Math.floor(Math.random() * 1e6) }
      }
    });
    if (isAuto(slime)) await scheduleThink(db, slime.id, now);
    return 'done';
  }

  return { startHunt, finishSearch, startDirectFight, startRaid, act, die, handleTurnEvent, handleReviveEvent, handleSearchEvent, TURN_EVENT, REVIVE_EVENT, SEARCH_EVENT };
}

module.exports = { createCombatService, CombatError, TURN_EVENT, REVIVE_EVENT, SEARCH_EVENT };
