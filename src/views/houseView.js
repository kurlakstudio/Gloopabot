'use strict';

// Read-модель экрана «👪 Род» (GDD §3.7, §3.8.1, §3.9, §3.14, §8.3, §8.7, §13.8): слаймы рода и имя
// рода, значки, новый слайм; владения (постройки и стройки по территориям, должности, склады, запас
// рода); земля клетки (владелец, доступ, постройки, что можно заложить); карточка постройки (прочность,
// содержание, ночлег, склад с содержимым, стройка с потребностями, должность с заявками). Числа и
// ключи — без текста; имена территорий — данные мира ({ ru, en }).

const coords = require('../sim/coords');
const { markOf } = require('./slimeMark');
const hex = require('../sim/hex');
const buildingSim = require('../sim/building');
const extractionSim = require('../sim/extraction');
const holdingsSim = require('../sim/holdings');
const { processOf } = require('../sim/processing');
const husbandry = require('../services/husbandryService');
const inspirationSim = require('../sim/inspiration');
const players = require('../repositories/players');
const items = require('../repositories/items');
const land = require('../repositories/land');
const world = require('../repositories/world');
const jobs = require('../repositories/jobs');
const inspirationRepo = require('../repositories/inspiration');
const holdingsService = require('../services/holdingsService');
const bellService = require('../services/bellService');
const { BELL } = require('../constants/bell');
const treasury = require('../repositories/treasury');
const houseService = require('../services/houseService');
const jobService = require('../services/jobService');
const landService = require('../services/landService');
const { starterExit } = require('../services/starterExitService');
const { sectorOf } = require('../handlers/map-describe');
const { BUILDINGS, LAND, TAVERN } = require('../constants/buildings');
const { JOBS } = require('../constants/jobs');
const { SLIME_EMOJI, SLIME_EMOJI_SET } = require('../constants/slimes');
const renames = require('../services/renameService');
const { RECIPES } = require('../constants/recipes');
const { GEAR } = require('../constants/equipment');
const equipment = require('../sim/equipment');
const { categoryOf } = require('../sim/itemOrder');
const { gearBonusOf } = require('./itemsView');
const { gearOf, bagOf } = require('./summaryView');
const { demolishable, refundOf } = require('../services/demolishService');
const seatService = require('../services/seatService');
const { RENAME } = require('../constants/renames');
const { activityOf, resolveSlime, unlockedFor, tutorialOf, slimeCore, statusOf, freeForWork, buildingGroup } = require('./common');

const named = (ru, en) => ({ ru: ru ?? null, en: en ?? null });
const here = (a, b) => Number(a.q) === Number(b.q) && Number(a.r) === Number(b.r);
const place = (b) => ({ q: b.q, r: b.r, xy: coords.display(b.q, b.r) });

/** Стопка склада или сумки: id, вид, категория, число, качество, мастер; у снаряжения — прочность и бонус. */
function stackOf(it) {
  return {
    id: Number(it.id), typeKey: it.type_key, category: categoryOf(it.type_key), quantity: Number(it.quantity), quality: it.quality ?? null, makerName: it.maker_name || null, equippedSlot: it.equipped_slot || null,
    ...(GEAR[it.type_key] ? { durability: equipment.shownDurability(it.durability), durMax: equipment.maxDurability(it), bonus: gearBonusOf(it.type_key, it.quality) } : {})
  };
}

/** Должность постройки для списков: работник, норма за сутки, долг, заявки. */
function jobBrief(j, now) {
  if (!j) return null;
  return {
    id: Number(j.id), post: j.post, slimeId: j.slime_id == null ? null : Number(j.slime_id), workerName: j.worker_name || null,
    hours: holdingsSim.quotaHours(j, now), quota: JOBS.quotaMinutes / 60, debt: Number(j.debt) || 0, salaryCoin: j.salary_coin, apps: Number(j.apps) || 0
  };
}

