'use strict';

// Земля и стройка (GDD §3.8.1, §3.9; техдизайн слоя 7, §3–§5). Функции работают внутри
// транзакции вызывающего (обработчик кнопки, занятие «строить», worker).

const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const land = require('../repositories/land');
const world = require('../repositories/world');
const buildingSim = require('../sim/building');
const inspirationSim = require('../sim/inspiration');
const extractionSim = require('../sim/extraction');
const worldFeed = require('./worldFeedService');
const houseService = require('./houseService');
const realmService = require('./realmService');
const { QUARTERS } = require('../constants/settlement');
const { BUILDINGS, LAND } = require('../constants/buildings');
const { SCIENCE } = require('../constants/science');

const LAND_CHECK_EVENT = 'world.land_check';
const DAY = 24 * 60 * 60 * 1000;

class LandError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // starter_zone | owned | not_owner | wrong_terrain | spoiled | cell_taken | limit | has_hall | dungeon | hut_owned | hut_here | hut_limit | already_site | not_site | not_here | nothing_needed | nothing_to_restore | dead
    this.details = details;
  }
}

function names(t) {
  return { territory: { ru: t.name_ru, en: t.name_en } };
}

/** Можно ли ставить вид в квартал города (без усадьбы, ратуши, шалаша, фермы и выключенных). */
function quarterKind(kind) {
  const def = BUILDINGS[kind];
  // Добывающим нужна своя местность (GDD §3.9.4), перерабатывающие губят клетку (§3.9.9) — в кварталы города они не встают.
  return Boolean(def) && !def.claims && !def.townHall && !def.claimless && !def.upgradeOf && !def.disabled && !def.extract && !def.process && !def.yard && !QUARTERS.excluded.includes(kind);
}

/** Кварталы ратуши: постройки в них, сколько занято и сколько положено по размеру поселения. */
async function quartersOf(db, hall) {
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE quarter_of = $1 AND status NOT IN ('ruined', 'cancelled') ORDER BY id", [hall.id]
  );
  const size = await require('./settlementService').sizeOf(db, hall.territory_id);
  return { buildings: rows, used: rows.length, max: QUARTERS.slots[size] || 0 };
}

/**
 * Проверка «можно ли заложить вид kind на клетке at» по правилам GDD §3.9.1, §3.9.4, §3.9.6 — без
 * записи. Бросает LandError с тем же кодом, что закладка. lock — блокировать территорию (закладка).
 * @returns {{ t, mode: 'quarter'|'cell', hall: object|null }}
 */
