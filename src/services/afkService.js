'use strict';

// АФК-режим (GDD §3.4–3.5; техдизайн слоя 3). Событие `slime.think`: слайм решает, что делать,
// и решение исполняют готовые сервисы. Здесь же — включение АФК и правка поведения.

const knowledgeService = require('./knowledgeService');
const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const world = require('../repositories/world');
const behaviorSim = require('../sim/behavior');
const needs = require('../sim/needs');
const inspirationSim = require('../sim/inspiration');
const gathering = require('../sim/gathering');
const worldSim = require('../sim/world');
const worldService = require('./worldService');
const landService = require('./landService');
const houseService = require('./houseService');
const marketService = require('./marketService');
const questService = require('./questService');
const warService = require('./warService');
const land = require('../repositories/land');
const hex = require('../sim/hex');
const { FOODS, ITEM_TYPES } = require('../constants/items');
const { GATHERABLES } = require('../constants/gathering');
const { SEASONS, GAME } = require('../constants/world');
const reserves = require('../repositories/reserves');
const { minutesToMs } = require('../sim/time');
const autoplaySim = require('../sim/autoplay');
const { AUTOPLAY } = require('../constants/autoplay');
const { isPassable } = require('../sim/terrain');
const { AFK, PRESETS, HP_THRESHOLDS, STOP_HP_CHOICES, BAD_FOOD } = require('../constants/afk');

const THINK_EVENT = 'slime.think';
const AUTOPLAY_TICK = 'slime.autoplay_tick'; // поиск простаивающих — самоиграйка (GDD §3.5.7)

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

/** Состояние сценария с последней отправленной заметкой { sig, at } (без неё — как было). */
function withNote(state, lastNote) {
  const rest = { ...(state || {}) };
  delete rest.last_note;
  delete rest.last_note_at;
  delete rest.last_note_worked;
  if (lastNote?.sig) {
    rest.last_note = lastNote.sig;
    rest.last_note_at = lastNote.at;
    if (lastNote.worked) rest.last_note_worked = true;
  }
  return Object.keys(rest).length ? rest : null;
}

/**
 * Слать ли заметку (баг 2026-12-08: спам «запас истощён» при сценарии «идти → … → истощено»):
 * та же заметка — не чаще AFK.noteRepeatHours, что бы слайм ни делал между кругами; другая —
 * сразу. «Здоровье на исходе» — каждый раз после настоящей работы (в нём мини-сводка).
 */
function shouldNotify(note, prev, now, didWork) {
  const sig = noteSig(note);
  if (sig !== prev?.sig) return true;
  if (note.key === 'afk.stopped_hp') return didWork;
  return !prev.at || now.getTime() - new Date(prev.at).getTime() >= AFK.noteRepeatHours * 3600 * 1000;
}

/** Активно ли вдохновение слайма (техдизайн слоя 5). */
const inspirationActive = (slime, now) => inspirationSim.isActive(slime, now);

/** Убежище слайма, если действует (цель «Идти: к убежищу»). */
async function shelterCell(db, slime, now) {
  const s = await houseService.shelterOf(db, slime.id);
  if (!s || s.status !== 'active' || (s.paid_until && new Date(s.paid_until) <= now)) return null;
  return { q: s.q, r: s.r };
}

/** Ближайший свой склад рода. */
async function nearestStorage(db, slime) {
  const { rows } = await db.query("SELECT q, r FROM buildings WHERE house_id = $1 AND kind = 'storage' AND status = 'active'", [slime.house_id]);
  rows.sort((a, b) => hex.distance(a, slime) - hex.distance(b, slime));
  return rows[0] || null;
}

/**
 * Клетки-цели шагов «Идти» всех сценариев: ключ «сценарий:номер шага». Нужны и АФК, и карте
 * биома (маршруты АФК рода, GDD §15.5).
 */