function buildingBrief(b, slime, now) {
  return {
    id: Number(b.id), kind: b.kind, look: buildingSim.shownKind(b), name: b.name || null, status: b.status, ...place(b), steps: hex.distance(slime, b), here: here(b, slime),
    pct: b.status === 'site' ? Math.floor(buildingSim.progress(b.kind, b.used || {}) * 100) : null,
    stalled: holdingsSim.stalled(b), job: jobBrief(b.job, now),
    raiders: (b.raiders || []).map((x) => ({ name: x.name, emoji: x.emoji, houseName: x.houseName, endsAt: x.endsAt }))
  };
}

// ── Слаймы рода ───────────────────────────────────────────────────────────────

/** Слаймы рода (GDD §8.3): кто, где, состояние, значок; статус нового слайма; набор значков. */
async function slimesOf(db, slimes, house, { now, inspiration }) {
  const list = [];
  for (const s of slimes) {
    const cell = await world.getCellInfo(db, s.q, s.r);
    const job = await jobs.jobOfSlime(db, s.id);
    list.push({
      id: Number(s.id), name: s.name, emoji: s.emoji || null, state: s.state, afk: Boolean(s.afk), activityType: s.activity?.type || null, ...markOf(s, now),
      hold: Boolean(s.hold), autoplay: Boolean(s.autoplay_since && !s.hold), activity: activityOf(s.activity), gear: await gearOf(db, s.id), bag: await bagOf(db, s.id),
      ...place(s), terrain: cell?.terrain || null, territory: named(cell?.territory_ru, cell?.territory_en), region: named(cell?.region_ru, cell?.region_en),
      status: statusOf(s, now), inspired: inspirationSim.testMode() || inspirationSim.isActive(s, now),
      job: job ? { post: job.post, kind: job.kind, ...place(job) } : null
    });
  }
  return {
    id: Number(house.id), name: house.name || null, nameRules: await renames.rules(db, house.id, renames.housePrice(house)),
    slimes: list, nextSlime: inspiration ? await inspiration.nextSlimeStatus(db, house.id) : null,
    emojis: [...SLIME_EMOJI], emojiSet: SLIME_EMOJI_SET
  };
}

/** Колокол рода (GDD §3.5.11): цена, когда можно, куда и кого звать. */
async function bellOf(db, houseId, now) {
  const readyAt = await bellService.nextAt(db, houseId, now);
  return {
    cost: BELL.cost.amount, coin: BELL.cost.coin, have: await treasury.count(db, houseId, BELL.cost.coin), hours: BELL.cooldownHours, wait: BELL.waitMinutes,
    readyAt: readyAt ? readyAt.toISOString() : null,
    points: (await bellService.points(db, houseId)).map((p) => ({ key: p.key, kind: p.kind, look: p.look || null, name: p.name, territory: named(p.name_ru, p.name_en), xy: coords.display(p.q, p.r) })),
    slimes: (await bellService.candidates(db, houseId)).map(({ slime: s, reason }) => ({ id: Number(s.id), name: s.name, emoji: s.emoji || null, reason }))
  };
}

// ── Владения ──────────────────────────────────────────────────────────────────

/** «Владения рода» (GDD §8.7) для сайта и бота: территории с постройками, что требует внимания, склады, запас. */
async function holdingsOf(db, slime, now) {
  const o = await holdingsService.overview(db, slime.house_id, slime, now);
  return {
    territories: o.territories.map((t) => ({ territoryId: t.territoryId, name: named(t.ru, t.en), buildings: t.buildings.map((b) => buildingBrief(b, slime, now)) })),
    attention: o.attention,
    upkeep: o.upkeep, // содержание построек и дорог рода в неделю
    roads: o.roads, // сколько действующих дорог содержит род
    storages: o.storages.map((s) => ({ id: Number(s.building.id), kind: s.building.kind, look: buildingSim.shownKind(s.building), name: s.building.name || null, ...place(s.building), steps: hex.distance(slime, s.building), types: s.types, max: s.max })),
    coins: o.coins.map((c) => ({ typeKey: c.type_key, quantity: Number(c.quantity) }))
  };
}

