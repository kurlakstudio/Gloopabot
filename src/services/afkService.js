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
const jobService = require('./jobService');
const decreeService = require('./decreeService');
const { DECREES } = require('../constants/decrees');
const { practice } = require('./practice');
const tutorial = require('./tutorialService');
const land = require('../repositories/land');
const hex = require('../sim/hex');
const { FOODS, ITEM_TYPES } = require('../constants/items');
const { GATHERABLES } = require('../constants/gathering');
const { SEASONS, GAME } = require('../constants/world');
const reserves = require('../repositories/reserves');
const { minutesToMs } = require('../sim/time');
const autoplaySim = require('../sim/autoplay');
const { isAuto } = autoplaySim;
const bedSim = require('../sim/bed');
const bedService = require('./bedService');
const bellSim = require('../sim/bell');
const bellService = require('./bellService');
const { BELL } = require('../constants/bell');
const { AUTOPLAY, TEMPERAMENTS } = require('../constants/autoplay');
const combatSim = require('../sim/combat');
const { isPassable } = require('../sim/terrain');
const { findPath } = require('../sim/pathfind');
const roadsRepo = require('../repositories/roads');
const { AFK, BED, SCENARIO_NAME_MAX, PRESETS, HP_THRESHOLDS, STOP_HP_CHOICES, BAD_FOOD, FAIL_REASONS } = require('../constants/afk');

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

/**
 * Разбудить слайма в АФК, если он ждёт следующей проверки: сценарии поменялись — подумать сейчас
 * (баг игрока 2026-12-25: включил сценарий, а слайм стоит до 15 минут). Ожидание заменяется, а не
 * добавляется; событие, которое воркер уже выполняет, заблокировано — его не трогаем.
 */
async function wakeThink(db, slime, now) {
  if (!slime.afk || slime.activity || slime.state === 'dead') return;
  await events.cancelPending(db, THINK_EVENT, slime.id);
  await scheduleThink(db, slime.id, now);
}

// Не началось из-за самого слайма, а не дела: другой сценарий упрётся в то же.
const SLIME_BLOCKED = new Set(['busy', 'busy_other', 'dead', 'exhausted', 'not_found']);

/**
 * Подпись заметки АФК — чтобы не слать одну и ту же. Числа (сколько в сумке, кг) не в счёт: меняются
 * на каждом круге, а причина та же (баг 2026-12-15: «всю ночь спамили ошибками»).
 */
function noteSig(note) {
  const p = note.params || {};
  return JSON.stringify([note.key, p.scenario ?? null, p.reason ?? null, p.item ?? null]);
}

const HP_SIG = noteSig({ key: 'afk.stopped_hp' });

/** Память о заметках из состояния АФК: { sent: { подпись: когда }, worked } — без устаревших. */
function notesOf(state, now) {
  const sent = {};
  for (const [sig, at] of Object.entries(state?.notes || {})) {
    if (sig === HP_SIG || now.getTime() - new Date(at).getTime() < AFK.noteRepeatHours * 3600 * 1000) sent[sig] = at;
  }
  return { sent, worked: Boolean(state?.note_worked) };
}

/** Состояние сценария с памятью о заметках (пусто — как было). */
function withNotes(state, memory) {
  const rest = { ...(state || {}) };
  for (const k of ['last_note', 'last_note_at', 'last_note_worked', 'notes', 'note_worked']) delete rest[k]; // last_* — до 2026-12-23
  if (Object.keys(memory.sent).length) {
    rest.notes = memory.sent;
    if (memory.worked) rest.note_worked = true;
  }
  return Object.keys(rest).length ? rest : null;
}

/** Память после отправки заметки; «здоровье на исходе» ждёт новой работы. */
function remember(memory, note, now) {
  const sig = noteSig(note);
  return { sent: { ...memory.sent, [sig]: now.toISOString() }, worked: sig === HP_SIG ? false : memory.worked };
}

/**
 * Пропуск указа (GDD §3.15.2): указ не вышел — не пробовать его DECREES.skipMinutes, а пока —
 * к сценариям игрока. Действующий пропуск переносится из прежнего состояния.
 */
function withDecreeSkip(state, prev, decision, now) {
  const prevSkip = prev?.decree_skip_until && new Date(prev.decree_skip_until) > now ? prev.decree_skip_until : null;
  const skip = decision?.decreeFailed ? new Date(now.getTime() + DECREES.skipMinutes * 60 * 1000).toISOString() : prevSkip;
  if (!skip) return state;
  return { ...(state || {}), decree_skip_until: skip };
}

/** С какого времени сценариям нечего делать (GDD §3.5.7); since = null — отметки нет. */
function withIdle(state, since) {
  const { idle_since: _old, ...rest } = state || {};
  if (since) rest.idle_since = since;
  return Object.keys(rest).length ? rest : null;
}

/**
 * Слать ли заметку (баг 2026-12-08: спам «запас истощён» при сценарии «идти → … → истощено»):
 * та же заметка — не чаще AFK.noteRepeatHours, что бы слайм ни делал между кругами и какие бы
 * другие заметки ни приходили между ними. «Здоровье на исходе» — каждый раз после настоящей
 * работы (в нём мини-сводка). memory — из notesOf: устаревшие подписи уже убраны.
 */
function shouldNotify(note, memory) {
  const sig = noteSig(note);
  return !memory.sent[sig] || (sig === HP_SIG && memory.worked);
}

/** Активно ли вдохновение слайма (техдизайн слоя 5). */
const inspirationActive = (slime, now) => inspirationSim.isActive(slime, now);

/** Убежище слайма, если действует, иначе рабочее место (GDD §3.14.8) — цель «Идти: к убежищу». */
async function shelterCell(db, slime, now) {
  const s = await houseService.shelterOf(db, slime.id);
  if (houseService.shelterActive(s, now)) return { q: s.q, r: s.r };
  const work = await houseService.workBedOf(db, slime.id);
  return work && { q: work.q, r: work.r };
}

/**
 * Ближайший свой склад (GDD §4.4.2): «Склад», усадьба или шалаш — любой, где можно сложить всё
 * (склад добывающей — только для своего ресурса, поэтому не цель «Мой склад»).
 */