async function siteCheck(db, slime, kind, at = { q: slime.q, r: slime.r }, { lock = false } = {}) {
  if (!BUILDINGS[kind] || BUILDINGS[kind].upgradeOf || BUILDINGS[kind].disabled) throw new LandError('unknown');
  if (slime.state === 'dead') throw new LandError('dead');
  const cell = await world.getCellInfo(db, at.q, at.r);
  // Стартовая зона — без построек, кроме шалаша (GDD §3.9.4).
  if (!cell?.territory_id || (cell.is_starter_zone && !BUILDINGS[kind].claimless)) throw new LandError('starter_zone');
  const t = await land.getTerritory(db, cell.territory_id, { forUpdate: lock });
  const buildings = await land.listBuildings(db, t.id);
  // Клетка ратуши — кварталы города (GDD §3.9.6): постройка встаёт внутрь клетки.
  const hallHere = (await land.buildingsAt(db, at.q, at.r)).find((b) => b.kind === 'town_hall' && !b.upgrade_of && !b.quarter_of);
  if (hallHere && !BUILDINGS[kind].claimless) {
    if (hallHere.house_id !== slime.house_id || t.owner_house_id !== slime.house_id) throw new LandError('not_owner');
    if (hallHere.status !== 'active') throw new LandError('cell_taken');
    if (!quarterKind(kind)) throw new LandError('not_in_quarter');
    const q = await quartersOf(db, hallHere);
    if (q.buildings.some((x) => x.kind === kind)) throw new LandError('quarter_kind');
    if (q.used >= q.max) throw new LandError('quarters_full', { max: q.max });
    return { t, mode: 'quarter', hall: hallHere };
  }
  if (BUILDINGS[kind].claimless) {
    // Шалаш (GDD §3.9.4): ничья или своя земля, без претензии на неё; до 3 у рода, один на клетку.
    if (t.owner_house_id && t.owner_house_id !== slime.house_id) throw new LandError('hut_owned');
    const huts = await land.listHouseHuts(db, slime.house_id);
    if (huts.some((h) => h.q === at.q && h.r === at.r)) throw new LandError('hut_here');
    if (huts.length >= LAND.hutsPerHouse) throw new LandError('hut_limit', { max: LAND.hutsPerHouse });
  } else if (BUILDINGS[kind].claims) {
    if (await require('./ruinsService').guardianOf(db, t.id)) throw new LandError('dungeon');
    // Своя земля без усадьбы (захвачена в войне, слой 9b) — тоже можно.
    const ownNoManor = t.owner_house_id === slime.house_id && !buildings.some((b) => b.kind === kind && b.status !== 'site');
    if (t.owner_house_id && !ownNoManor) throw new LandError('owned');
    if (buildings.some((b) => b.kind === kind && b.house_id === slime.house_id)) throw new LandError('already_site');
  } else {
    if (t.owner_house_id !== slime.house_id) throw new LandError('not_owner');
    // Добывающая постройка — только на клетке своей местности (GDD §3.9.4).
    if (!extractionSim.fitsTerrain(kind, cell.terrain)) throw new LandError('wrong_terrain', { terrains: extractionSim.terrainsFor(kind) });
    // Ресурс клетки уничтожен переработкой (GDD §3.9.9) — добывать здесь его нечем.
    if (cell.spoiled?.includes(BUILDINGS[kind].extract?.resource)) throw new LandError('spoiled');
    // Ратуша (слой 9d): одна на территорию, в лимит не входит и снимает его.
    const hall = buildings.find((b) => b.kind === 'town_hall' && !b.upgrade_of);
    if (BUILDINGS[kind].townHall && hall) throw new LandError('has_hall');
    if (!BUILDINGS[kind].townHall && !hall) {
      const others = buildings.filter((b) => !BUILDINGS[b.kind]?.claims && !BUILDINGS[b.kind]?.townHall && !BUILDINGS[b.kind]?.claimless && !b.upgrade_of);
      const max = buildingSim.buildingLimit((await require('./knowledgeService').has(db, slime.house_id, 'building_up')) ? SCIENCE.effects.extraBuildings : 0);
      if (others.length >= max) throw new LandError('limit', { max });
    }
  }
  // Шалаш клетку не занимает (GDD §3.9.4); остальным нужна свободная клетка.
  if (!BUILDINGS[kind].claimless && await land.cellOccupied(db, at.q, at.r)) throw new LandError('cell_taken');
  return { t, mode: 'cell', hall: null };
}

/** Заложить постройку на клетке слайма. На ничьей земле — только усадьба; на клетке ратуши — квартал. */
async function startSite(db, slime, kind) {
  const { t, mode, hall } = await siteCheck(db, slime, kind, { q: slime.q, r: slime.r }, { lock: true });
  const site = mode === 'quarter'
    ? await land.createBuilding(db, { territoryId: t.id, q: hall.q, r: hall.r, kind, houseId: slime.house_id, quarterOf: hall.id })
    : await land.createBuilding(db, { territoryId: t.id, q: slime.q, r: slime.r, kind, houseId: slime.house_id });
  // В журнал — для сводки рода («заложено: Шалаш»).
  await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'build.site', params: { kind } });
  await worldFeed.onSiteStarted(db, site, t);
  return site;
}

/**
 * Сдать на стройку материалы из сумки (стоя на её клетке). Помогать может любой род.
 * only = { type, quantity } — только этот материал и не больше quantity (null — сколько нужно);
 * без only — всё нужное.
 * @returns {Object<string, number>} сколько чего снесено
 */