// ── Земля клетки ──────────────────────────────────────────────────────────────

/** Виды построек, которые можно заложить здесь: своя земля — все обычные; клетка ратуши — кварталы. */
function kindsFor({ quarters, terrain = null, spoiled = [] }) {
  const out = [];
  for (const [kind, def] of Object.entries(BUILDINGS)) {
    if (def.claims || def.upgradeOf || def.disabled || def.claimless) continue;
    if (!extractionSim.fitsTerrain(kind, terrain)) continue; // добывающая — только на своей местности (GDD §3.9.4)
    if (spoiled.includes(def.extract?.resource)) continue; // ресурс клетки уничтожен (GDD §3.9.9)
    if (quarters && (!landService.quarterKind(kind) || quarters.buildings.some((b) => b.kind === kind))) continue;
    out.push({ kind, cost: def.cost, builder: def.builder, group: buildingGroup(def) });
  }
  return out;
}

/** Земля территории, где стоит слайм (GDD §3.8.1): владелец и доступ, постройки, что можно заложить. */
async function landOf(db, slime) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  if (!cell?.territory_id) return { territoryId: null, name: named(null, null), starterZone: Boolean(cell?.is_starter_zone), owner: null, buildings: [], can: {}, kinds: [], exit: null, tolls: [], hutAsk: null };
  const t = await land.getTerritory(db, cell.territory_id);
  const info = await land.ownerInfo(db, t.id);
  const mine = Number(info?.owner_house_id) === Number(slime.house_id);
  const buildings = (await land.listBuildings(db, t.id)).map((b) => ({
    id: Number(b.id), kind: b.kind, look: buildingSim.shownKind(b), status: b.status, ...place(b), here: here(b, slime), own: Number(b.house_id) === Number(slime.house_id),
    houseId: Number(b.house_id), houseName: b.house_name || null, pct: b.status === 'site' ? Math.floor(buildingSim.progress(b.kind, b.used || {}) * 100) : null
  }));
  const occupied = await land.cellOccupied(db, slime.q, slime.r);
  const ownHut = buildings.some((b) => b.kind === 'hut' && b.own && b.here);
  const hall = cell.is_town ? (await land.buildingsAt(db, slime.q, slime.r)).find((b) => b.kind === 'town_hall' && !b.upgrade_of && !b.quarter_of && b.status === 'active' && Number(b.house_id) === Number(slime.house_id)) : null;
  const quarters = hall ? await landService.quartersOf(db, hall) : null;
  const free = !cell.is_starter_zone && !info?.owner_house_id;
  const ownManorSite = buildings.some((b) => b.kind === 'manor' && b.status === 'site' && b.own);
  const can = {
    hut: !ownHut && (cell.is_starter_zone || free || mine),
    // Ничья земля — или своя без усадьбы: захваченная или выкупленная (GDD §3.8.5, §3.9.3a).
    manor: !cell.is_starter_zone && (free || (mine && !buildings.some((b) => b.kind === 'manor'))) && !occupied && !ownManorSite,
    building: mine && !cell.is_starter_zone && (quarters ? quarters.used < quarters.max : !occupied),
    access: mine && !cell.is_starter_zone
  };
  const huts = await land.listHouseHuts(db, slime.house_id);
  const ask = buildingSim.hutPrompt(huts, slime, LAND.hutsPerHouse);
  const exit = cell.is_starter_zone ? await starterExit(db, slime) : null;
  return {
    territoryId: Number(t.id), name: named(cell.territory_ru, cell.territory_en), starterZone: Boolean(cell.is_starter_zone), town: Boolean(cell.is_town),
    owner: info?.owner_house_id ? { houseId: Number(info.owner_house_id), name: info.house_name || null, own: mine, access: info.access, tollCoin: info.toll_coin, tollAmount: info.toll_amount, realm: info.realm_name || null, pkForbidden: Boolean(t.pk_forbidden) } : null,
    buildings, can,
    kinds: can.building ? kindsFor({ quarters, terrain: cell.terrain, spoiled: cell.spoiled }) : [],
    quarters: quarters ? { used: quarters.used, max: quarters.max } : null,
    // Куда идти к выходу — как bearing у бота: сосед — направление, дальше — сектор.
    exit: exit ? { ...place(exit), steps: hex.distance(slime, exit), dir: hex.distance(slime, exit) === 1 ? hex.directionTo(slime, exit) : sectorOf(slime, exit) } : null,
    tolls: mine ? (await inspirationRepo.listStock(db, slime.house_id)).filter((x) => x.type_key.startsWith('coin_')).map((c) => ({ typeKey: c.type_key, quantity: Number(c.quantity) })) : [],
    hutAsk: ask.ask ? {
      atLimit: ask.atLimit, canNew: ask.canNew, max: LAND.hutsPerHouse,
      huts: await Promise.all(huts.map(async (h) => ({ id: Number(h.id), status: h.status, ...place(h), pct: h.status === 'site' ? Math.floor(buildingSim.progress(h.kind, h.used || {}) * 100) : null, stock: h.status === 'site' ? await land.siteStock(db, h.id) : null })))
    } : null,
    choices: { accessModes: [...LAND.accessModes], tollCoins: [...LAND.tollCoins], tollAmounts: [...LAND.tollAmounts] }
  };
}