async function resolveGoTargets(db, behavior, afkState, slime, now = new Date()) {
  const targets = {};
  for (const sc of behavior.scenarios) {
    for (let i = 0; i < (sc.steps || []).length; i++) {
      const step = sc.steps[i];
      if (step.type !== 'go') continue;
      const key = `${sc.id}:${i}`;
      if (step.target.kind === 'starter') targets[key] = await world.getSpawnCell(db);
      else if (step.target.kind === 'territory') targets[key] = await world.getTerritoryCenterCell(db, step.target.id);
      else if (step.target.kind === 'shelter') targets[key] = await shelterCell(db, slime, now);
      else if (step.target.kind === 'storage') targets[key] = await nearestStorage(db, slime);
      else if (step.target.kind === 'building') {
        const { rows } = await db.query("SELECT q, r FROM buildings WHERE id = $1 AND status NOT IN ('ruined', 'cancelled')", [step.target.id]);
        targets[key] = rows[0] || null;
      } else if (step.target.kind === 'waypoint') {
        const { rows } = await db.query('SELECT q, r FROM slime_waypoints WHERE id = $1 AND house_id = $2', [step.target.id, slime.house_id]);
        targets[key] = rows[0] || null;
      } else if (step.target.kind === 'origin') {
        // «Туда, где сценарий начался»: точка старта текущего прохода, иначе — текущая клетка.
        targets[key] = (afkState?.scenario_id === sc.id && afkState.origin) || { q: slime.q, r: slime.r };
      }
    }
  }
  return targets;
}