async function deliver(db, slime, buildingId, only = null) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || b.status !== 'site') throw new LandError('not_site');
  if (b.q !== slime.q || b.r !== slime.r) throw new LandError('not_here');
  if (houseService.isWalking(slime)) throw new LandError('walking');
  const need = buildingSim.remainingNeed(b.kind, b.used, await land.siteStock(db, b.id));
  const have = await items.spendable(db, slime.id);
  const moved = {};
  for (const [type, n] of Object.entries(need)) {
    if (only && only.type !== type) continue;
    const q = Math.min(n, have[type] || 0, only?.quantity > 0 ? only.quantity : Infinity);
    if (q <= 0) continue;
    await items.takeFromInventory(db, slime.id, type, q);
    await land.addSiteStock(db, b.id, type, q);
    await land.addContribution(db, b.id, slime.id, type, q);
    moved[type] = q;
  }
  if (!Object.keys(moved).length) throw new LandError('nothing_needed');
  const owner = await players.getSlimeOwner(db, slime.id);
  await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'build.delivered', params: { kind: b.kind, moved } });
  // Чужая стройка — хозяину «тебе сдали материалы» (GDD §3.9.2, не чаще раза в N ч).
  const now = new Date();
  await require('./buildHelpService').notifyHelp(db, b, slime, 'delivered', { moved, now });
  await require('./buildHelpService').practiceHelp(db, b, slime, now); // «Поручения» за помощь (GDD §5.2)
  return moved;
}

/**
 * Сдать из сумки на содержание или ремонт постройки (GDD §3.9.5), стоя на её клетке; помогать
 * может любой род, как на стройке. Сначала набирается недельное содержание — собрано, запустение
 * снято; потом ремонт — собрано, прочность полная. Сдаётся только то, что нужно сейчас.
 * @returns {{ phase: 'upkeep'|'repair', moved: object, total: object, done: boolean, need: object, next: object|null }}
 *   need — сколько ещё нужно этой фазе; next — что собирать дальше (после снятого запустения — ремонт)
 */
async function restore(db, slime, buildingId, now = new Date()) {
  if (slime.state === 'dead') throw new LandError('dead');
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  const r = b && buildingSim.restoreNeed(b, await land.restoreStock(db, b.id));
  if (!r) throw new LandError('nothing_to_restore');
  if (b.q !== slime.q || b.r !== slime.r) throw new LandError('not_here');
  if (houseService.isWalking(slime)) throw new LandError('walking');
  const have = await items.spendable(db, slime.id);
  const moved = {};
  for (const [type, n] of Object.entries(r.need)) {
    const q = Math.min(n, have[type] || 0);
    if (q <= 0) continue;
    await items.takeFromInventory(db, slime.id, type, q);
    await land.addRestoreStock(db, b.id, type, q);
    moved[type] = q;
  }
  // Всё уже собрано раньше (сдавали на ремонт, а постройка ушла в запустение) — оплатить собранным.
  if (!Object.keys(moved).length && Object.keys(r.need).length) throw new LandError('nothing_needed', { phase: r.phase, need: r.need });
  const after = buildingSim.restoreNeed(b, await land.restoreStock(db, b.id));
  const done = !Object.keys(after.need).length;
  let next = null;
  if (done) {
    await land.takeRestoreStock(db, b.id, after.total);
    const durability = buildingSim.maxDurability(b);
    const fresh = r.phase === 'upkeep' ? { ...b, status: 'active' } : { ...b, durability };
    if (r.phase === 'upkeep') {
      await land.setStatus(db, b.id, 'active');
      await require('./husbandryService').begin(db, b, now); // стадо — заново (GDD §3.9.11)
    } else await land.setStatus(db, b.id, b.status, { durability });
    next = buildingSim.restoreNeed(fresh, await land.restoreStock(db, b.id));
  }
  return { phase: r.phase, moved, total: r.total, done, need: after.need, next };
}

/** Отменить стройку: снесённое — вкладчикам в сумки, стройплощадка исчезает. */
async function cancelSite(db, building, now, { reason = 'cancelled' } = {}) {
  for (const c of await land.listContributions(db, building.id)) {
    const s = await players.getSlime(db, c.slime_id);
    if (!s) continue;
    await items.addToInventory(db, s.id, { typeKey: c.type_key, quantity: c.quantity });
  }
  await land.clearSiteStock(db, building.id);
  await land.setStatus(db, building.id, 'cancelled');
  const owner = await db.query('SELECT user_id FROM houses WHERE id = $1', [building.house_id]);
  if (owner.rows[0]) {
    await events.enqueueMessage(db, {
      chatId: owner.rows[0].user_id,
      payload: { key: `build.${reason}`, params: {}, keys: { kind: `building.${building.kind}` } }
    });
  }
  return now;
}