// ── Карточка постройки ────────────────────────────────────────────────────────

/** Склад постройки: содержимое, ячейки, можно ли брать и класть отсюда, сумка для «положить». */
async function storageOf(db, slime, b, mine) {
  if (!holdingsService.STORAGE_KINDS.includes(b.kind) || !mine || !['active', 'neglected'].includes(b.status)) return null;
  const content = (await houseService.listStorage(db, b.id)).map(stackOf);
  const usable = b.status === 'active' && Boolean(await houseService.storageHere(db, slime, b.id));
  return {
    content, types: new Set(content.map((i) => i.typeKey)).size, max: await houseService.storageSlots(db, b), usable,
    accepts: houseService.storageOnly(b) ? null : houseService.ACCEPT_KINDS.map((typeKey) => ({ typeKey, accept: houseService.storageAccepts(b, typeKey) })),
    only: houseService.storageOnly(b), // склад добывающей и перерабатывающей постройки — только свои виды (GDD §3.9.4, §3.9.9)
    inventory: usable ? (await items.listInventory(db, slime.id)).filter((i) => !i.equipped_slot && houseService.storageFits(b, i.type_key)).map(stackOf) : []
  };
}

/** Стройплощадка: прогресс, строитель, по каждому материалу — вложено, на стройке, нужно, в сумке. */
async function siteOf(db, slime, b) {
  if (b.status !== 'site') return null;
  const stock = await land.siteStock(db, b.id);
  const have = await items.spendable(db, slime.id);
  const def = BUILDINGS[b.kind];
  return {
    pct: Math.floor(buildingSim.progress(b.kind, b.used || {}) * 100), builder: def.builder,
    need: Object.entries(def.cost).map(([type, total]) => ({ type, used: Number(b.used?.[type]) || 0, stock: stock[type] || 0, total, have: have[type] || 0 }))
  };
}