function createAfkService({ database, clock, movement, activity, combat }) {
  const masteredSet = (skills) => new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill));

  const resolveTargets = (db, behavior, afkState, slime) => resolveGoTargets(db, behavior, afkState, slime, clock.now());

  /** Что на клетке слайма для логистики: свой склад на территории, рынок, стройка. */
  async function hereInfo(db, slime) {
    const out = { storage: null, market: null, site: null };
    const st = await houseService.storageHere(db, slime);
    if (st) {
      const counts = {};
      for (const i of await houseService.listStorage(db, st.id)) counts[i.type_key] = (counts[i.type_key] || 0) + i.quantity;
      out.storage = { id: st.id, counts };
    }
    // На клетке может быть несколько построек (кварталы ратуши, шалаш, стройка улучшения).
    for (const b of await land.buildingsAt(db, slime.q, slime.r)) {
      if (b.status === 'site' && !out.site) {
        out.site = { id: Number(b.id), hasStock: Object.values(await land.siteStock(db, b.id)).some((n) => n > 0) };
      }
      if (b.status !== 'active') continue;
      if (b.kind === 'quest_board') out.board ||= { id: Number(b.id) };
      if (b.kind === 'library' && b.state?.target) out.library ||= { id: Number(b.id) };
      if (b.kind === 'town_hall' && !b.upgrade_of && !b.quarter_of) out.hall ||= { id: Number(b.id) };
      if (b.kind === 'market' && !out.market) {
        out.market = { id: Number(b.id), money: (await marketService.account(db, b.id, slime.house_id)).length > 0 };
      }
    }
    const war = await warService.siegeWarAt(db, slime);
    if (war && await warService.targetManor(db, war)) out.siege = { warId: Number(war.id) };
    return out;
  }

  /** Мгновенные шаги логистики (слой 7c) — в своей транзакции. */
  async function logistics(slime, a, now) {
    return database.transaction(async (db) => {
      const s = await players.getSlime(db, slime.id, { forUpdate: true });
      if (a.type === 'store') {
        for (const it of await items.listInventory(db, s.id)) {
          if (a.resource === 'all' ? FOODS[it.type_key] : it.type_key !== a.resource) continue;
          await houseService.putToStorage(db, s, it.id, it.quantity);
        }
      } else if (a.type === 'fetch') {
        const st = await houseService.storageHere(db, s);
        let need = a.n - ((await items.countByType(db, s.id))[a.resource] || 0);
        for (const it of (await houseService.listStorage(db, st.id)).filter((i) => i.type_key === a.resource)) {
          if (need <= 0) break;
          const q = Math.min(need, it.quantity);
          await houseService.takeFromStorage(db, s, it.id, q);
          need -= q;
        }
      } else if (a.type === 'sell') {
        const it = (await items.listInventory(db, s.id)).find((i) => i.type_key === a.resource);
        if (it) await marketService.listLot(db, s, { itemId: it.id, quantity: a.n, coin: a.coin, price: a.price, afk: true, now });
      } else if (a.type === 'collect') {
        await marketService.collect(db, s);
      } else if (a.type === 'quest') {
        // Взять (если квест освоен и свободен) и сдать (если выполнен). Не готово — не беда.
        const q = await questService.getQuest(db, a.questId);
        try {
          if (q?.status === 'open' && await questService.isMastered(db, s.id, q.id)) await questService.take(db, s, q.id, now);
          const fresh = await questService.getQuest(db, a.questId);
          if (fresh?.status === 'taken' && fresh.taker_slime_id === s.id) await questService.handIn(db, s, fresh.id, now);
        } catch (err) {
          if (!['not_complete', 'not_open', 'limit'].includes(err.code)) throw err;
        }
      } else if (a.type === 'deliver') {
        try {
          await landService.deliver(db, s, a.buildingId);
        } catch (err) {
          if (err.code !== 'nothing_needed') throw err; // снести нечего — шаг просто выполнен
        }
      }
    });
  }

  /** Ресурсы клетки, которых сейчас не добыть: не сезон или запас истощён (слой 6). */
  async function blockedResources(cell, now, slime) {
    const out = {};
    // Чужая закрытая земля или нечем платить пошлину — добывать нельзя ничего (слой 7).
    const access = await landService.gatherAccess(database, cell, slime);
    for (const resource of gathering.gatherablesAt(cell.terrain, { town: cell.is_town })) {
      if (access.blocker) { out[resource] = access.blocker; continue; }
      const reason = await worldService.gatherBlocker(database, cell, resource, now);
      if (reason) out[resource] = reason;
    }
    // Дичь выбита — охоты нет до победы над вожаком (иначе АФК искал бы по кругу впустую).
    const game = cell.territory_id ? (await reserves.listReserves(database, cell.territory_id)).find((x) => x.resource === GAME.resource) : null;
    if (game && game.amount <= 0) out[GAME.resource] = 'depleted';
    return out;
  }

  /**
   * Что слайм сделал в АФК с прошлой остановки «здоровье на исходе» (по журналу): убито монстров
   * и добыто (лут боёв + сбор). Отсчёт — с более позднего: прошлой остановки или включения АФК
   * (ручное до включения не считается; ручное действие выключает АФК). @returns {{ kills, loot }|null}
   */
  async function sinceLastHpStop(db, slimeId) {
    const { rows: [last] } = await db.query(
      `SELECT max(id) AS id FROM journal_entries
        WHERE slime_id = $1 AND (type = 'afk.on' OR (type = 'afk.note' AND params->>'key' = 'afk.stopped_hp'))`,
      [slimeId]
    );
    const { rows } = await db.query(
      "SELECT type, params FROM journal_entries WHERE slime_id = $1 AND id > $2 AND type IN ('fight.win', 'gather.success') ORDER BY id",
      [slimeId, last?.id || 0]
    );
    let kills = 0;
    const loot = new Map();
    const add = (k, n) => { if (k && n > 0) loot.set(k, (loot.get(k) || 0) + Number(n)); };
    for (const e of rows) {
      if (e.type === 'fight.win') {
        kills++;
        for (const l of e.params.loot || []) add(l.typeKey, l.quantity);
      } else add(e.params.resource, e.params.quantity);
    }
    if (!kills && !loot.size) return null;
    return { kills, loot: [...loot].map(([typeKey, quantity]) => ({ typeKey, quantity })) };
  }

  /** Запас складов рода по видам — только если какой-то сценарий спрашивает про склад. */
  async function stockOf(db, slime, behavior) {
    const uses = behavior.scenarios.some((s) => [...(s.refine?.start_if || []), ...(s.refine?.stop_if || [])].some((c) => c.field === 'stock_count'));
    if (!uses) return {};
    const { rows } = await db.query(
      `SELECT i.type_key, sum(i.quantity)::int AS n FROM items i JOIN buildings b ON b.id = i.container_id
        WHERE i.container_type = 'storage' AND b.house_id = $1 AND b.kind = 'storage' AND b.status IN ('active', 'neglected')
        GROUP BY i.type_key`,
      [slime.house_id]
    );
    return Object.fromEntries(rows.map((r) => [r.type_key, r.n]));
  }

  async function notifyOwner(db, slime, note) {
    const owner = await players.getSlimeOwner(db, slime.id);
    // Остановка по здоровью — с мини-сводкой: сколько убил и что добыл с прошлой такой (до записи).
    const summary = note.key === 'afk.stopped_hp' ? await sinceLastHpStop(db, slime.id) : null;
    await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'afk.note', params: note });
    const payload = { key: note.key, slimeId: slime.id, params: { name: slime.name, ...(note.params || {}) }, buttons: [{ key: 'afk.btn_open', data: 'm:afk' }, { key: 'slime.btn_open', data: 's:open' }] };
    if (note.params?.item) payload.keys = { item: `item.${note.params.item}` }; // название предмета — на языке игрока
    if (summary) {
      payload.key = summary.loot.length ? 'afk.stopped_hp_summary' : 'afk.stopped_hp_kills';
      payload.params.kills = summary.kills;
      payload.lists = { loot: summary.loot };
    }
    await events.enqueueMessage(db, { chatId: owner.user_id, payload });
  }

  /**
   * Подумать и начать следующее занятие. Вызывается обработчиком `slime.think`.
   * Не держит блокировку слайма: занятия запускают сервисы своими транзакциями.
   * @returns {string} что решено (для логов и тестов)
   */
  async function think(slimeId) {
    const now = clock.now();
    const slime = await players.getSlime(database, slimeId);
    if (slime && !slime.afk && slime.autoplay_since) return autoplayThink(slime, now); // самоиграйка (GDD §3.5.7)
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
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping: slime.activity?.type === 'sleep' });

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
      limits: await items.inventoryLimits(database, slime.id),
      here: await hereInfo(database, slime),
      shelter: await shelterCell(database, slime, clock.now()),
      stock: await stockOf(database, slime, behavior),
      now
    });

    // Повторы заметок — см. shouldNotify. Память о заметке живёт, пока слайм ходит кругами.
    const prevNote = slime.afk_state?.last_note
      ? { sig: slime.afk_state.last_note, at: slime.afk_state.last_note_at || null, worked: Boolean(slime.afk_state.last_note_worked) } : null;
    let lastNote = prevNote;
    if (decision.note && shouldNotify(decision.note, prevNote, now, prevNote?.worked)) {
      await notifyOwner(database, slime, decision.note);
      lastNote = { sig: noteSig(decision.note), at: now.toISOString(), worked: false };
    } else if (lastNote && !['wait', 'move', 'eat', 'sleep'].includes(decision.action.type)) {
      lastNote = { ...lastNote, worked: true }; // занялся делом после заметки
    }
    await players.setAfkState(database, slime.id, withNote(decision.state, lastNote));

    const a = decision.action;
    try {
      if (a.type === 'sleep') await activity.startSleep(slime.id);
      else if (a.type === 'gather') await activity.startGather(slime.id, a.resource);
      else if (a.type === 'craft') await activity.startCraft(slime.id, a.recipe);
      else if (a.type === 'move' && a.toShelter) {
        // Не дошёл до убежища (нет пути) — спать где стоит, а не стоять без сна.
        try {
          await movement.startMove(slime.id, a.to);
        } catch (err) {
          if (!err.code) throw err;
          await activity.startSleep(slime.id);
        }
      } else if (a.type === 'move') await movement.startMove(slime.id, a.to);
      else if (a.type === 'build') await activity.startBuild(slime.id, a.buildingId);
      else if (a.type === 'siege') await activity.startSiege(slime.id);
      else if (a.type === 'research') await activity.startResearch(slime.id);
      else if (a.type === 'city') await activity.startCityWork(slime.id, a.role);
      else if (['store', 'fetch', 'sell', 'collect', 'deliver', 'quest'].includes(a.type)) {
        await logistics(slime, a, now);
        await scheduleThink(database, slime.id, now); // мгновенно — сразу думать дальше
      }
      else if (a.type === 'hunt') await combat.startHunt(slime.id, { afk: true, tactic: a.tactic }); // поиск зверя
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
      let kept = prevNote;
      if (shouldNotify(note, prevNote, now, false)) {
        await notifyOwner(database, slime, note);
        kept = { sig: noteSig(note), at: now.toISOString() };
      }
      await players.setAfkState(database, slime.id, withNote(null, kept));
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AFK.idleRecheckMinutes)));
      return `failed:${err.code}`;
    }
    return a.type;
  }

  // ── Самоиграйка (GDD §3.5.7) ────────────────────────────────────────────────

  /**
   * Подумать в самоиграйке: решение по характеру (пока — «Обжора») и запуск дела. Без заметок и
   * мгновенных сообщений; не вышло начать — подумать позже.
   */
  async function autoplayThink(slime, now) {
    if (slime.state === 'dead' || slime.activity) return 'busy';
    if (!inspirationActive(slime, now)) {
      await players.setAutoplay(database, slime.id, null);
      return 'no_inspiration';
    }
    const state = slime.autoplay_state || {};
    const origin = state.origin || { q: slime.q, r: slime.r };
    const [cell, inventory, limits] = await Promise.all([
      world.getCellInfo(database, slime.q, slime.r), items.listInventory(database, slime.id), items.inventoryLimits(database, slime.id)
    ]);
    const counts = {};
    for (const i of inventory) counts[i.type_key] = (counts[i.type_key] || 0) + Number(i.quantity);
    const blocked = await blockedResources(cell, now, slime);
    const gatherHere = gathering.gatherablesAt(cell.terrain, { town: cell.is_town })
      .filter((r) => !blocked[r] && !gathering.inventoryFits(inventory, r, 1, limits));
    // Куда шагнуть: проходимо, не на чужую закрытую землю, не дальше радиуса от начала.
    const fx = worldSim.effectsAt(now);
    const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(database), fx.flooded);
    const steps = [];
    for (const n of hex.neighbors(slime.q, slime.r)) {
      const tr = terrainAt(n.q, n.r);
      if (!tr || !isPassable(tr) || hex.distance(n, origin) > AUTOPLAY.radius) continue;
      const c = await world.getCellInfo(database, n.q, n.r);
      if ((await landService.gatherAccess(database, c, slime)).blocker === 'land_closed') continue;
      steps.push(n);
    }
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until });
    const home = await shelterCell(database, slime, now);
    const shelter = home && hex.distance(home, slime) <= AFK.shelterMaxCells ? home : null;
    const decision = autoplaySim.decideGlutton({
      fatigue: Number(slime.fatigue), hpPct: (hp / max.hp) * 100, foodSlots: slime.food_slots, inventory, counts,
      gatherHere, steps, shelter, here: { q: slime.q, r: slime.r },
      reactions: behaviorSim.normalizeBehavior(slime.behavior).reactions,
      now, nextWanderAt: state.next_wander_at || null, rng: { next: Math.random }
    });
    if (decision.nextWanderAt || !state.origin) {
      await players.setAutoplay(database, slime.id, slime.autoplay_since, {
        origin, next_wander_at: (decision.nextWanderAt || state.next_wander_at || null)
      });
    }
    const a = decision.action;
    try {
      if (a.type === 'sleep') await activity.startSleep(slime.id);
      else if (a.type === 'gather') await activity.startGather(slime.id, a.resource);
      else if (a.type === 'craft') await activity.startCraft(slime.id, a.recipe);
      else if (a.type === 'eat') {
        await activity.eat(slime.id, a.itemId);
        await scheduleThink(database, slime.id, now);
      } else if (a.type === 'move') {
        try {
          await movement.startMove(slime.id, a.to);
          if (decision.wander) {
            await events.addJournalEntry(database, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.wander', params: { q: a.to.q, r: a.to.r } });
          }
        } catch (err) {
          if (!err.code || !a.toShelter) throw err;
          await activity.startSleep(slime.id); // до убежища не дойти — спать где стоит
        }
      } else if (a.type === 'wait_until') await scheduleThink(database, slime.id, new Date(a.at));
      else await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(a.minutes)));
    } catch (err) {
      if (!err.code) throw err;
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AUTOPLAY.retryMinutes)));
      return `failed:${err.code}`;
    }
    return `autoplay:${a.type}`;
  }

  /**
   * Поиск простаивающих (воркер, раз в 15 мин): вдохновение есть, АФК нет, дела нет уже час —
   * самоиграйка начинается (GDD §3.5.7). @returns {number} начато
   */
  async function autoplayTick(now = clock.now()) {
    const { rows } = await database.query(
      `SELECT * FROM slimes WHERE NOT afk AND autoplay_since IS NULL AND activity IS NULL AND state <> 'dead'
         AND last_busy_at <= $1`,
      [new Date(now.getTime() - AUTOPLAY.idleMinutes * 60000)]
    );
    let started = 0;
    for (const s of rows) {
      if (!inspirationActive(s, now)) continue;
      await database.transaction(async (db) => {
        await players.setAutoplay(db, s.id, now, { origin: { q: s.q, r: s.r }, next_wander_at: null });
        await events.addJournalEntry(db, { houseId: s.house_id, slimeId: s.id, type: 'autoplay.on', params: { temperament: s.temperament } });
        await scheduleThink(db, s.id, now);
      });
      started++;
    }
    return started;
  }

  async function handleAutoplayTick(db, event) {
    await autoplayTick(clock.now());
    // Следующая проверка — одна на мир: если уже стоит (два старта воркера подряд), вторую не ставим.
    const { rows } = await db.query(
      "SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' AND id <> $2 LIMIT 1", [AUTOPLAY_TICK, event.id]
    );
    if (!rows.length) {
      await events.scheduleEvent(db, { type: AUTOPLAY_TICK, dueAt: new Date(clock.now().getTime() + AUTOPLAY.checkMinutes * 60000), payload: {} });
    }
    return 'done';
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
        await players.setAutoplay(db, slime.id, null); // АФК вместо самоиграйки
        // Отметка в журнале: мини-сводка «здоровье на исходе» считает только сделанное в АФК.
        await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'afk.on', params: {} });
        await scheduleThink(db, slime.id, now);
      } else {
        await players.setAfk(db, slime.id, false);
      }
      return on;
    });
  }

  // ── Правка поведения ─────────────────────────────────────────────────────────

  /** Лимиты сценариев/шагов слайма с учётом знания «Сложное поведение» страны. */
  async function limitsOf(db, slime, skills) {
    return behaviorSim.behaviorLimits(skills, await knowledgeService.behaviorBonus(db, slime.house_id));
  }

  /** Изменить поведение слайма функцией fn(behavior, ctx) в транзакции. */
  async function editBehavior(slimeId, fn) {
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new AfkError('not_found');
      const behavior = behaviorSim.normalizeBehavior(slime.behavior);
      const skills = await items.listSkills(db, slime.id);
      const result = fn(behavior, { limits: await limitsOf(db, slime, skills), mastered: masteredSet(skills) });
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

  /**
   * Сценарий из заготовки. resource — для «Собирать»: что собирать (по месту слайма), а не всегда
   * ягоды. presetKey = null — пустой сценарий, шаги игрок добавляет сам.
   */
  function addPreset(slimeId, presetKey, name, { resource = null } = {}) {
    return editBehavior(slimeId, (b, { limits }) => {
      if (b.scenarios.length >= limits.scenarios) throw new AfkError('limit', { max: limits.scenarios });
      const preset = presetKey === null ? { steps: [], repeat: true } : PRESETS[presetKey];
      if (!preset) throw new AfkError('not_found');
      // id по времени; два сценария в одну миллисекунду — с суффиксом (иначе второй терялся бы).
      const base = `s${clock.now().getTime().toString(36)}`;
      let id = base;
      for (let i = 1; b.scenarios.some((x) => x.id === id); i++) id = `${base}${i}`;
      const steps = JSON.parse(JSON.stringify(preset.steps));
      if (resource && steps[0]?.type === 'gather' && GATHERABLES[resource]) steps[0].resource = resource;
      b.scenarios.push({
        id, name, enabled: false,
        steps,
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

  /** Добавить шаг (или несколько подряд — «идти к стройке + сдать + строить»). */
  function addStep(slimeId, id, step) {
    const steps = Array.isArray(step) ? step : [step];
    return editBehavior(slimeId, (b, { limits }) => {
      const sc = findScenario(b, id);
      if (sc.steps.length + steps.length > limits.steps) throw new AfkError('limit', { max: limits.steps });
      sc.steps.push(...steps);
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

  /** Условие запуска «на складе рода»: item, op ('>=' | '<'), n; item = null — убрать. */
  function setStockCondition(slimeId, id, cond) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      const startIf = (sc.refine?.start_if || []).filter((c) => c.field !== 'stock_count');
      if (cond?.item) {
        if (!ITEM_TYPES[cond.item] || !['>=', '<'].includes(cond.op) || !(cond.n > 0)) throw new AfkError('not_found');
        startIf.push({ field: 'stock_count', item: cond.item, op: cond.op, n: cond.n });
      }
      sc.refine = { ...(sc.refine || {}), start_if: startIf };
    });
  }

  function cycleHpReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      const cur = b.reactions.hpLow.threshold;
      b.reactions.hpLow = { threshold: HP_THRESHOLDS[(HP_THRESHOLDS.indexOf(cur) + 1) % HP_THRESHOLDS.length] };
    });
  }

  /** Реакция «на меня напали» (слой 8c): драться или бежать. */
  function toggleAttackedReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      b.reactions.attacked = { action: b.reactions.attacked?.action === 'flee' ? 'fight' : 'flee' };
    });
  }

  /** Реакция «несвежая еда» по кругу: есть всё → не есть ⚪ → не есть ⚪ и 🟢. */
  function cycleBadFoodReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      const cur = b.reactions.badFood?.action || 'eat';
      b.reactions.badFood = { action: BAD_FOOD.order[(BAD_FOOD.order.indexOf(cur) + 1) % BAD_FOOD.order.length] };
    });
  }

  function toggleToolReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      b.reactions.toolBroken = { action: b.reactions.toolBroken.action === 'skip' ? 'continue' : 'skip' };
    });
  }

  return {
    think, handleThinkEvent, setAfk, addPreset, toggleScenario, moveScenarioUp, deleteScenario,
    addStep, deleteStep, toggleRepeat, toggleSeason, setStockCondition, cycleStopHp, cycleHpReaction, toggleToolReaction, toggleAttackedReaction, cycleBadFoodReaction,
    autoplayThink, autoplayTick, handleAutoplayTick, THINK_EVENT, AUTOPLAY_TICK
  };
}

module.exports = { createAfkService, AfkError, THINK_EVENT, AUTOPLAY_TICK, scheduleThink, inspirationActive, resolveGoTargets };