/** Постройка готова. Усадьба делает род владельцем земли; чужие стройки усадеб отменяются. */
async function completeBuilding(db, building, now) {
  const def = BUILDINGS[building.kind];
  // Улучшение усадьбы (GDD §3.9.3a): замок, цитадель, дворец.
  if (def.upgradeOf === 'manor') {
    await land.clearSiteStock(db, building.id);
    if (!(await require('./seatService').completeUpgrade(db, building))) return;
    const t = await land.getTerritory(db, building.territory_id);
    await worldFeed.onBuilt(db, building, t);
    const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [building.house_id]);
    await events.enqueueMessage(db, {
      chatId: h.user_id,
      payload: {
        key: 'seat.done', localized: names(t), keys: { kind: `building.${building.kind}` }, params: {},
        joke: { key: 'journal.build_complete_manor', i: Math.floor(Math.random() * 1e6) }
      }
    });
    return;
  }
  // Улучшение ратуши (слой 9d): уровень — ратуше, стройплощадка закрывается.
  if (def.upgradeOf) {
    await land.clearSiteStock(db, building.id);
    await require('./settlementService').completeUpgrade(db, building);
    const t = await land.getTerritory(db, building.territory_id);
    await worldFeed.onBuilt(db, building, t, { level: def.level }); // поселение выросло
    const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [building.house_id]);
    await events.enqueueMessage(db, {
      chatId: h.user_id,
      payload: { key: 'settlement.upgraded', localized: names(t), keys: { size: `settlement.size_${def.level}` }, params: {} }
    });
    return;
  }
  await land.clearSiteStock(db, building.id);
  await land.setStatus(db, building.id, 'active', { completedAt: now, durability: def.durability });
  // Добывающая постройка: запас её ресурса на территории — сразу ×2 (GDD §3.9.4).
  if (def.extract) await require('../repositories/reserves').lockReserve(db, building.territory_id, def.extract.resource);
  await require('./husbandryService').begin(db, building, now); // первые животные или пустое поле (GDD §3.9.11)
  if (def.yard) await require('./worldService').spoilAll(db, building); // фермерская губит все ресурсы клетки
  // Перерабатывающая (GDD §3.9.9): губит случайный ресурс своей клетки.
  const spoiled = def.process ? await require('./worldService').spoilBy(db, building) : null;
  const t = await land.getTerritory(db, building.territory_id, { forUpdate: true });
  const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [building.house_id]);
  // Построил на захваченной земле — срок закрепления выполнен (слой 9b); на выкупленной нужна усадьба (GDD §3.9.3a).
  if (t.hold_until && t.owner_house_id === building.house_id && (def.claims || !(await require('./seatService').isBoughtHold(db, t)))) await db.query('UPDATE territories SET hold_until = NULL WHERE id = $1', [t.id]);
  if (def.claims && t.owner_house_id !== building.house_id) {
    await land.setOwner(db, t.id, building.house_id, now);
    await require('./ruinsService').clearOnClaim(db, t.id);
    for (const other of await land.listBuildings(db, t.id)) {
      // Шалаши на землю не претендуют — их стройки не отменяются.
      if (other.id !== building.id && other.status === 'site' && !BUILDINGS[other.kind]?.claimless) await cancelSite(db, other, now, { reason: 'lost_race' });
    }
    await worldFeed.onBuilt(db, building, t, { claimed: true });
    await worldFeed.announceTitles(db);
  } else if (def.townHall) {
    await worldFeed.onBuilt(db, building, t, { level: 1 }); // основано поселение
  } else {
    await worldFeed.onBuilt(db, building, t);
  }
  await events.enqueueMessage(db, {
    chatId: house.user_id,
    payload: {
      key: def.yard ? 'build.done_yard' : spoiled ? 'build.done_spoiled' : 'build.done', localized: names(t),
      keys: { kind: `building.${building.kind}`, ...(spoiled ? { resource: `item.${spoiled}` } : {}) }, params: {},
      // Шутка о готовом здании — своя у каждого (journal.build_complete_<здание>, без имени слайма).
      joke: { key: `journal.build_complete_${require('../sim/digest').buildJokeKind(building.kind)}`, i: Math.floor(Math.random() * 1e6) }
    }
  });
}