/** Должность постройки (GDD §3.14): требования, оклад, работник или заявки; свои слаймы без работы — кандидаты. */
async function jobOf(db, slime, b, mine, now) {
  const def = jobService.postOf(b);
  if (!def) return null;
  const job = await jobService.liveJob(db, await jobs.jobOfBuilding(db, b.id), now);
  const out = {
    post: def.post, skill: def.skill || null, perk: def.perk || null, defaultMin: def.minPractice, craft: Boolean(def.craft),
    choices: { practiceSteps: JOBS.practiceSteps.filter((p) => p >= def.minPractice), salaryAmounts: [...JOBS.salaryAmounts], orderCounts: [...JOBS.orderCounts] },
    job: null, myApplication: false
  };
  if (!job) return out;
  out.job = {
    id: Number(job.id), minPractice: Number(job.min_practice), salaryCoin: job.salary_coin, salaryAmount: Number(job.salary_amount), slimeId: job.slime_id == null ? null : Number(job.slime_id),
    workerName: null, workerHouse: null, workerRealm: null, debt: Number(job.debt) || 0,
    hours: holdingsSim.quotaHours(job, now), quota: JOBS.quotaMinutes / 60,
    order: def.craft ? { recipe: RECIPES[job.order_recipe] ? job.order_recipe : null, left: Number(job.order_left) || 0, recipes: jobService.orderRecipes(def.post).map((key) => ({ key, output: RECIPES[key].output, inputs: RECIPES[key].inputs })) } : null,
    applications: [], candidates: []
  };
  if (job.slime_id) {
    // Работник — с родом и страной (GDD §3.14.1).
    const w = await players.getSlime(db, job.slime_id);
    out.job.workerName = w?.name || null;
    if (w) {
      const sign = await jobService.signOf(db, w.house_id);
      out.job.workerHouse = sign.house;
      out.job.workerRealm = sign.realm;
    }
  }
  if (mine && !job.slime_id) {
    for (const a of await jobs.pendingApplications(db, job.id, jobService.applicationsSince(now))) {
      out.job.applications.push({
        id: Number(a.id), slimeId: Number(a.slime_id), name: a.slime_name, houseName: a.house_name || null,
        realmName: (await jobService.signOf(db, a.house_id)).realm,
        practice: def.skill ? Math.floor(Number((await items.getSkill(db, a.slime_id, def.skill)).practice)) : null
      });
    }
    for (const s of await players.listSlimesOfHouse(db, slime.house_id)) {
      if (!(await jobs.jobOfSlime(db, s.id))) out.job.candidates.push({ id: Number(s.id), name: s.name, emoji: s.emoji || null });
    }
  } else if (!mine && !job.slime_id) {
    const my = await jobs.pendingOfSlime(db, slime.id, jobService.applicationsSince(now));
    out.myApplication = Boolean(my && Number(my.job_id) === Number(job.id));
  }
  return out;
}

/** Ночлег постройки: занято мест, своё ли убежище слайма, цена комнаты. */
async function shelterOf(db, slime, b, mine, now) {
  const def = BUILDINGS[b.kind];
  if (!def?.shelter) return null;
  const my = await houseService.shelterOf(db, slime.id);
  const own = Number(my?.building_id) === Number(b.id);
  const home = houseService.HOME_KINDS.includes(b.kind);
  const price = def.shelter.rent ? houseService.tavernPrice(b) : null;
  return {
    occupants: await houseService.occupants(db, b.id, now), capacity: def.shelter.capacity, home,
    residents: mine ? await houseService.residents(db, b.id, now) : [], // кто живёт — только в своей постройке
    mine: own ? { until: my.paid_until ? new Date(my.paid_until).toISOString() : null } : null,
    rent: price ? { coin: price.coin, price: price.price, forMe: !(home && mine), choices: { coins: [...LAND.tollCoins], prices: [...TAVERN.prices] } } : null
  };
}

/**
 * Действия карточки постройки: взять/положить — на месте у своего склада; стройка — сдать и строить
 * на клетке (чужая — тоже, GDD §3.9.2), отменить — своя; ночлег — заселиться/снять на месте, цена — владельцу;
 * должность — открыть/условия/нанять/уволить/закрыть владельцу, заявка — чужому на месте, уволиться — работнику.
 */