async function nearestStorage(db, slime) {
  const { rows } = await db.query(
    "SELECT q, r FROM buildings WHERE house_id = $1 AND kind IN ('storage', 'manor', 'hut') AND status IN ('active', 'neglected') AND upgrade_of IS NULL",
    [slime.house_id]
  );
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

// Провалы самоиграйки по яркости — для «🗞 Весточки от слайма» (GDD §3.5.7).
const NEWS_ORDER = ['autoplay.snore', 'autoplay.stump', 'autoplay.fled', 'autoplay.strayed', 'autoplay.visions', 'autoplay.boom', 'autoplay.river', 'autoplay.dropped', 'autoplay.junk',
  'autoplay.sang', 'autoplay.lost', 'autoplay.souvenir', 'autoplay.invent', 'autoplay.sang_stump', 'autoplay.wander'];

/**
 * Сообщение «🗞 Весточки» (outbox payload): первой строкой — что случилось, второй — шутка,
 * случайная из набора провала `autoplay_news_joke.<провал>` (пожелание игрока 2026-12-12).
 * @param {{ id: number, name: string }} slime
 * @param {{ type: string, params?: object }} top — запись журнала самого яркого провала
 * @param {number} n — сколько раз провал случился
 */
function newsPayload(slime, top, n, random = Math.random) {
  const kind = top.type.split('.')[1];
  const p = top.params || {};
  return {
    key: `autoplay.news_${kind}`, slimeId: slime.id,
    params: { name: slime.name, n, to: p.to_name || '' },
    keys: { ...(p.monster ? { monster: `monster.${p.monster}` } : {}), ...(p.item ? { item: `item.${p.item}` } : {}) },
    joke: { key: `autoplay_news_joke.${kind}`, i: Math.floor(random() * 1e6) }
  };
}

/**
 * Сообщение адресату серенады (GDD §3.5.7): один из вариантов `autoplay_serenade` (пожелание игрока
 * 2026-12-13: «надо 30 разных шуток»). «Из рода …» опускается, если род зовут как певца.
 * @param {{ name: string, emoji?: string }} singer
 * @param {string|undefined} houseName
 * @param {{ id: number, name: string }} target
 */
function serenadePayload(singer, houseName, target, random = Math.random) {
  const house = houseName || singer.name;
  return {
    key: 'autoplay.serenade_variant', slimeId: target.id,
    params: {
      singer: `${singer.emoji ? `${singer.emoji} ` : ''}${singer.name}`, house, name: target.name,
      from: house === singer.name ? '' : { key: 'autoplay.serenade_from', params: { house } }
    },
    joke: { key: 'autoplay_serenade', i: Math.floor(random() * 1e6) }
  };
}

function createAfkService({ database, clock, movement, activity, combat, random = Math.random }) {
  const masteredSet = (skills) => new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill));

  const resolveTargets = (db, behavior, afkState, slime) => resolveGoTargets(db, behavior, afkState, slime, clock.now());

  /** Что на клетке слайма для логистики: свой склад на территории, рынок, стройка. */
  async function hereInfo(db, slime) {
    const out = { storage: null, market: null, site: null };
    // Склад здесь — главный (в него кладут); забирать можно из любого своего склада клетки
    // (шалаш, усадьба, «Склад» — GDD §4.4.2), поэтому запас — по всем: иначе камень в усадьбе под
    // пустым шалашом был «невидим» и указ водил слайма кругами (проверка стенда 2026-12-18).
    const all = (await houseService.storagesHere(db, slime)).filter((b) => !houseService.storageOnly(b));
    if (all.length) {
      const counts = {};
      const foods = []; // стопки еды — для «Поесть со склада» (GDD §3.5.3)
      for (const st of all) {
        for (const i of await houseService.listStorage(db, st.id)) {
          counts[i.type_key] = (counts[i.type_key] || 0) + i.quantity;
          if (FOODS[i.type_key]) foods.push({ id: Number(i.id), type_key: i.type_key, quality: i.quality, quantity: i.quantity });
        }
      }
      out.storage = { id: all[0].id, counts, foods, refused: (all[0].refused || []).filter((k) => all.every((b) => !houseService.storageAccepts(b, k))) };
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
    // Живые боссы территории клетки (указ «🐉 Боссы», GDD §3.15.3).
    const { rows: bosses } = await db.query(
      `SELECT rb.id FROM raid_bosses rb JOIN cells c ON c.territory_id = rb.territory_id
        WHERE c.q = $1 AND c.r = $2 AND rb.defeated_at IS NULL ORDER BY rb.id`, [slime.q, slime.r]
    );
    out.bosses = bosses.map((b) => Number(b.id));
    const war = await warService.siegeWarAt(db, slime);
    if (war && await warService.targetManor(db, war)) out.siege = { warId: Number(war.id) };
    return out;
  }

  /** Мгновенные шаги логистики (слой 7c) — в своей транзакции. */
  async function logistics(slime, a, now) {
    return database.transaction(async (db) => {
      const s = await players.getSlime(db, slime.id, { forUpdate: true });
      const moved = {}; // что ушло на склад или стройку — для сводки указа (GDD §3.15.4)
      if (a.type === 'store') {
        let keep = a.keep || 0;
        for (const it of await items.listInventory(db, s.id)) {
          if (a.resource === 'all' ? FOODS[it.type_key] : it.type_key !== a.resource) continue;
          const left = Math.min(keep, it.quantity); // сколько оставить себе (разгрузка по указу, GDD §3.15.2)
          keep -= left;
          if (it.quantity <= left) continue;
          let put;
          try {
            put = await houseService.putToStorage(db, s, it.id, it.quantity - left);
          } catch (err) {
            if (a.resource === 'all' && err.code === 'refused') continue; // «всё» — кроме того, что склад не принимает
            throw err;
          }
          moved[put.typeKey] = (moved[put.typeKey] || 0) + put.quantity;
        }
      } else if (a.type === 'fetch') {
        // working — рабочий инструмент по указу: самый целый, сломанные не в счёт.
        let need = a.working ? a.n : a.n - ((await items.countByType(db, s.id))[a.resource] || 0);
        let full = false;
        for (const st of (await houseService.storagesHere(db, s)).filter((b) => !houseService.storageOnly(b))) {
          const stacks = (await houseService.listStorage(db, st.id)).filter((i) => i.type_key === a.resource && (!a.working || Number(i.durability) > 0));
          if (a.working) stacks.sort((x, y) => Number(y.durability) - Number(x.durability));
          for (const it of stacks) {
            if (need <= 0 || full) break;
            const q = Math.min(need, it.quantity);
            const got = await houseService.takeFromStorage(db, s, it.id, q, st.id);
            need -= got.quantity;
            if (got.quantity < q) full = true; // сумка полна — больше не унести
          }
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
          Object.assign(moved, await landService.deliver(db, s, a.buildingId));
        } catch (err) {
          if (err.code !== 'nothing_needed') throw err; // снести нечего — шаг просто выполнен
        }
      } else if (a.type === 'restore') {
        try {
          Object.assign(moved, (await landService.restore(db, s, a.buildingId, now)).moved);
        } catch (err) {
          if (!['nothing_needed', 'nothing_to_restore'].includes(err.code)) throw err; // уже починили другие
        }
      }
      return moved;
    });
  }

  /** Ресурсы клетки, которых сейчас не добыть: не сезон, запас истощён (слой 6) или последнее уже добывает род (GDD §3.6.1). */
  async function blockedResources(cell, now, slime) {
    const out = {};
    // Чужая закрытая земля или нечем платить пошлину — добывать нельзя ничего (слой 7).
    const access = await landService.gatherAccess(database, cell, slime);
    for (const resource of gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled })) {
      if (access.blocker) { out[resource] = access.blocker; continue; }
      const reason = await worldService.gatherBlocker(database, cell, resource, now, { slime });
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
      "SELECT type, params FROM journal_entries WHERE slime_id = $1 AND id > $2 AND type IN ('fight.win', 'fight.fled', 'gather.success') ORDER BY id",
      [slimeId, last?.id || 0]
    );
    let kills = 0;
    const loot = new Map();
    const add = (k, n) => { if (k && n > 0) loot.set(k, (loot.get(k) || 0) + Number(n)); };
    for (const e of rows) {
      if (e.type === 'fight.win' || e.type === 'fight.fled') {
        if (e.type === 'fight.win') kills++;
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
        WHERE i.container_type = 'storage' AND b.house_id = $1 AND b.status IN ('active', 'neglected') -- все свои склады (GDD §4.4.2)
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
    const payload = { key: note.key, slimeId: slime.id, params: { name: slime.name, ...(note.params || {}) }, buttons: [{ key: 'afk.btn_open', data: 'm:afk' }] };
    if (note.params?.item) payload.keys = { item: `item.${note.params.item}` }; // название предмета — на языке игрока
    if (note.params?.reason) payload.keys = { reason: `afk.why_${FAIL_REASONS.includes(note.params.reason) ? note.params.reason : 'other'}` }; // словами, а не кодом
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

    const mastered = masteredSet(skills);
    // Указ правителя (GDD §3.15): сценарий указа собирает сервис указов; не вышел недавно — пропуск.
    const limits = await items.inventoryLimits(database, slime.id);
    const canCarry = (r) => !gathering.inventoryFits(inventory, r, 1, limits);
    const decree = await decreeFor(slime, { mastered, counts, afkState: slime.afk_state, now, canCarry });
    const w = {
      behavior,
      hpPct: (hp / max.hp) * 100,
      fatigue: slime.fatigue,
      foodSlots: slime.food_slots,
      q: slime.q, r: slime.r,
      cell, inventory, counts, equipped,
      brokenTool: slime.broken_tool,
      mastered,
      blocked: await blockedResources(cell, now, slime),
      limits,
      here: await hereInfo(database, slime),
      shelter: await bedService.shelterForBed(database, slime, behavior.reactions, now),
      stock: await stockOf(database, slime, behavior),
      call: await callFor(slime, now),
      work: await jobService.workPlan(database, slime.id, now),
      now
    };
    // Дело не началось (нет пути, мало практики…) — сразу следующий сценарий, а не ждать и браться за
    // тот же (баг игрока 2026-12-25 «не берут 2-3-4 сценарий»). Каждый круг убирает указ или сценарий.
    const failed = new Set();
    let afkState = slime.afk_state;
    let order = decree;
    let memory = notesOf(afkState, now);
    // Простой (GDD §3.5.7): сценариям нечего делать с idleSince; play — уже живёт по характеру.
    let idleSince = afkState?.idle_since || null;
    const play = slime.autoplay_since ? slime.autoplay_state || {} : null;
    const spot = play?.origin || null; // место, где сценарии встали: с него они и продолжатся
    const away = Boolean(spot) && (Number(spot.q) !== Number(slime.q) || Number(spot.r) !== Number(slime.r));
    for (;;) {
      const targets = { ...(await resolveTargets(database, behavior, afkState, slime)), ...(order?.targets || {}) };
      let decision = behaviorSim.decide({
        ...w, ...(away ? { behavior: { ...behavior, scenarios: [] } } : {}), afkState, failed, decree: order, targets
      });
      if (decision.idle && away && await scenarioReadyAt(spot, { slime, w, behavior, failed, now })) {
        decision = { action: { type: 'move', to: spot }, state: null, back: true, ...(decision.decreeFailed ? { decreeFailed: true } : {}) };
      }
      if (decision.arrived) await waitForCall(slime, now);

      // Повторы заметок — см. shouldNotify. Память о заметках живёт, пока слайм ходит кругами.
      let next = memory;
      if (decision.note && shouldNotify(decision.note, memory)) {
        await notifyOwner(database, slime, decision.note);
        memory = remember(memory, decision.note, now);
        next = memory;
      } else if (!['wait', 'move', 'eat', 'sleep'].includes(decision.action.type)) {
        next = { ...memory, worked: true }; // занялся делом после заметки
      }
      if (decision.idle) idleSince ||= now.toISOString();
      await players.setAfkState(database, slime.id, withIdle(withDecreeSkip(withNotes(decision.state, next), afkState, decision, now), decision.scenarioId ? null : idleSince));

      const a = decision.action;
      try {
        if (decision.idle && (play || now - new Date(idleSince) >= minutesToMs(AFK.idlePlayMinutes))) return await idlePlay(slime, now);
        await execute(slime, a, now, { decree: decision.decree ? decree.kind : null });
        // Взялся за сценарий (или пошёл на зов колокола) — самоиграйка простоя кончилась.
        if (play && (decision.scenarioId || decision.bell)) await players.setAutoplay(database, slime.id, null);
        return a.type;
      } catch (err) {
        // Занятие не началось (занят, нет пути, полный инвентарь…): причину — игроку.
        if (!err.code) throw err;
        const note = { key: 'afk.fail_start', params: { reason: err.code } };
        // Указ не начался — молча (GDD §3.15.3): слайм просто вернётся к своим делам.
        if (!decision.decree && shouldNotify(note, memory)) {
          await notifyOwner(database, slime, note);
          memory = remember(memory, note, now);
        }
        // Указ не начался — тоже пропуск на время, иначе слайм бился бы в него каждые 15 мин.
        if (decision.bell) await players.setBellCall(database, slime.id, null); // пути нет — зов отменяется
        // К месту сценариев не пройти — начнёт их там, где стоит.
        if (decision.back) await players.setAutoplay(database, slime.id, slime.autoplay_since, { ...play, origin: { q: slime.q, r: slime.r } });
        afkState = withIdle(withDecreeSkip(withNotes(null, memory), afkState, { decreeFailed: Boolean(decision.decree || decision.decreeFailed) }, now), idleSince);
        await players.setAfkState(database, slime.id, afkState);
        if (!SLIME_BLOCKED.has(err.code) && (decision.decree || decision.scenarioId)) {
          if (decision.decree) order = null;
          else failed.add(decision.scenarioId);
          continue;
        }
        // Мешает сам слайм или потребность (сон, смена) — подумать снова позже. Мир не зацикливается.
        await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AFK.idleRecheckMinutes)));
        return `failed:${err.code}`;
      }
    }
  }

  /**
   * Нашлось ли дело сценариям на месте, где они встали (spot): слайм в самоиграйке мог отойти, а
   * «Собирать» без шага «Идти» работает только там.
   */
  async function scenarioReadyAt(spot, { slime, w, behavior, failed, now }) {
    // Унесло дальше прогулок (указ, смена) — сначала вернуться.
    const radius = TEMPERAMENTS[slime.temperament]?.radius || AUTOPLAY.radius;
    if (hex.distance(slime, spot) > radius) return true;
    const there = { ...slime, q: Number(spot.q), r: Number(spot.r) };
    const cell = await world.getCellInfo(database, there.q, there.r);
    const d = behaviorSim.decide({
      ...w, q: there.q, r: there.r, cell, failed, afkState: null, decree: null, call: null, work: null, shelter: null,
      blocked: await blockedResources(cell, now, there), here: await hereInfo(database, there),
      targets: await resolveTargets(database, behavior, null, there)
    });
    return Boolean(d.scenarioId);
  }

  /** Простой в АФК (GDD §3.5.7): АФК остаётся включённым, а занятие выбирает характер. */
  async function idlePlay(slime, now) {
    if (slime.autoplay_since) return autoplayThink(slime, now);
    const state = { origin: { q: slime.q, r: slime.r }, next_wander_at: null };
    await players.setAutoplay(database, slime.id, now, state);
    await events.addJournalEntry(database, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.on', params: { temperament: slime.temperament } });
    return autoplayThink({ ...slime, autoplay_since: now, autoplay_state: state }, now);
  }

  /** Действующий зов колокола (GDD §3.5.11); отстоял своё или не успел — зов снимается. */
  async function callFor(slime, now) {
    const call = bellSim.callOf(slime, now);
    if (!call && slime.bell_until) await players.setBellCall(database, slime.id, null);
    return call;
  }

  /** Пришёл на зов — час ожидания пошёл. */
  const waitForCall = (slime, now) => players.setBellWait(database, slime.id, new Date(now.getTime() + BELL.waitMinutes * 60000));

  /**
   * Ударить в колокол (GDD §3.5.11). @returns {{ point, called: number, failed: number }} failed —
   * слаймы без вдохновения, которым не проложить путь.
   */
  async function ringBell(houseId, pointKey, slimeIds) {
    const res = await database.transaction((db) => bellService.ring(db, houseId, pointKey, slimeIds, clock.now()));
    let failed = 0;
    for (const id of res.walk) {
      try {
        await movement.startMove(id, { q: res.point.q, r: res.point.r });
      } catch (err) {
        if (!err.code) throw err;
        failed += 1;
      }
    }
    const called = res.called.length + res.walk.length - failed;
    if (!called) { // никто не смог пойти — монеты и срок возвращаются
      await database.transaction((db) => bellService.refund(db, houseId));
      throw new bellService.BellError('nobody');
    }
    return { point: res.point, called, failed };
  }

  /** Указ для слайма, который он может выполнить сейчас ({kind, scenario, targets}|{kind, rally}), или null. */
  async function decreeFor(slime, { mastered, counts, afkState, now, canCarry }) {
    const skipUntil = afkState?.decree_skip_until;
    if (skipUntil && new Date(skipUntil) > now) return null;
    const plan = await decreeService.planFor(database, slime, { mastered, counts, afkState, now, canCarry });
    return plan?.scenario || plan?.rally ? plan : null;
  }

  /**
   * Запустить решение АФК (или указа в самоиграйке). Бросает ошибку с code, если занятие не
   * началось. decree — вид указа, если действие по указу: в журнал для сводки (GDD §3.15.4).
   */
  async function execute(slime, a, now, { decree = null } = {}) {
    const journalDecree = (moved = null) => (decree && a.type !== 'wait'
      ? events.addJournalEntry(database, { houseId: slime.house_id, slimeId: slime.id, type: 'decree.acted', params: { kind: decree, action: a.type, ...(moved && Object.keys(moved).length ? { moved } : {}) } })
      : null);
    if (a.type === 'sleep') await activity.startSleep(slime.id);
    else if (a.type === 'gather') await activity.startGather(slime.id, a.resource);
    else if (a.type === 'craft') await activity.startCraft(slime.id, a.recipe);
    else if (a.type === 'eat_store') {
      await activity.eatFromStorage(slime.id, a.itemId);
      await scheduleThink(database, slime.id, now); // мгновенно — сразу думать дальше
    } else if (a.type === 'move' && a.toShelter) {
      // Не дошёл до убежища (нет пути) — спать где стоит, а не стоять без сна.
      try {
        await movement.startMove(slime.id, a.to, { bed: {} }); // дошёл — сразу спит (GDD §3.5.8)
      } catch (err) {
        if (!err.code) throw err;
        await activity.startSleep(slime.id);
      }
    } else if (a.type === 'move') await movement.startMove(slime.id, a.to);
    else if (a.type === 'build') await activity.startBuild(slime.id, a.buildingId);
    else if (a.type === 'siege') await activity.startSiege(slime.id);
    else if (a.type === 'research') await activity.startResearch(slime.id);
    else if (a.type === 'city') await activity.startCityWork(slime.id, a.role);
    else if (a.type === 'shift') await activity.startShift(slime.id);
    else if (['store', 'fetch', 'sell', 'collect', 'deliver', 'restore', 'quest'].includes(a.type)) {
      const moved = await logistics(slime, a, now);
      await journalDecree(['store', 'deliver', 'restore'].includes(a.type) ? moved : null);
      await scheduleThink(database, slime.id, now); // мгновенно — сразу думать дальше
      return;
    }
    else if (a.type === 'hunt') await combat.startHunt(slime.id, { afk: true, tactic: a.tactic }); // поиск зверя
    else if (a.type === 'raid') await combat.startRaid(slime.id, a.bossId, { afk: true, tactic: a.tactic }); // указ «🐉 Боссы»
    else if (a.type === 'equip') {
      // Надеть из сумки (указ «🐉 Боссы»): мгновенно — сразу думать дальше.
      await database.transaction((db) => items.equip(db, slime.id, a.itemId, a.slot));
      await scheduleThink(database, slime.id, now);
    } else if (a.type === 'eat') {
      await activity.eat(slime.id, a.itemId);
      await scheduleThink(database, slime.id, now); // еда мгновенна — сразу думать дальше
    } else {
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(a.minutes)));
    }
    await journalDecree();
  }

  // ── Самоиграйка (GDD §3.5.7) ────────────────────────────────────────────────

  /**
   * Подумать в самоиграйке: решение по характеру (GDD §3.5.7) и запуск дела. Без заметок и
   * мгновенных сообщений (кроме серенады Менестреля — её получает чужой игрок, с лимитами).
   */
  async function autoplayThink(slime, now) {
    if (slime.state === 'dead' || slime.activity) return 'busy';
    if (!inspirationActive(slime, now)) {
      await players.setAutoplay(database, slime.id, null);
      return 'no_inspiration';
    }
    if (slime.hold) return holdThink(slime, now);
    const kind = TEMPERAMENTS[slime.temperament] ? slime.temperament : 'glutton';
    const state = slime.autoplay_state || {};
    const origin = state.origin || { q: slime.q, r: slime.r };
    const radius = TEMPERAMENTS[kind].radius || AUTOPLAY.radius;
    const [cell, inventory, limits] = await Promise.all([
      world.getCellInfo(database, slime.q, slime.r), items.listInventory(database, slime.id), items.inventoryLimits(database, slime.id)
    ]);
    const counts = {};
    for (const i of inventory) counts[i.type_key] = (counts[i.type_key] || 0) + Number(i.quantity);
    const blocked = await blockedResources(cell, now, slime);
    const gatherAll = gathering.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled }).filter((r) => !blocked[r]);
    // Простой в АФК: потребности, работу, указ и зов уже решил think(); сумку не забивать — она для сценариев.
    const idleAfk = Boolean(slime.afk);
    const bag = gathering.inventoryLoad(inventory);
    const roomy = !idleAfk || (bag.weight < limits.baseWeightKg * AFK.idlePlayBag && bag.slots < limits.baseSlots * AFK.idlePlayBag);
    if (!roomy) gatherAll.length = 0;
    const gatherHere = gatherAll.filter((r) => !gathering.inventoryFits(inventory, r, 1, limits));
    // Куда шагнуть: проходимо, не на чужую закрытую землю, не дальше радиуса от начала.
    const fx = worldSim.effectsAt(now);
    const terrainAt = worldSim.seasonalTerrain(await world.loadTerrainMap(database), fx.flooded);
    const steps = [];
    for (const n of hex.neighbors(slime.q, slime.r)) {
      const tr = terrainAt(n.q, n.r);
      if (!tr || !isPassable(tr) || hex.distance(n, origin) > radius) continue;
      const c = await world.getCellInfo(database, n.q, n.r);
      if ((await landService.gatherAccess(database, c, slime)).blocker === 'land_closed') continue;
      steps.push(n);
    }
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until });
    const reactions = behaviorSim.normalizeBehavior(slime.behavior).reactions;
    const shelter = await bedService.shelterForBed(database, slime, reactions, now);
    const w = {
      fatigue: Number(slime.fatigue), hpPct: (hp / max.hp) * 100, foodSlots: slime.food_slots, inventory, counts,
      gatherHere, gatherAll, steps, shelter, here: { q: slime.q, r: slime.r },
      reactions,
      now, nextWanderAt: state.next_wander_at || null, rng: { next: random }, lastNap: Boolean(state.last_nap), braveAt: state.brave_at || null,
      loadRatio: bag.weight / limits.baseWeightKg,
      // Дичь выбита — зверей нет (как в АФК, GDD §3.6.1): иначе Задира/Трус искал бы по кругу,
      // и каждый поиск мимо вожака давал бы «Скрытность».
      monstersHere: roomy && !blocked[GAME.resource]
        && combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, now }).length > 0
    };
    w.call = idleAfk ? null : await callFor(slime, now); // колокол (GDD §3.5.11)
    w.work = idleAfk ? null : await jobService.workPlan(database, slime.id, now); // работа — до характера (GDD §3.14.6)
    // Клетки, где рыбу погубила переработка (GDD §3.9.9), рыбаку не подходят.
    const noFish = kind === 'fisher' ? await world.spoiledCells(database, 'fish') : null;
    if (kind === 'fisher' && roomy) w.fishTarget = nearestCell(slime, terrainAt, (tr, c) => GATHERABLES.fish.terrains.includes(tr) && !noFish.has(hex.key(c.q, c.r)), Math.min(TEMPERAMENTS.fisher.seekRadius, radius), origin);
    if (kind === 'minstrel') Object.assign(w, await minstrelWorld(slime, now));
    if (kind === 'rambler') {
      w.nextSnackAt = state.next_snack_at || null;
      const seek = roomy && !gathering.inventoryFits(inventory, TEMPERAMENTS.rambler.resource, 1, limits);
      Object.assign(w, await ramblerWorld(slime, { origin, terrainAt, now, seek, stray: Boolean(state.stray) }));
    }
    const decreePlan = idleAfk ? null : await autoplayDecree(slime, state, { cell, inventory, counts, limits, blocked, reactions: w.reactions, now });
    w.decree = decreePlan?.action ? decreePlan : null;
    const decision = autoplaySim.decide(kind, w);
    if (decision.arrived) await waitForCall(slime, now);
    // На работе — прогулки от постройки, по зову колокола — от места сбора, а не от места, где самоиграйка началась.
    const nextState = { ...state, origin: decision.bell ? { q: w.call.q, r: w.call.r } : decision.work ? { q: w.work.q, r: w.work.r } : origin };
    if (decision.nextWanderAt) nextState.next_wander_at = decision.nextWanderAt;
    if (decision.lastNap !== undefined) nextState.last_nap = decision.lastNap;
    if (decision.braveAt) nextState.brave_at = decision.braveAt;
    if (decision.nextSnackAt) nextState.next_snack_at = decision.nextSnackAt;
    delete nextState.stray; // плутает сразу после видений или уже никогда: дела важнее
    // Указ (GDD §3.15.2): ход сценария указа — свой; не по указу — сценарий указа начнётся заново.
    nextState.decree = decision.decree ? decreePlan.state : null;
    const skip = withDecreeSkip(null, state, { decreeFailed: Boolean(decreePlan?.failed) }, now);
    if (skip) nextState.decree_skip_until = skip.decree_skip_until;
    else delete nextState.decree_skip_until;
    await players.setAutoplay(database, slime.id, slime.autoplay_since, nextState);
    const a = decision.action;
    const journal = (type, params = {}) => events.addJournalEntry(database, { houseId: slime.house_id, slimeId: slime.id, type, params });
    try {
      if (decision.decree) await execute(slime, a, now, { decree: decreePlan.kind }); // по указу — как в АФК
      else if (a.type === 'sleep') await activity.startSleep(slime.id);
      else if (a.type === 'shift') {
        await activity.startShift(slime.id);
        await journal('autoplay.work', { temperament: kind, kind: w.work.kind }); // шутка характера на смене
      } else if (a.type === 'nap') {
        // Соня: храп вне убежища будит зверя клетки — бой спросонья.
        const sleepy = TEMPERAMENTS.sleepy;
        const pool = combatSim.monstersAt({ terrain: cell.terrain, isStarterZone: cell.is_starter_zone, regionKey: cell.region_key, town: cell.is_town, now });
        const inShelter = await houseService.sleepsInShelter(database, slime, now);
        if (!inShelter && pool.length && random() < sleepy.snoreChance) {
          const monster = pool[Math.floor(random() * pool.length)];
          await combat.startDirectFight(slime.id, monster, { afk: true, tactic: 'block' });
          await journal('autoplay.snore', { monster });
        } else {
          await activity.startSleep(slime.id, { napMinutes: sleepy.napMinutes });
        }
      } else if (a.type === 'gather') await activity.startGather(slime.id, a.resource, { overfill: Boolean(a.overfill) });
      else if (a.type === 'craft') await activity.startCraft(slime.id, a.recipe, { tinker: Boolean(a.tinker) });
      else if (a.type === 'hunt') await combat.startHunt(slime.id, { afk: true, tactic: a.tactic || 'counter' });
      else if (a.type === 'stump') {
        await combat.startDirectFight(slime.id, 'stump', { afk: true, tactic: 'counter' });
        await journal('autoplay.stump', {});
      } else if (a.type === 'sing' || a.type === 'sing_stump') {
        await sing(slime, a.type === 'sing' ? a.slimeId : null, now);
        await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AUTOPLAY.retryMinutes)));
      } else if (a.type === 'eat') {
        await activity.eat(slime.id, a.itemId);
        await scheduleThink(database, slime.id, now);
      } else if (a.type === 'eat_raw') {
        // Грибной плутала: сырой гриб; от видений может тут же уйти не туда.
        const { visions } = await activity.eatRaw(slime.id, a.itemId);
        if (visions && random() < TEMPERAMENTS.rambler.strayChance) await players.setAutoplay(database, slime.id, slime.autoplay_since, { ...nextState, stray: true });
        await scheduleThink(database, slime.id, now);
      } else if (a.type === 'move') {
        try {
          await movement.startMove(slime.id, a.to, a.toShelter ? { bed: {} } : {});
          if (decision.strayed) await journal('autoplay.strayed', { q: a.to.q, r: a.to.r });
          if (decision.wander) await journal('autoplay.wander', { q: a.to.q, r: a.to.r });
          // Турист: шаг «не туда» — мозоли.
          if (decision.wander && kind === 'tourist' && random() < TEMPERAMENTS.tourist.lostChance) {
            await players.updateSlimeNeeds(database, slime.id, { fatigue: Math.min(100, Number(slime.fatigue) + TEMPERAMENTS.tourist.lostFatigue) });
            await journal('autoplay.lost', {});
          }
        } catch (err) {
          if (!err.code || !a.toShelter) throw err;
          await activity.startSleep(slime.id); // до убежища не дойти — спать где стоит
        }
      } else if (a.type === 'wait_until') {
        // В АФК ждёт не дольше перепроверки сценариев.
        const recheck = new Date(now.getTime() + minutesToMs(AFK.idleRecheckMinutes));
        await scheduleThink(database, slime.id, idleAfk && recheck < new Date(a.at) ? recheck : new Date(a.at));
      }
      else await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(a.minutes)));
    } catch (err) {
      if (!err.code) throw err;
      if (decision.bell) await players.setBellCall(database, slime.id, null); // пути нет — зов отменяется
      if (decision.decree) {
        // Указ не начался — пропуск на время и сценарий указа заново.
        const skipped = withDecreeSkip(null, state, { decreeFailed: true }, now);
        await players.setAutoplay(database, slime.id, slime.autoplay_since, { ...nextState, decree: null, decree_skip_until: skipped.decree_skip_until });
      }
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AUTOPLAY.retryMinutes)));
      return `failed:${err.code}`;
    }
    return `autoplay:${decision.decree ? 'decree:' : ''}${a.type}`;
  }

  /**
   * «⚓ Стоять здесь» (GDD §3.5.9): тот же ход самоиграйки, но без характера и указов — ест, спит и
   * отдыхает на месте; нанятый ходит на смену и возвращается (autoplay_state.hold_back).
   */
  async function holdThink(slime, now) {
    const max = needs.maxStats(slime.food_slots, now);
    const hp = needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until });
    const { action: a, back } = autoplaySim.decideHold({
      fatigue: Number(slime.fatigue), hpPct: (hp / max.hp) * 100, foodSlots: slime.food_slots,
      inventory: await items.listInventory(database, slime.id), here: { q: slime.q, r: slime.r }, shelter: null,
      reactions: behaviorSim.normalizeBehavior(slime.behavior).reactions,
      work: await jobService.workPlan(database, slime.id, now), back: slime.autoplay_state?.hold_back || null, now
    });
    await players.setAutoplay(database, slime.id, slime.autoplay_since, back ? { hold_back: back } : null);
    try {
      await execute(slime, a, now);
    } catch (err) {
      if (!err.code) throw err;
      await scheduleThink(database, slime.id, new Date(now.getTime() + minutesToMs(AUTOPLAY.retryMinutes)));
      return `failed:${err.code}`;
    }
    return `hold:${a.type}`;
  }

  /** Включить или выключить «⚓ Стоять здесь». АФК выключается; начатое дело слайм доделает. */
  async function setHold(slimeId, on) {
    const now = clock.now();
    return database.transaction(async (db) => {
      const slime = await players.getSlime(db, slimeId, { forUpdate: true });
      if (!slime) throw new AfkError('not_found');
      if (Boolean(slime.hold) === Boolean(on)) return { hold: Boolean(on), afkOff: false };
      const auto = isAuto(slime);
      await players.setHold(db, slime.id, on);
      if (slime.afk) await players.setAfk(db, slime.id, false);
      await players.setAutoplay(db, slime.id, null);
      if (!on) return { hold: false, afkOff: false };
      // Шёл сам (сценарий, прогулка) — останавливается; путь, заданный игроком, доходит.
      if (auto && slime.activity?.type === 'move') {
        await events.cancelEvent(db, slime.activity_event_id);
        await players.updateSlimeState(db, slime.id, { q: slime.q, r: slime.r, activity: null, activityEventId: null });
        slime.activity = null;
      }
      if (inspirationActive(slime, now) && slime.state !== 'dead' && (auto || !slime.activity)) {
        await players.setAutoplay(db, slime.id, now);
        if (!slime.activity) await scheduleThink(db, slime.id, now);
      }
      return { hold: true, afkOff: Boolean(slime.afk) };
    });
  }

  /**
   * Указ в самоиграйке (GDD §3.15.2): что делать по указу, решает тот же движок АФК (только
   * ступень «Указ», освоенными навыками). @returns {{ kind, action, state }|{ failed: true }|null}
   */
  async function autoplayDecree(slime, state, base) {
    const { now } = base;
    const skills = await items.listSkills(database, slime.id);
    const mastered = masteredSet(skills);
    const afkState = state.decree || null;
    const canCarry = (r) => !gathering.inventoryFits(base.inventory, r, 1, base.limits);
    const decree = await decreeFor(slime, { mastered, counts: base.counts, afkState: { ...(afkState || {}), decree_skip_until: state.decree_skip_until }, now, canCarry });
    if (!decree) return null;
    const d = behaviorSim.decide({
      decreeOnly: true,
      behavior: { scenarios: [], reactions: base.reactions },
      afkState,
      q: slime.q, r: slime.r,
      cell: base.cell, inventory: base.inventory, counts: base.counts,
      equipped: await items.listEquipped(database, slime.id),
      brokenTool: (await players.getSlime(database, slime.id)).broken_tool,
      mastered,
      targets: decree.targets || {},
      blocked: base.blocked,
      limits: base.limits,
      here: await hereInfo(database, slime),
      decree,
      now
    });
    if (d.decree) return { kind: decree.kind, action: d.action, state: d.state };
    return d.decreeFailed ? { failed: true } : null;
  }

  /**
   * Грибной плутала (GDD §3.5.7): mushroomTarget — ближайшая клетка с грибами, куда есть путь (seek);
   * strayTarget — случайная клетка «не туда» после видений (stray). Обе — не дальше радиуса прогулок от origin и
   * без чужих построек; «не туда» ещё и путь — не из стартовой зоны и не по чужой закрытой земле.
   */
  async function ramblerWorld(slime, { origin, terrainAt, now, seek, stray }) {
    const m = TEMPERAMENTS.rambler;
    if (!seek && !stray) return {};
    const here = { q: Number(slime.q), r: Number(slime.r) };
    const cells = (await world.listCellsNear(database, here, m.seekRadius, slime.house_id)).map((c) => ({ ...c, d: hex.distance(c, here) }));
    const roads = await roadsRepo.activeRoads(database);
    const byKey = new Map(cells.map((c) => [hex.key(c.q, c.r), c]));
    const goals = cells.filter((c) => c.d > 0 && !c.foreign_building && isPassable(terrainAt(c.q, c.r)) && hex.distance(c, origin) <= m.radius);
    const access = new Map(); // территория → что мешает там добывать
    const blockerOf = async (c) => {
      if (!access.has(c.territory_id)) access.set(c.territory_id, (await landService.gatherAccess(database, c, slime)).blocker);
      return access.get(c.territory_id);
    };
    const pathTo = (c) => findPath(here, { q: c.q, r: c.r }, terrainAt, { roads })?.path;

    if (stray) {
      const pool = goals.filter((c) => c.d >= m.strayMin && c.d <= m.strayMax);
      while (pool.length) {
        const [c] = pool.splice(Math.floor(random() * pool.length), 1);
        const path = pathTo(c);
        if (!path || path.length > m.strayMax) continue; // только в обход — слишком далеко
        let ok = true;
        for (const p of path) {
          const cell = byKey.get(hex.key(p.q, p.r));
          if (!cell || (byKey.get(hex.key(here.q, here.r))?.is_starter_zone && !cell.is_starter_zone) || await blockerOf(cell) === 'land_closed') { ok = false; break; }
        }
        if (ok) return { strayTarget: { q: c.q, r: c.r } };
      }
    }
    if (!seek) return {};
    const reserve = new Map(); // территория → сезон и запас грибов
    for (const c of goals.sort((a, b) => a.d - b.d)) {
      if (!gathering.gatherablesAt(c.terrain, { town: c.is_town, spoiled: c.spoiled }).includes(m.resource)) continue;
      if (!reserve.has(c.territory_id)) reserve.set(c.territory_id, await worldService.gatherBlocker(database, c, m.resource, now, { slime }));
      if (reserve.get(c.territory_id) || await blockerOf(c)) continue;
      if (pathTo(c)) return { mushroomTarget: { q: c.q, r: c.r } };
    }
    return {};
  }

  /** Ближайшая клетка с ландшафтом match в радиусе (и не дальше радиуса прогулок от начала). */
  function nearestCell(slime, terrainAt, match, r, origin) {
    let best = null;
    for (let dq = -r; dq <= r; dq++) {
      for (let dr = -r; dr <= r; dr++) {
        const c = { q: slime.q + dq, r: slime.r + dr };
        const d = hex.distance(slime, c);
        if (d === 0 || d > r || hex.distance(c, origin) > AUTOPLAY.radius) continue;
        const tr = terrainAt(c.q, c.r);
        if (tr && isPassable(tr) && match(tr, c) && (!best || d < best.d)) best = { ...c, d };
      }
    }
    return best ? { q: best.q, r: best.r } : null;
  }

  /**
   * Менестрель: можно ли петь (не чаще раза в 3 ч) и кому — ближайший чужой слайм в радиусе,
   * чей род не слышал серенаду последние сутки.
   */
  async function minstrelWorld(slime, now) {
    const m = TEMPERAMENTS.minstrel;
    const { rows: [last] } = await database.query(
      "SELECT max(created_at) AS at FROM journal_entries WHERE slime_id = $1 AND type IN ('autoplay.sang', 'autoplay.sang_stump')", [slime.id]
    );
    const canSing = !last?.at || now - new Date(last.at) >= m.singerHours * 3600000;
    if (!canSing) return { canSing: false, audience: null };
    const { rows } = await database.query(
      `SELECT s.id, s.q, s.r FROM slimes s JOIN houses h ON h.id = s.house_id
        WHERE s.house_id <> $1 AND s.state <> 'dead'
          AND abs(s.q - $2) + abs(s.r - $3) <= $4 * 2
          AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.type = 'autoplay.sang'
                           AND (j.params->>'to_house')::int = s.house_id AND j.created_at > $5)`,
      [slime.house_id, slime.q, slime.r, m.seekRadius, new Date(now.getTime() - m.targetHours * 3600000)]
    );
    const near = rows.filter((x) => hex.distance(x, slime) <= m.seekRadius).sort((a, b) => hex.distance(a, slime) - hex.distance(b, slime))[0];
    return { canSing, audience: near ? { q: near.q, r: near.r, slimeId: Number(near.id), here: near.q === slime.q && near.r === slime.r } : null };
  }

  /** Спеть: чужому слайму — сообщение его игроку ; иначе — пню. */
  async function sing(slime, toSlimeId, now) {
    return database.transaction(async (db) => {
      const target = toSlimeId ? await players.getSlime(db, toSlimeId) : null;
      if (!target) {
        await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.sang_stump', params: {} });
        return;
      }
      const owner = await players.getSlimeOwner(db, target.id);
      const { rows: [h] } = await db.query('SELECT name FROM houses WHERE id = $1', [slime.house_id]);
      await events.addJournalEntry(db, {
        houseId: slime.house_id, slimeId: slime.id, type: 'autoplay.sang', params: { to_house: owner.house_id, to_name: target.name }
      });
      // Серенада чужому роду — практика «Поручений» (GDD §5.2); самоиграйка — без освоения.
      await practice(db, slime, 'questing', { manual: false, now });
      await events.enqueueMessage(db, { chatId: owner.user_id, payload: serenadePayload(slime, h?.name, target, random) });
    });
  }

  /**
   * Поиск простаивающих (воркер, раз в 15 мин): вдохновение есть, АФК нет, дела нет уже час —
   * самоиграйка начинается (GDD §3.5.7). @returns {number} начато
   */
  async function autoplayTick(now = clock.now()) {
    await reviveThinking(now);
    const { rows } = await database.query(
      `SELECT * FROM slimes WHERE NOT afk AND autoplay_since IS NULL AND activity IS NULL AND state <> 'dead'
         AND last_busy_at <= CASE WHEN hold THEN $2::timestamptz ELSE $1::timestamptz END`,
      [new Date(now.getTime() - AUTOPLAY.idleMinutes * 60000), new Date(now.getTime() - AUTOPLAY.holdIdleMinutes * 60000)]
    );
    let started = 0;
    for (const s of rows) {
      if (!inspirationActive(s, now)) continue;
      if (s.hold) { // «⚓ Стоять здесь» (GDD §3.5.9): забота о себе, без самоиграйки
        await database.transaction(async (db) => {
          await players.setAutoplay(db, s.id, now);
          await scheduleThink(db, s.id, now);
        });
        continue;
      }
      await database.transaction(async (db) => {
        await players.setAutoplay(db, s.id, now, { origin: { q: s.q, r: s.r }, next_wander_at: null });
        await events.addJournalEntry(db, { houseId: s.house_id, slimeId: s.id, type: 'autoplay.on', params: { temperament: s.temperament } });
        await scheduleThink(db, s.id, now);
        // Путь новичка (GDD §9.4): ушёл сам, а АФК ещё не включали — один раз подсказка с текущим шагом.
        const owner = await players.getSlimeOwner(db, s.id);
        if (owner) await tutorial.onAutoplay(db, { userId: owner.user_id, now, random });
      });
      started++;
    }
    return started;
  }

  /**
   * «🗞 Весточка от слайма»: не чаще раза в сутки игроку — одно смешное сообщение о самом ярком
   * провале самоиграйки его слаймов с прошлой весточки (за сутки). Напоминание вернуться.
   * @returns {number} отправлено
   */
  async function autoplayNews(now = clock.now()) {
    const day = new Date(now.getTime() - 24 * 3600000);
    const { rows: users } = await database.query(
      `SELECT u.user_id, u.autoplay_news_at, h.id AS house_id FROM users u JOIN houses h ON h.user_id = u.user_id
        WHERE (u.autoplay_news_at IS NULL OR u.autoplay_news_at <= $1)`, [day]
    );
    let sent = 0;
    for (const u of users) {
      const since = u.autoplay_news_at && new Date(u.autoplay_news_at) > day ? new Date(u.autoplay_news_at) : day;
      const { rows } = await database.query(
        `SELECT j.type, j.params, j.slime_id FROM journal_entries j
          WHERE j.house_id = $1 AND j.created_at > $2 AND j.created_at <= $3 AND j.type = ANY($4::text[])`,
        [u.house_id, since, now, NEWS_ORDER]
      );
      if (!rows.length) continue;
      rows.sort((a, b) => NEWS_ORDER.indexOf(a.type) - NEWS_ORDER.indexOf(b.type));
      const top = rows[0];
      const slime = await players.getSlime(database, top.slime_id);
      if (!slime) continue;
      await database.transaction(async (db) => {
        await events.enqueueMessage(db, {
          chatId: u.user_id,
          payload: newsPayload(slime, top, rows.filter((r) => r.type === top.type).length, random)
        });
        await db.query('UPDATE users SET autoplay_news_at = $2 WHERE user_id = $1', [u.user_id, now]);
      });
      sent++;
    }
    return sent;
  }

  /**
   * Сторож (баг 2026-12-25): слайм в АФК или самоиграйке без дела и без ожидающего события «подумать»
   * сам уже не проснётся — событие пропало после ошибок. Ставим его заново. @returns {number} разбужено
   */
  async function reviveThinking(now = clock.now()) {
    const { rows } = await database.query(
      `SELECT s.id FROM slimes s WHERE (s.afk OR s.autoplay_since IS NOT NULL) AND s.activity IS NULL AND s.state <> 'dead'
         AND NOT EXISTS (SELECT 1 FROM scheduled_events e WHERE e.type = $1 AND e.status = 'pending' AND e.payload->>'slimeId' = s.id::text)`,
      [THINK_EVENT]
    );
    for (const s of rows) await scheduleThink(database, s.id, now);
    return rows.length;
  }

  async function handleAutoplayTick(db, event) {
    await autoplayTick(clock.now());
    await autoplayNews(clock.now());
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
        await players.setHold(db, slime.id, false);    // и вместо «Стоять здесь» (GDD §3.5.9)
        // Отметка в журнале: мини-сводка «здоровье на исходе» считает только сделанное в АФК.
        await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'afk.on', params: {} });
        await scheduleThink(db, slime.id, now);
        await tutorial.completeForSlime(db, slime.id, 'afk', { now }); // путь новичка (GDD §9.2)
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
      // Путь новичка (GDD §9.2): собран сценарий хотя бы с одним шагом.
      if (behavior.scenarios.some((s) => s.steps.length)) await tutorial.completeForSlime(db, slime.id, 'scenario', { now: clock.now() });
      // Правка активного сценария — начать его заново, чтобы не исполнять старые шаги.
      if (slime.afk_state && !behavior.scenarios.some((s) => s.id === slime.afk_state.scenario_id)) {
        await players.setAfkState(db, slime.id, null);
      }
      await wakeThink(db, slime, clock.now());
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

  /** «Остановить, если здоровье < n %» — явное значение из STOP_HP_CHOICES (сайт; бот листает по кругу). */
  function setStopHp(slimeId, id, n) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      if (!STOP_HP_CHOICES.includes(Number(n))) throw new AfkError('not_found');
      sc.refine = { ...(sc.refine || {}), stop_if: Number(n) ? [{ field: 'hp_pct', op: '<', n: Number(n) }] : [] };
    });
  }

  /** Сезоны работы сценария списком (сайт): все четыре или ни одного — условия нет. */
  function setSeasons(slimeId, id, seasons) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      const list = SEASONS.filter((s) => (seasons || []).includes(s));
      const startIf = (sc.refine?.start_if || []).filter((c) => c.field !== 'season');
      if (list.length && list.length < SEASONS.length) startIf.push({ field: 'season', seasons: list });
      sc.refine = { ...(sc.refine || {}), start_if: startIf };
    });
  }

  /** Имя сценария от игрока (бот и сайт, GDD §3.5.6): 1–SCENARIO_NAME_MAX символов без управляющих. */
  function renameScenario(slimeId, id, text) {
    return editBehavior(slimeId, (b) => {
      const sc = findScenario(b, id);
      const name = String(text || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!name || [...name].length > SCENARIO_NAME_MAX) throw new AfkError('bad_name', { max: SCENARIO_NAME_MAX });
      sc.name = name;
      return name;
    });
  }

  /** Реакция явным значением (сайт): hpLow — порог из HP_THRESHOLDS; toolBroken skip|continue; attacked fight|flee; badFood eat|no_poor|no_bad. */
  function setReaction(slimeId, key, value) {
    return editBehavior(slimeId, (b) => {
      if (key === 'hpLow') {
        if (!HP_THRESHOLDS.includes(Number(value))) throw new AfkError('not_found');
        b.reactions.hpLow = { threshold: Number(value) };
      } else if (key === 'toolBroken' && ['skip', 'continue'].includes(value)) b.reactions.toolBroken = { action: value };
      else if (key === 'attacked' && ['fight', 'flee'].includes(value)) b.reactions.attacked = { action: value };
      else if (key === 'sleepPlace' && BED.places.includes(value)) b.reactions.sleepPlace = { action: value };
      else if (key === 'badFood' && BAD_FOOD.order.includes(value)) b.reactions.badFood = { action: value };
      else throw new AfkError('not_found');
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

  /** «Где спать» (GDD §3.5.8) — по кругу. */
  function cycleSleepPlace(slimeId) {
    return editBehavior(slimeId, (b) => {
      b.reactions.sleepPlace = { action: BED.places[(BED.places.indexOf(bedSim.sleepPlace(b.reactions)) + 1) % BED.places.length] };
    });
  }

  function toggleToolReaction(slimeId) {
    return editBehavior(slimeId, (b) => {
      b.reactions.toolBroken = { action: b.reactions.toolBroken.action === 'skip' ? 'continue' : 'skip' };
    });
  }

  return {
    ringBell, think, handleThinkEvent, setAfk, addPreset, toggleScenario, moveScenarioUp, deleteScenario,
    addStep, deleteStep, toggleRepeat, toggleSeason, setSeasons, setStockCondition, cycleStopHp, setStopHp, renameScenario, setReaction,
    cycleHpReaction, toggleToolReaction, toggleAttackedReaction, cycleBadFoodReaction, cycleSleepPlace, setHold,
    autoplayThink, autoplayTick, autoplayNews, handleAutoplayTick, sing, THINK_EVENT, AUTOPLAY_TICK
  };
}

module.exports = { createAfkService, AfkError, NEWS_ORDER, newsPayload, serenadePayload, THINK_EVENT, AUTOPLAY_TICK, scheduleThink, wakeThink, inspirationActive, resolveGoTargets };