/**
 * Доступ чужого слайма к добыче на земле (GDD §3.8.1).
 * @returns {{ blocker: string|null, toll: {coin, amount, houseId}|null }}
 */
async function gatherAccess(db, cell, slime) {
  if (!cell?.territory_id) return { blocker: null, toll: null };
  const t = await land.getTerritory(db, cell.territory_id);
  if (!t.owner_house_id || t.owner_house_id === slime.house_id || t.access === 'open') return { blocker: null, toll: null };
  // Своя страна — свои (GDD §3.8.1, §3.8.4): на землях родов той же страны ни пошлины, ни запрета.
  const knowledge = require('./knowledgeService');
  if (await knowledge.rulerOf(db, t.owner_house_id) === await knowledge.rulerOf(db, slime.house_id)) return { blocker: null, toll: null };
  if (t.access === 'closed') return { blocker: 'land_closed', toll: null };
  const toll = { coin: t.toll_coin, amount: t.toll_amount, houseId: t.owner_house_id, territoryId: t.id };
  const have = (await items.spendable(db, slime.id))[toll.coin] || 0;
  return { blocker: have >= toll.amount ? null : 'toll_unpaid', toll };
}

/** Заплатить пошлину: монеты из казны рода добытчика — в казну владельца земли (GDD §4.4.1). */
async function payToll(db, slime, toll) {
  if (!(await items.takeFromInventory(db, slime.id, toll.coin, toll.amount))) throw new LandError('toll_unpaid');
  await houseService.income(db, toll.houseId, toll.territoryId, toll.coin, toll.amount);
}

/**
 * Действующая постройка на клетке слайма и может ли он ею пользоваться (GDD §3.9.4):
 * свой род — всегда; ownerOnly — только свой; чужим — по доступу земли (пошлина — платится).
 * @returns {{ building, def, usable: boolean, toll: object|null }|null}
 */
/** Доступ слайма к постройке на его клетке: свой род — да; ownerOnly — нет; иначе — по земле. */
async function hereOf(db, slime, b, cellAccess) {
  const def = BUILDINGS[b.kind];
  if (b.house_id === slime.house_id) return { building: b, def, usable: true, toll: null };
  if (def.ownerOnly) return { building: b, def, usable: false, toll: null };
  const access = await cellAccess();
  return { building: b, def, usable: !access.blocker, toll: access.toll };
}

/**
 * Действующие постройки на клетке слайма с доступом (на клетке ратуши — и кварталы, GDD §3.9.6).
 * @returns {{building, def, usable, toll}[]}
 */
async function buildingsHere(db, slime) {
  if (houseService.isWalking(slime)) return []; // уже ушёл — постройками клетки не пользуется
  let access = null;
  const cellAccess = async () => (access ||= await gatherAccess(db, await world.getCellInfo(db, slime.q, slime.r), slime));
  const out = [];
  for (const b of await land.buildingsAt(db, slime.q, slime.r)) {
    if (b.status === 'active' && BUILDINGS[b.kind]) out.push(await hereOf(db, slime, b, cellAccess));
  }
  return out;
}

/**
 * Постройка на клетке слайма. want — вид (строка) или условие (building, def) → boolean: на
 * клетке ратуши построек несколько (кварталы), нужная выбирается по нему; без want — основная.
 */
async function buildingHere(db, slime, want = null) {
  const match = typeof want === 'string' ? (b) => b.kind === want : want;
  const list = await buildingsHere(db, slime);
  return (match ? list.find((h) => match(h.building, h.def)) : list[0]) || null;
}