function buildingActions(slime, m, unlocked) {
  const a = [];
  const free = freeForWork(slime);
  if (m.own && m.status !== 'abandoned' && unlocked('holdings')) a.push({ name: 'building_name', id: m.id }); // GDD §3.9.8
  if (m.own && unlocked('holdings')) for (const r of m.shelter?.residents || []) if (!r.guest && !r.until) a.push({ name: 'evict', id: m.id, residentId: r.id, residentName: r.name });
  if (m.site) {
    if (m.here && unlocked('land')) {
      if (m.site.need.some((n) => n.have > 0 && n.used + n.stock < n.total)) a.push({ name: 'site_deliver', id: m.id, foreign: !m.own });
      if (free && m.site.need.some((n) => n.used < n.total) && m.site.need.some((n) => n.stock > 0)) a.push({ name: 'build', id: m.id, kind: m.kind, foreign: !m.own });
    }
    if (m.own && unlocked('land')) a.push({ name: 'site_cancel', id: m.id });
    return a;
  }
  if (m.storage && unlocked('storage')) { // издалека тоже (GDD §4.4.2)
    for (const it of m.storage.content) a.push({ name: 'storage_discard', storageId: m.id, itemId: it.id, typeKey: it.typeKey, quality: it.quality, max: it.quantity });
    for (const x of m.storage.accepts || []) a.push({ name: 'storage_accept', storageId: m.id, typeKey: x.typeKey, accept: !x.accept });
  }
  if (m.storage?.usable && unlocked('storage')) {
    for (const it of m.storage.content) a.push({ name: 'storage_take', storageId: m.id, itemId: it.id, typeKey: it.typeKey, quality: it.quality, max: it.quantity });
    for (const it of m.storage.inventory) a.push({ name: 'storage_put', storageId: m.id, itemId: it.id, typeKey: it.typeKey, quality: it.quality, max: it.quantity });
    if (m.storage.inventory.length) {
      a.push({ name: 'storage_put_all', storageId: m.id, mode: 'all' });
      a.push({ name: 'storage_put_all', storageId: m.id, mode: 'nofood' });
    }
  }
  if (m.own && unlocked('land')) for (const x of m.process?.choices || []) if (x !== m.process.recipe) a.push({ name: 'building_product', id: m.id, product: x, output: RECIPES[x].output });
  if (m.yard && m.own && unlocked('land')) {
    if (m.here && free && m.status === 'active') for (const op of m.yard.ops) a.push({ name: 'yard_op', id: m.id, op });
    if (m.yard.keep && m.yard.keep.max > m.yard.keep.min) a.push({ name: 'yard_keep', id: m.id });
    for (const animal of m.yard.choices) a.push({ name: 'yard_animal', id: m.id, animal });
  }
  if (m.shelter && m.status === 'active') {
    if (m.shelter.home && m.own && m.here && !m.shelter.mine) a.push({ name: 'settle', id: m.id });
    if (m.shelter.rent?.forMe && m.here) a.push({ name: 'rent', id: m.id, coin: m.shelter.rent.coin, price: m.shelter.rent.price });
    if (m.shelter.rent && m.own) a.push({ name: 'room_price', id: m.id });
  }
  if (m.jobPost && unlocked('shift')) {
    const j = m.jobPost.job;
    if (!j) {
      if (m.own && m.status === 'active') a.push({ name: 'job_open', buildingId: m.id, post: m.jobPost.post });
    } else if (m.own) {
      a.push({ name: 'job_terms', jobId: j.id });
      if (j.order) a.push({ name: 'job_order', jobId: j.id });
      if (j.slimeId) a.push({ name: 'job_fire', jobId: j.id, workerName: j.workerName });
      else {
        for (const ap of j.applications) a.push({ name: 'job_decide', applicationId: ap.id, slimeName: ap.name });
        for (const c of j.candidates) a.push({ name: 'job_hire_own', jobId: j.id, workerId: c.id, workerName: c.name });
        a.push({ name: 'job_close', jobId: j.id });
      }
    } else if (!j.slimeId && m.here && !m.jobPost.myApplication) a.push({ name: 'job_apply', jobId: j.id, post: m.jobPost.post });
    if (j && Number(j.slimeId) === Number(slime.id)) {
      a.push({ name: 'job_quit' });
      if (m.here && free) a.push({ name: 'shift', post: m.jobPost.post });
    }
  }
  if (!m.here && m.own) a.push({ name: 'goto', target: `b${m.id}`, kind: 'building', q: m.q, r: m.r, steps: m.steps });
  if (m.seat && !m.seat.blocked && m.here && slime.state !== 'dead' && unlocked('land')) a.push({ name: 'seat_upgrade', id: m.id, kind: m.seat.kind });
  // Снос (GDD §3.9.7): своя постройка, кроме усадьбы и ратуши; издалека.
  if (m.own && unlocked('land') && demolishable({ kind: m.kind, status: m.status, upgrade_of: null })) a.push({ name: 'demolish', id: m.id, kind: m.kind, refund: refundOf(m.kind) });
  return a;
}

/** Цена следующего названия постройки и сколько монет в казне (GDD §3.9.8, §4.2). */
async function buildingNameRules(db, b) {
  return { price: renames.buildingPrice(b), have: await treasury.count(db, b.house_id, RENAME.coin) };
}

/** Карточка постройки или стройки для слайма; чужая — тоже (без склада и заявок хозяина). null — нет такой. */
async function buildingModel(db, slime, buildingId, { now = new Date(), unlocked = () => true } = {}) {
  const b = await land.getBuilding(db, buildingId);
  if (!b || ['cancelled', 'ruined'].includes(b.status)) return null;
  const def = BUILDINGS[b.kind] || {};
  const mine = Number(b.house_id) === Number(slime.house_id);
  const t = await land.getTerritory(db, b.territory_id);
  const houseName = mine ? null : (await db.query('SELECT name FROM houses WHERE id = $1', [b.house_id])).rows[0]?.name || null;
  const m = {
    now: now.toISOString(), slime: slimeCore(slime, now),
    id: Number(b.id), kind: b.kind, look: buildingSim.shownKind(b), name: mine ? b.name || null : null, nameMax: LAND.nameMax,
    nameRules: mine ? await buildingNameRules(db, b) : null, status: b.status, ...place(b), steps: hex.distance(slime, b), here: here(b, slime), own: mine, houseId: Number(b.house_id), houseName,
    territory: { id: Number(b.territory_id), name: named(t?.name_ru, t?.name_en) },
    durability: b.status === 'site' ? null : { value: Number(b.durability ?? buildingSim.maxDurability(b)) || 0, max: buildingSim.maxDurability(b) || 0 },
    upkeep: def.upkeep || null,
    harm: b.status === 'site' ? null : await houseService.harmOf(db, b), // вред переработки (GDD §3.9.9)
    process: b.status === 'site' ? null : processOf(b), // что делает переработка (GDD §3.9.9)
    yard: husbandry.model(b, now), // поле или стадо (GDD §3.9.11)
    hutUntil: b.kind === 'hut' && b.completed_at ? new Date(new Date(b.completed_at).getTime() + LAND.hutDays * 24 * 3600 * 1000).toISOString() : null,
    seat: mine && b.kind === 'manor' && b.status !== 'site' ? await seatService.nextStep(db, b) : null, // следующая ступень (GDD §3.9.3a)
    shelter: b.status === 'site' ? null : await shelterOf(db, slime, b, mine, now),
    storage: await storageOf(db, slime, b, mine),
    site: await siteOf(db, slime, b),
    jobPost: b.status === 'site' ? null : await jobOf(db, slime, b, mine, now),
    // Ратуша, библиотека, рынок, доска — в боте (этапы 6–7 сайта).
    features: ['townHall', 'library', 'market', 'board', 'station', 'workshop'].filter((f) => def[f])
  };
  m.actions = buildingActions(slime, m, unlocked);
  return m;
}