/** Земля рода без вдохновения больше 3 дней становится ничьей (пока господ нет — слой 9). */
async function checkLand(db, now) {
  let lost = 0;
  // Срок закрепления вышел, своего не построено — земля ничья (слой 9b).
  const { rows: held } = await db.query('SELECT * FROM territories WHERE hold_until IS NOT NULL AND hold_until <= $1', [now]);
  for (const t of held) {
    await db.query('UPDATE territories SET hold_until = NULL WHERE id = $1', [t.id]);
    await unclaim(db, t, now);
    lost++;
  }
  // Руины старше 7 дней — данжи (слой 9d-2).
  await require('./ruinsService').checkRuins(db, now);
  // Шалаши старше недели сносятся сами (GDD §3.9.4) — и в тестовом режиме вдохновения тоже.
  await houseService.expireHuts(db, now);
  if (inspirationSim.testMode()) return lost;
  for (const t of await land.listOwnedTerritories(db)) {
    const { rows: [h] } = await db.query(
      'SELECT max(inspired_until) AS until FROM slimes WHERE house_id = $1',
      [t.owner_house_id]
    );
    const until = h.until ? new Date(h.until).getTime() : 0;
    if (until > now.getTime() - LAND.unclaimAfterDays * DAY) continue;
    // На аукционе — не трогаем, пока идут торги.
    const { rows: onAuction } = await db.query("SELECT 1 FROM auction_lots WHERE territory_id = $1 AND status = 'open'", [t.id]);
    if (onAuction.length) continue;
    // Конфискация (GDD §3.8.2; слой 9a): у вассала земля уходит господину, у правителя — ничья,
    // а его вассалы становятся независимыми.
    const { rows: [house] } = await db.query('SELECT liege_house_id FROM houses WHERE id = $1', [t.owner_house_id]);
    if (house?.liege_house_id) {
      await realmService.transferTerritory(db, t.id, house.liege_house_id, now);
      await realmService.notifyHouse(db, house.liege_house_id, 'realm.confiscated', { territory: t.name_ru });
      const { rows: [own] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [t.owner_house_id]);
      if (own) await events.enqueueMessage(db, { chatId: own.user_id, payload: { key: 'land.lost', localized: names(t), params: {} } });
    } else {
      await unclaim(db, t, now);
      await realmService.releaseVassals(db, t.owner_house_id);
    }
    lost++;
  }
  return lost;
}

async function unclaim(db, t, now) {
  const houseId = t.owner_house_id;
  for (const b of await land.listBuildings(db, t.id)) {
    if (BUILDINGS[b.kind]?.claimless) continue; // шалаш остаётся своему роду
    if (b.status === 'site') await cancelSite(db, b, now);
    else await land.setStatus(db, b.id, 'abandoned', { at: now });
  }
  await land.setOwner(db, t.id, null, now);
  const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [houseId]);
  if (house) {
    await events.enqueueMessage(db, { chatId: house.user_id, payload: { key: 'land.lost', localized: names(t), params: {} } });
  }
  await worldFeed.onLandLost(db, t, houseId);
  await worldFeed.announceTitles(db);
}

/** Поставить проверку земли, если её нет (запуск worker'а). */
async function scheduleLandCheck(db, now) {
  const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [LAND_CHECK_EVENT]);
  if (rows.length) return false;
  await events.scheduleEvent(db, { type: LAND_CHECK_EVENT, dueAt: new Date(now.getTime() + LAND.checkHours * 3600 * 1000), payload: {} });
  return true;
}

/** Запрет ПК на своей земле (GDD §3.11; слой 8c): только владелец территории. @returns {boolean} */
async function setPkForbidden(db, slime, territoryId, on) {
  const t = await land.getTerritory(db, territoryId, { forUpdate: true });
  if (!t || t.owner_house_id !== slime.house_id) return false;
  await db.query('UPDATE territories SET pk_forbidden = $2 WHERE id = $1', [territoryId, on]);
  return true;
}

async function handleLandCheckEvent(db, event, now) {
  await checkLand(db, now);
  await events.scheduleEvent(db, { type: LAND_CHECK_EVENT, dueAt: new Date(now.getTime() + LAND.checkHours * 3600 * 1000), payload: {} });
  return 'done';
}

module.exports = {
  LandError, startSite, siteCheck, deliver, restore, cancelSite, completeBuilding, gatherAccess, payToll, checkLand, buildingHere,
  scheduleLandCheck, handleLandCheckEvent, LAND_CHECK_EVENT, buildingsHere, quarterKind, quartersOf, setPkForbidden
};