// ── Действия экрана рода ──────────────────────────────────────────────────────

/** Действия экрана «Род»: имя рода, значки, новый слайм; заложить; доступ (владельцу). */
function houseActions(slime, { house, land: l }, unlocked) {
  const a = [];
  if (unlocked('slimes')) {
    a.push({ name: 'house_rename' });
    a.push({ name: 'bell_ring' }); // колокол (GDD §3.5.11)
    for (const s of house.slimes) a.push({ name: 'slime_emoji', slimeId: s.id });
    if (house.nextSlime && !house.nextSlime.full) a.push({ name: 'slime_new', ready: house.nextSlime.ok });
  }
  if (unlocked('land') && l && freeForWork(slime) && slime.state !== 'dead') {
    if (l.can.hut) a.push({ name: 'site_new', kind: 'hut', cost: BUILDINGS.hut.cost, ask: Boolean(l.hutAsk) });
    if (l.can.manor) a.push({ name: 'site_new', kind: 'manor', cost: BUILDINGS.manor.cost });
    for (const k of l.kinds) a.push({ name: 'site_new', kind: k.kind, cost: k.cost, quarter: Boolean(l.quarters) });
  }
  if (unlocked('land') && l?.can.access) {
    a.push({ name: 'land_access', territoryId: l.territoryId });
    a.push({ name: 'land_pk', territoryId: l.territoryId, forbidden: Boolean(l.owner?.pkForbidden) });
  }
  if (l?.exit && unlocked('goto')) a.push({ name: 'goto', target: 'exit', kind: 'exit', ...l.exit, steps: hex.distance(slime, l.exit) });
  return a;
}

/** Модель «Род» для слайма. unlocked(feature) — путь новичка; inspiration — сервис (статус нового слайма). */
async function houseModel(db, slime, { now = new Date(), unlocked = () => true, user = null, house = null, inspiration = null } = {}) {
  if (!unlocked('holdings') && !unlocked('slimes') && !unlocked('land')) {
    return { now: now.toISOString(), locked: tutorialOf(user) || { step: 'digest', n: 8, total: 8 }, slime: slimeCore(slime, now) };
  }
  const slimes = await players.listSlimesOfHouse(db, slime.house_id);
  const h = house || (await db.query('SELECT * FROM houses WHERE id = $1', [slime.house_id])).rows[0];
  const m = {
    now: now.toISOString(), locked: null, slime: slimeCore(slime, now),
    house: unlocked('slimes') ? await slimesOf(db, slimes, h, { now, inspiration }) : null,
    bell: unlocked('slimes') ? await bellOf(db, slime.house_id, now) : null,
    holdings: unlocked('holdings') ? await holdingsOf(db, slime, now) : null,
    land: unlocked('land') ? await landOf(db, slime) : null
  };
  m.actions = houseActions(slime, { house: m.house || { slimes: [], nextSlime: null }, land: m.land }, unlocked);
  return m;
}

/** Экран «Род» для игрока: слайм рода по slimeId. Рода без слаймов — null. */
async function houseView(db, { user, house }, slimeId, { now = new Date(), inspiration = null } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return houseModel(db, slime, { now, unlocked: unlockedFor(user), user, house, inspiration });
}

/** Карточка постройки для игрока: с точки зрения слайма рода по slimeId. */
async function buildingView(db, { user, house }, slimeId, buildingId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return buildingModel(db, slime, buildingId, { now, unlocked: unlockedFor(user) });
}

module.exports = { houseView, houseModel, houseActions, buildingView, buildingModel, buildingActions, holdingsOf, landOf, slimesOf, kindsFor };
