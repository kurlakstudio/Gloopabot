'use strict';

// Указы правителя (GDD §3.15): издать, отменить и собрать для слайма сценарий указа — его
// выполняет обычный движок АФК (ступень «Указ» в behavior.decide, §3.15.2). Функции — в
// транзакции (или пуле) вызывающего.

const realm = require('../repositories/realm');
const events = require('../repositories/events');
const treasury = require('../repositories/treasury');
const world = require('../repositories/world');
const worldService = require('./worldService');
const houseService = require('./houseService');
const waypointService = require('./waypointService');
const land = require('../repositories/land');
const reserves = require('../repositories/reserves');
const items = require('../repositories/items');
const players = require('../repositories/players');
const hex = require('../sim/hex');
const buildingSim = require('../sim/building');
const gathering = require('../sim/gathering');
const combatSim = require('../sim/combat');
const equipment = require('../sim/equipment');
const { DECREES } = require('../constants/decrees');
const { BUILDINGS } = require('../constants/buildings');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES } = require('../constants/recipes');
const { FOODS } = require('../constants/items');
const { GEAR } = require('../constants/equipment');
const { MONSTERS } = require('../constants/monsters');
const { GAME } = require('../constants/world');
const needs = require('../sim/needs');
const { isPassable } = require('../sim/terrain');
const { bestFood, normalizeBehavior } = require('../sim/behavior');

class DecreeError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // not_ruler | bad_kind | cooldown | no_point | no_money
  }
}

const HOUR_MS = 3600 * 1000;
const UPKEEP_EVENT = 'decree.upkeep'; // сутки указа (GDD §3.15.1)

/** Действующий указ рода: { kind, at, changedAt, point } или null. */
async function getDecree(db, houseId) {
  const { rows: [h] } = await db.query('SELECT decree_kind, decree_at, decree_changed_at, decree_q, decree_r, decree_paid_until FROM houses WHERE id = $1', [houseId]);
  if (!h?.decree_kind) return null;
  return {
    kind: h.decree_kind, at: h.decree_at, changedAt: h.decree_changed_at, paidUntil: h.decree_paid_until,
    point: h.decree_q != null ? { q: Number(h.decree_q), r: Number(h.decree_r) } : null
  };
}

/** Правитель (GDD §3.15.1): у рода есть страна и нет господина. */
async function isRuler(db, houseId) {
  const h = await realm.getHouse(db, houseId);
  return Boolean(h) && !h.liege_house_id && await realm.hasRealm(db, houseId);
}

/** Когда можно издать следующий указ (перерыв DECREES.changeCooldownHours) или null — можно сейчас. */
async function nextIssueAt(db, houseId, now = new Date()) {
  if (!(DECREES.changeCooldownHours > 0)) return null; // перерыв выключен (на время теста)
  const { rows: [h] } = await db.query('SELECT decree_changed_at FROM houses WHERE id = $1', [houseId]);
  if (!h?.decree_changed_at) return null;
  const at = new Date(new Date(h.decree_changed_at).getTime() + DECREES.changeCooldownHours * HOUR_MS);
  return at > now ? at : null;
}

/**
 * Издать указ. point — место сбора {q, r} (только для «📍 Сбор»). Новый заменяет старый.
 */
async function issue(db, houseId, kind, { point = null, now = new Date() } = {}) {
  if (!DECREES.kinds.includes(kind)) throw new DecreeError('bad_kind');
  if (!(await isRuler(db, houseId))) throw new DecreeError('not_ruler');
  if (await nextIssueAt(db, houseId, now)) throw new DecreeError('cooldown');
  if (kind === 'rally' && !point) throw new DecreeError('no_point');
  const { coin, issue: price } = DECREES.cost;
  if (!(await treasury.take(db, houseId, coin, price))) throw new DecreeError('no_money');
  const p = kind === 'rally' ? point : null;
  await db.query(
    'UPDATE houses SET decree_kind = $2, decree_at = $3, decree_changed_at = $3, decree_q = $4, decree_r = $5 WHERE id = $1',
    [houseId, kind, now, p ? p.q : null, p ? p.r : null]
  );
  await scheduleUpkeep(db, houseId, now);
}

/** Оплачено до — через сутки; тогда же событие следующей платы (GDD §3.15.1). */
async function scheduleUpkeep(db, houseId, now) {
  const paidUntil = new Date(now.getTime() + DECREES.cost.upkeepHours * HOUR_MS);
  await db.query('UPDATE houses SET decree_paid_until = $2 WHERE id = $1', [houseId, paidUntil]);
  await events.scheduleEvent(db, { type: UPKEEP_EVENT, dueAt: paidUntil, payload: { houseId: Number(houseId) } });
}

/**
 * Сутки указа кончились: взять плату из казны или снять указ с сообщением правителю. Событие
 * отменённого или заменённого указа ничего не делает — у нового указа свой срок.
 */
async function handleUpkeepEvent(db, event, now = new Date()) {
  const { houseId } = event.payload;
  const { rows: [h] } = await db.query('SELECT user_id, decree_kind, decree_paid_until FROM houses WHERE id = $1 FOR UPDATE', [houseId]);
  if (!h?.decree_kind || (h.decree_paid_until && new Date(h.decree_paid_until) > now)) return 'stale';
  const d = await activeDecree(db, houseId); // страны больше нет — указ снят, платить не за что
  if (!d) return 'gone';
  const { coin, upkeep } = DECREES.cost;
  if (await treasury.take(db, houseId, coin, upkeep)) {
    await scheduleUpkeep(db, houseId, now);
    return 'paid';
  }
  await cancel(db, houseId);
  await events.enqueueMessage(db, { chatId: h.user_id, payload: { key: 'decree.no_upkeep', params: { icon: DECREES.icons[d.kind], n: upkeep }, keys: { kind: `decree.kind_${d.kind}` } } });
  return 'unpaid';
}

/** Отменить указ — в любой момент (перерыв не сбрасывается). */
async function cancel(db, houseId) {
  await db.query('UPDATE houses SET decree_kind = NULL, decree_at = NULL, decree_q = NULL, decree_r = NULL WHERE id = $1', [houseId]);
}

/**
 * Указ рода, если он ещё в силе. Род потерял страну (нет земли, присягнул господину) — указ
 * снимается, правителю — одно сообщение (GDD §3.15.1). Проверка ленивая: при чтении указа.
 */
async function activeDecree(db, houseId) {
  const d = await getDecree(db, houseId);
  if (!d) return null;
  if (await isRuler(db, houseId)) return d;
  const { rowCount } = await db.query('UPDATE houses SET decree_kind = NULL, decree_at = NULL, decree_q = NULL, decree_r = NULL WHERE id = $1 AND decree_kind IS NOT NULL', [houseId]);
  if (rowCount) {
    const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [houseId]);
    if (h) await events.enqueueMessage(db, { chatId: h.user_id, payload: { key: 'decree.lost_realm', params: { icon: DECREES.icons[d.kind] }, keys: { kind: `decree.kind_${d.kind}` } } });
  }
  return null;
}

/**
 * Места сбора на выбор правителю: свои усадьбы и метки рода (GDD §3.15.3). У усадьбы — её своё название
 * (name, GDD §3.9.8) и вид: замок, цитадель, дворец (look, GDD §3.9.3a).
 */
async function rallyPoints(db, houseId) {
  const { rows } = await db.query(
    `SELECT b.id, b.q, b.r, b.kind, b.state, b.name, t.name_ru, t.name_en FROM buildings b LEFT JOIN territories t ON t.id = b.territory_id
      WHERE b.house_id = $1 AND b.kind = 'manor' AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected') ORDER BY b.id`,
    [houseId]
  );
  const manors = rows.map(({ kind, state, ...m }) => ({ ...m, look: buildingSim.shownKind({ kind, state }) }));
  const waypoints = await waypointService.list(db, houseId);
  return { manors, waypoints };
}

/** Клетки земли страны рода (свои территории и вассалов вниз по пирамиде; без стартовой зоны и городов). */
async function realmCells(db, houseId) {
  const { rows } = await db.query(
    `WITH RECURSIVE tree AS (
       SELECT id FROM houses WHERE id = $1
       UNION SELECT h.id FROM houses h JOIN tree ON h.liege_house_id = tree.id
     )
     SELECT c.q, c.r, c.terrain, c.territory_id, c.spoiled FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.owner_house_id IN (SELECT id FROM tree) AND NOT t.is_starter_zone
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.kind = 'town_hall'
                         AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected'))`,
    [houseId]
  );
  return rows.map((c) => ({ ...c, q: Number(c.q), r: Number(c.r), territory_id: Number(c.territory_id) }));
}

/**
 * Ничья земля у границы страны (GDD §3.15.2, пожелание игроков 2026-12-25): не дальше DECREES.borderCells
 * от своих клеток, без стартовой зоны и городов.
 */
async function borderCells(db, cells) {
  if (!cells.length) return [];
  const n = DECREES.borderCells;
  const near = new Set();
  for (const c of cells) {
    for (let dq = -n; dq <= n; dq++) for (let dr = Math.max(-n, -dq - n); dr <= Math.min(n, -dq + n); dr++) near.add(`${c.q + dq},${c.r + dr}`);
  }
  const span = (k) => cells.reduce(([lo, hi], c) => [Math.min(lo, c[k]), Math.max(hi, c[k])], [Infinity, -Infinity]);
  const [q, r] = [span('q'), span('r')];
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.territory_id, c.spoiled FROM cells c JOIN territories t ON t.id = c.territory_id
      WHERE t.owner_house_id IS NULL AND NOT t.is_starter_zone AND c.q BETWEEN $1 AND $2 AND c.r BETWEEN $3 AND $4
        AND NOT EXISTS (SELECT 1 FROM buildings b WHERE b.q = c.q AND b.r = c.r AND b.kind = 'town_hall'
                         AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected'))`,
    [q[0] - n, q[1] + n, r[0] - n, r[1] + n]
  );
  return rows.map((c) => ({ ...c, q: Number(c.q), r: Number(c.r), territory_id: Number(c.territory_id) })).filter((c) => near.has(`${c.q},${c.r}`));
}

/** Клетки одной территории в формате realmCells (для стройки усадьбы на ничьей земле). */
async function territoryCells(db, territoryId) {
  const { rows } = await db.query('SELECT q, r, terrain, territory_id, spoiled FROM cells WHERE territory_id = $1', [territoryId]);
  return rows.map((c) => ({ ...c, q: Number(c.q), r: Number(c.r), territory_id: Number(c.territory_id) }));
}

/** Склады рода на земле страны («Склад», усадьба, шалаш — GDD §4.4.2) с содержимым: [{ id, q, r, slots, counts, tools, refused }]; tools — рабочие инструменты. */
async function realmStorages(db, houseId, territoryIds) {
  const { rows } = await db.query(
    `SELECT b.id, b.q, b.r, b.kind, b.house_id, b.refused FROM buildings b
      WHERE b.house_id = $1 AND b.kind IN ('storage', 'manor', 'hut') AND b.upgrade_of IS NULL AND b.status IN ('active', 'neglected')
        AND b.territory_id = ANY($2::int[]) ORDER BY b.id`,
    [houseId, territoryIds]
  );
  const out = [];
  for (const b of rows) {
    const { rows: it } = await db.query(
      `SELECT type_key, sum(quantity)::int AS n, bool_or(durability > 0) AS works
         FROM items WHERE container_type = 'storage' AND container_id = $1 GROUP BY type_key`, [b.id]
    );
    out.push({ id: Number(b.id), q: Number(b.q), r: Number(b.r), slots: await houseService.storageSlots(db, b), counts: Object.fromEntries(it.map((x) => [x.type_key, x.n])),
      tools: it.filter((x) => x.works && GEAR[x.type_key]?.tool).map((x) => x.type_key), refused: b.refused || [] });
  }
  return out;
}

/** Запас всех складов рода по видам (для порогов «цель достигнута»). */
async function houseStock(db, houseId) {
  const { rows } = await db.query(
    `SELECT i.type_key, sum(i.quantity)::int AS n FROM items i JOIN buildings b ON b.id = i.container_id
      WHERE i.container_type = 'storage' AND b.house_id = $1 AND b.status IN ('active', 'neglected')
      GROUP BY i.type_key`,
    [houseId]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, r.n]));
}

/** Принимает ли склад вид вещей (GDD §4.4.2) — и ближайший к from склад, который принимает. */
const accepts = (st, resource) => !st.refused.includes(resource);
const storageFor = (w, resource, from) => w.storages.filter((st) => accepts(st, resource)).sort(near(from))[0] || null;

const near = (from) => (a, b) => hex.distance(a, from) - hex.distance(b, from);

/**
 * Ближайшая клетка земли страны, где сейчас можно добыть resource (сезон, запас; последнее,
 * что уже добывает род слайма from, не в счёт — GDD §3.6.1), — с любого расстояния.
 * @returns {{ cell }|{ reason: 'no_place' }}
 */
async function gatherCell(db, cells, resource, from, now) {
  const g = GATHERABLES[resource];
  const list = cells.filter((c) => g?.terrains.includes(c.terrain) && !c.spoiled?.includes(resource)).sort(near(from));
  if (!list.length) return { reason: 'no_place' };
  // Запас и сезон — на всю территорию: проверяем по одной, ближайшей, клетке каждой.
  const seen = new Set();
  const nearest = list.filter((c) => !seen.has(c.territory_id) && seen.add(c.territory_id));
  for (const c of nearest.slice(0, DECREES.candidateCells)) {
    const info = await world.getCellInfo(db, c.q, c.r);
    if (!(await worldService.gatherBlocker(db, info, resource, now, { slime: from }))) return { cell: c };
  }
  return { reason: 'no_place' };
}

/** Сценарий указа: шаги с клетками «Идти» (targets) — как сценарий игрока, но собран ботом. */
function scenario(id, kind, steps) {
  const targets = {};
  const plain = steps.map((s, i) => {
    // Цель указа важнее освоения (решение владельца 2026-12-26, GDD §3.15.2): работает и неосвоенным.
    if (s.type !== 'go') return ['gather', 'craft', 'hunt', 'build'].includes(s.type) ? { ...s, anySkill: true } : s;
    targets[`${id}:${i}`] = { q: s.to.q, r: s.to.r };
    return { type: 'go', target: { kind: 'decree' } };
  });
  return { kind, scenario: { id, name: `decree:${kind}`, enabled: true, steps: plain, refine: { repeat: true } }, targets };
}

const foodTotal = (stock) => Object.keys(FOODS).filter((k) => !FOODS[k].temperament).reduce((s, k) => s + Number(stock[k] || 0), 0);
/** Блюда, все ингредиенты которых добываются (сахар — ресурс, не еда, GDD §3.13.4). */
const COOKING = Object.keys(RECIPES).filter((k) => RECIPES[k].skill === 'cooking' && !RECIPES[k].station && FOODS[RECIPES[k].output] && Object.keys(RECIPES[k].inputs).every((i) => GATHERABLES[i]));

/** Текущий ресурс сценария указа из id («decree:<kind>:<resource>:…»), чтобы слайм не метался. */
function currentResource(afkState, kind) {
  const id = afkState?.scenario_id;
  if (typeof id !== 'string' || !id.startsWith(`decree:${kind}:`)) return null;
  return id.split(':')[2] || null;
}

/** Сырьё, материалы и еда — то, что слайм по указу может сдать, освобождая сумку (не вещи, не книги, не хлам). */
const CARGO = new Set([
  ...Object.keys(GATHERABLES), ...Object.keys(FOODS),
  ...Object.values(RECIPES).flatMap((r) => Object.keys(r.inputs)), ...Object.values(BUILDINGS).flatMap((b) => Object.keys(b.cost || {}))
].filter((k) => !treasury.isCoin(k) && !GEAR[k]));

/**
 * Сумка полна — сначала разгрузиться (GDD §3.15.2, баг игрока 2026-12-25 «игнорит указ»): отнести сырьё и
 * лишнюю еду на ближайший склад страны, где для них есть место. Нести некуда или нечего — null.
 */
function unloadPlan(kind, slime, w) {
  const extra = Object.entries(w.counts).filter(([k, n]) => CARGO.has(k) && n > (FOODS[k] ? DECREES.unloadKeepFood : 0)).map(([k]) => k);
  for (const st of w.storages.slice().sort(near(slime))) {
    let free = st.slots - Object.keys(st.counts).length;
    const take = extra.filter((k) => accepts(st, k) && (st.counts[k] > 0 || free-- > 0));
    if (!take.length) continue;
    return scenario(`decree:${kind}:unload:${st.id}`, kind, [
      { type: 'go', to: st },
      ...take.map((resource) => ({ type: 'store', resource, ...(FOODS[resource] ? { keep: DECREES.unloadKeepFood } : {}) }))
    ]);
  }
  return null;
}

/**
 * Инструмент под тяжёлую добычу по указу «🪵 Стройматериалы» (GDD §3.15.3, пожелание игроков 2026-12-25): рабочего
 * нет в руках — надеть из сумки, взять готовый со склада страны или сделать простой из того, что есть.
 * Достать негде — null: слайм работает без инструмента. С грузом за инструментом не ходит.
 */
async function toolSteps(db, slime, w, resource) {
  const { heavy, skill } = GATHERABLES[resource];
  const recipe = DECREES.tools[skill];
  if (!heavy || !recipe) return null;
  if (equipment.hasToolFor(await items.listEquipped(db, slime.id), skill)) return null;
  const equip = { type: 'equip', slot: 'tool', skill };
  if (equipment.hasToolFor(await items.listInventory(db, slime.id), skill)) return { id: 'e', steps: [equip] };
  const inputs = Object.entries(RECIPES[recipe].inputs);
  const craft = [{ type: 'craft', recipe, until: { kind: 'times', n: 1 }, anySkill: true }, equip];
  const going = String(w.afkState?.scenario_id || '').startsWith(`decree:materials:${resource}:tool:`); // уже собирает на инструмент
  const loaded = !going && (w.counts[resource] || 0) > 0;
  const reach = w.storages.filter((st) => hex.distance(st, slime) <= DECREES.maxCells).sort(near(slime));
  const speed = (k) => GEAR[k].gatherSpeed?.[skill] ?? 1;
  const ready = (st) => st.tools.filter((k) => GEAR[k].tool.skill === skill && w.fits(k)).sort((a, b) => speed(a) - speed(b))[0];
  const shop = loaded ? null : reach.find(ready);
  if (shop) return { id: `f:${shop.id}`, steps: [{ type: 'go', to: shop }, { type: 'fetch', resource: ready(shop), n: 1, working: true }, equip] };
  if (inputs.every(([k, n]) => (w.counts[k] || 0) >= n)) return { id: 'c', steps: craft };
  if (loaded) return null;
  const lacks = inputs.filter(([k, n]) => (w.counts[k] || 0) < n);
  if (!lacks.every(([k]) => w.fits(k))) return null;
  const st = reach.find((x) => inputs.every(([k, n]) => (x.counts[k] || 0) + (w.counts[k] || 0) >= n));
  if (!st) return null;
  return { id: `s:${st.id}`, steps: [{ type: 'go', to: st }, ...inputs.map(([k, n]) => ({ type: 'fetch', resource: k, n })), ...craft] };
}

/** 🪵 Стройматериалы: то, чего на складах меньше всего, — добыть и снести на склад. */
async function materialsPlan(db, slime, w) {
  const short = DECREES.materials.filter((r) => Number(w.stock[r] || 0) < DECREES.materialsGoal);
  if (!short.length) return { skip: 'goal_reached' };
  if (!w.storages.length) return { skip: 'no_storage' };
  const welcome = short.filter((r) => w.storages.some((st) => accepts(st, r)));
  if (!welcome.length) return { skip: 'storage_refused' };
  const wanted = welcome.filter(w.canCarry);
  if (!wanted.length) return unloadPlan('materials', slime, w) || { skip: 'bag_full' };
  const cur = currentResource(w.afkState, 'materials');
  const order = wanted.slice().sort((a, b) => Number(w.stock[a] || 0) - Number(w.stock[b] || 0));
  if (cur && wanted.includes(cur)) order.unshift(cur);
  for (const resource of [...new Set(order)]) {
    const found = await gatherCell(db, w.gatherCells, resource, slime, w.now);
    if (!found.cell) continue;
    const st = storageFor(w, resource, found.cell);
    const tool = await toolSteps(db, slime, w, resource);
    if (tool) return scenario(`decree:materials:${resource}:tool:${tool.id}`, 'materials', tool.steps);
    return scenario(`decree:materials:${resource}:${found.cell.q},${found.cell.r}:${st.id}`, 'materials', [
      { type: 'go', to: found.cell },
      { type: 'gather', resource, until: { kind: 'full' } },
      { type: 'go', to: st },
      { type: 'store', resource }
    ]);
  }
  return { skip: 'no_place' };
}

/** 🍖 Еда: добыть готовую еду и ингредиенты (негде — охотиться ради мяса), приготовить, снести на склад. */
async function foodPlan(db, slime, w) {
  const recipes = COOKING;
  const sources = new Set(Object.keys(GATHERABLES).filter((r) => FOODS[r]));
  for (const k of recipes) for (const i of Object.keys(RECIPES[k].inputs)) sources.add(i);
  if (foodTotal(w.stock) >= DECREES.foodGoal) return { skip: 'goal_reached' };
  if (!w.storages.length) return { skip: 'no_storage' };
  // Нести есть куда: склад принимает сам ресурс или блюдо из него.
  const outputs = (r) => [r, ...recipes.filter((k) => RECIPES[k].inputs[r]).map((k) => RECIPES[k].output)];
  const placeFor = (r, from) => storageFor(w, r, from) || w.storages.filter((st) => outputs(r).some((k) => accepts(st, k))).sort(near(from))[0] || null;
  const welcome = [...sources].filter((r) => placeFor(r, slime));
  if (!welcome.length) return await meatPlan(db, slime, w) || { skip: 'storage_refused' };
  const able = welcome.filter(w.canCarry);
  if (!able.length) return unloadPlan('food', slime, w) || { skip: 'bag_full' };
  // Ближайшая клетка с чем-нибудь съестным; текущий ресурс — первым.
  const cur = currentResource(w.afkState, 'food');
  let best = null;
  for (const resource of able) {
    const found = await gatherCell(db, w.gatherCells, resource, slime, w.now);
    if (!found.cell) continue;
    const d = hex.distance(found.cell, slime) - (resource === cur ? 0.5 : 0);
    if (!best || d < best.d) best = { resource, cell: found.cell, d };
  }
  if (!best) return await meatPlan(db, slime, w) || { skip: 'no_place' };
  const st = placeFor(best.resource, best.cell);
  const usable = recipes.filter((k) => RECIPES[k].inputs[best.resource]);
  const stored = new Set([...usable.map((k) => RECIPES[k].output), best.resource].filter((k) => accepts(st, k)));
  return scenario(`decree:food:${best.resource}:${best.cell.q},${best.cell.r}:${st.id}`, 'food', [
    { type: 'go', to: best.cell },
    { type: 'gather', resource: best.resource, until: { kind: 'full' } },
    ...usable.map((recipe) => ({ type: 'craft', recipe })),
    { type: 'go', to: st },
    ...[...stored].map((resource) => ({ type: 'store', resource }))
  ]);
}

/** Указ «Еда», когда собирать негде: добыть мяса на охоте, пожарить и снести на склад. */
async function meatPlan(db, slime, w) {
  const st = storageFor(w, 'fried_meat', slime);
  if (!st || !w.fits('meat')) return null;
  const bosses = await realmBosses(db, [...new Set(w.gatherCells.map((c) => c.territory_id))]);
  const src = await materialSource(db, { ...w, slime, bossTerritories: new Set(bosses.map((b) => b.territory_id)) }, 'meat', DECREES.foodHunt);
  if (!src) return null;
  return scenario(`decree:food:meat:${src.cell.q},${src.cell.r}:${st.id}`, 'food', [
    { type: 'go', to: src.cell }, src.step, { type: 'craft', recipe: 'fried_meat' }, { type: 'go', to: st }, { type: 'store', resource: 'fried_meat' }
  ]);
}

/**
 * Постройки рода на территориях territories, которым нужны содержание или ремонт (GDD §3.9.5, §3.15.3), —
 * каждая с тем, что ещё собрать: { phase, need }. Постройки на переработке — не в счёт.
 */
async function brokenBuildings(db, houseId, territories) {
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND status IN ('active', 'neglected') AND upgrade_of IS NULL ORDER BY id`, [houseId]
  );
  const out = [];
  for (const b of rows) {
    if (!territories.has(Number(b.territory_id)) || BUILDINGS[b.kind]?.disabled || !buildingSim.restoreNeed(b)) continue;
    const { phase, need } = buildingSim.restoreNeed(b, await land.restoreStock(db, b.id));
    out.push({ ...b, q: Number(b.q), r: Number(b.r), phase, need });
  }
  return out;
}

/**
 * 🏗 Стройка: сперва постройки рода в запустении и с неполной прочностью (снести на содержание и ремонт,
 * просьба владельца 2026-12-28), потом ближайшая стройплощадка — строить, снести со складов или добыть недостающее.
 */
async function buildPlan(db, slime, w) {
  const territories = new Set(w.cells.map((c) => c.territory_id));
  const { rows } = await db.query(
    `SELECT b.*, t.owner_house_id AS territory_owner FROM buildings b JOIN territories t ON t.id = b.territory_id
      WHERE b.house_id = $1 AND b.status = 'site' ORDER BY b.id`, [slime.house_id]
  );
  // Стройка усадьбы на ничьей земле — расширение страны: указ берёт и её (баг владельца
  // 2026-12-21 «указы по строительству игнорируют усадьбы вне территории страны», GDD §3.15.2).
  const expands = (b) => BUILDINGS[b.kind]?.claims && b.territory_owner == null;
  // Постройки на переработке (GDD §3.9.4) указ не достраивает — только игрок сам (баг 2026-12-19:
  // «сами заложили неправильную постройку» — достроилась кожевня).
  const inRealm = rows.filter((b) => territories.has(Number(b.territory_id)) || expands(b));
  // Постройка начатого дела указа — первой среди равных (проверка стенда 2026-12-29): иначе с каждым
  // приходом «ближайшая» менялась, и слайм ходил между двумя стройками, ничего не добыв и не сдав.
  const cur = currentSiteId(w.afkState);
  const mine = (b) => Number(b.id) === cur;
  const sites = inRealm.filter((b) => !BUILDINGS[b.kind]?.disabled)
    .map((b) => ({ ...b, q: Number(b.q), r: Number(b.r) })).sort((a, b) => mine(b) - mine(a) || near(slime)(a, b));
  const broken = (await brokenBuildings(db, slime.house_id, territories)).sort((a, b) =>
    (b.phase === 'upkeep') - (a.phase === 'upkeep') || mine(b) - mine(a) || near(slime)(a, b));
  if (!sites.length && !broken.length) return { skip: inRealm.length ? 'paused_sites' : 'no_sites' };
  // Причина пропуска по всем стройкам — самая полезная игроку, а не последней в списке
  // (проверка стенда 2026-12-18: у рода три стройки).
  const RANK = ['nothing_to_do', 'no_place', 'builder_skill', 'bag_full'];
  let reason = 'nothing_to_do';
  const why = (r) => { if (RANK.indexOf(r) > RANK.indexOf(reason)) reason = r; };
  // Строить берётся только тот, у кого хватает практики для этой постройки (баг 2026-12-18:
  // «не смог начать дело (builder_skill)» каждые 30 мин) — иначе он сносит и добывает нужное.
  const practice = Number((await items.getSkill(db, slime.id, 'construction')).practice);
  for (const site of [...broken, ...sites]) {
    const stock = site.phase ? {} : await land.siteStock(db, site.id);
    const need = site.phase ? site.need : buildingSim.remainingNeed(site.kind, site.used, stock);
    const hasStock = Object.values(stock).some((n) => n > 0);
    // Чинят и содержат сдачей на клетке постройки, строителя не нужно (GDD §3.9.5).
    const handIn = site.phase ? { type: 'restore', buildingId: Number(site.id) } : { type: 'deliver' };
    const tag = site.phase ? `${site.phase}:` : '';
    // Уже добывает для этой стройки — добыть до конца и только потом нести (баг игрока 2026-12-29:
    // «по 1 камню добывают и носят на стройку»: с первой единицей в сумке «несёт — сдать» обрывал добычу).
    const going = gatherGoing(w.afkState, `decree:build:${tag}g:${site.id}:`);
    if (going && need[going.resource] > 0 && (w.fits(going.resource) || (w.counts[going.resource] || 0) > 0)) {
      return scenario(going.id, 'build', [
        { type: 'go', to: going.cell },
        { type: 'gather', resource: going.resource, until: { kind: 'count', n: need[going.resource] } },
        { type: 'go', to: site },
        handIn
      ]);
    }
    const carrying = Object.keys(need).some((k) => (w.counts[k] || 0) > 0);
    // Несёт нужное — сначала сдать. Содержание уже собрано, но не оплачено — дойти и оплатить собранным.
    if (carrying || (site.phase && !Object.keys(need).length)) {
      return scenario(`decree:build:${tag}d:${site.id}`, 'build', [{ type: 'go', to: site }, handIn]);
    }
    const canBuild = !site.phase && practice >= BUILDINGS[site.kind].builder;
    if (hasStock && canBuild) {
      return scenario(`decree:build:b:${site.id}`, 'build', [{ type: 'go', to: site }, { type: 'build' }]);
    }
    const needed = Object.entries(need).filter(([, n]) => n > 0);
    if (!needed.length) {
      why(hasStock ? 'builder_skill' : 'nothing_to_do');
      continue;
    }
    // Нужное некуда положить — сначала разгрузиться.
    if (!needed.some(([k]) => w.fits(k))) {
      const unload = unloadPlan('build', slime, w);
      if (unload) return unload;
      why('bag_full');
      continue;
    }
    // Со складов рода: ближайший склад, где есть хоть что-то нужное.
    const st = w.storages.filter((s) => needed.some(([k]) => s.counts[k] > 0)).sort(near(slime))[0];
    if (st) {
      return scenario(`decree:build:${tag}f:${site.id}:${st.id}`, 'build', [
        { type: 'go', to: st },
        ...needed.filter(([k]) => st.counts[k] > 0).map(([resource, n]) => ({ type: 'fetch', resource, n })),
        { type: 'go', to: site },
        handIn
      ]);
    }
    // Добыть самому: на земле страны и у границы, а для усадьбы на ничьей земле — и там.
    const cells = territories.has(Number(site.territory_id)) ? w.gatherCells : w.gatherCells.concat(await territoryCells(db, site.territory_id));
    for (const [resource, n] of needed) {
      if (!GATHERABLES[resource] || !w.canCarry(resource)) continue;
      const found = await gatherCell(db, cells, resource, slime, w.now);
      if (!found.cell) continue;
      return scenario(`decree:build:${tag}g:${site.id}:${resource}:${found.cell.q},${found.cell.r}`, 'build', [
        { type: 'go', to: found.cell },
        { type: 'gather', resource, until: { kind: 'count', n } },
        { type: 'go', to: site },
        handIn
      ]);
    }
    why('no_place'); // нужное не забрать и не добыть
  }
  return { skip: reason };
}

/** Постройка текущего сценария указа «Стройка» (`decree:build:[фаза:]<b|d|f|g>:<id>…`) или null. */
function currentSiteId(afkState) {
  const m = /^decree:build:(?:[a-z]+:)?[bdfg]:(\d+)(?::|$)/.exec(String(afkState?.scenario_id || ''));
  return m ? Number(m[1]) : null;
}

/** Текущий сценарий добычи для стройки (id `<prefix><resource>:<q>,<r>`) → { id, resource, cell } или null. */
function gatherGoing(afkState, prefix) {
  const id = String(afkState?.scenario_id || '');
  if (!id.startsWith(prefix)) return null;
  const [resource, at] = id.slice(prefix.length).split(':');
  const [q, r] = String(at || '').split(',').map(Number);
  if (!GATHERABLES[resource] || !Number.isInteger(q) || !Number.isInteger(r)) return null;
  return { id, resource, cell: { q, r } };
}

/** Живые боссы на земле страны: [{ id, territory_id, boss_key }]. */
async function realmBosses(db, territoryIds) {
  if (!territoryIds.length) return [];
  const { rows } = await db.query(
    'SELECT id, territory_id, boss_key FROM raid_bosses WHERE territory_id = ANY($1::int[]) AND defeated_at IS NULL ORDER BY id', [territoryIds]
  );
  return rows.map((b) => ({ ...b, id: Number(b.id), territory_id: Number(b.territory_id) }));
}

const workingGear = (list, slot) => list.find((i) => GEAR[i.type_key]?.slot === slot && Number(i.durability) > 0);

/**
 * Где добыть материал на простое снаряжение (GDD §3.15.3): растёт — ближайшая клетка сбора, даёт зверь —
 * охота там, где он сейчас водится и дичь не выбита. Сперва территории без живого босса.
 * @returns {{ cell, step }|null} step — шаг сценария «набрать n»
 */
async function materialSource(db, w, resource, n) {
  const calm = w.gatherCells.filter((c) => !w.bossTerritories.has(c.territory_id));
  const risky = w.gatherCells.filter((c) => w.bossTerritories.has(c.territory_id));
  if (GATHERABLES[resource]) {
    for (const cells of [calm, risky]) {
      const { cell } = await gatherCell(db, cells, resource, w.slime, w.now);
      if (cell) return { cell, step: { type: 'gather', resource, until: { kind: 'count', n }, anySkill: true } };
    }
    return null;
  }
  const prey = Object.keys(MONSTERS).filter((k) => MONSTERS[k].loot.some((l) => l.item === resource));
  for (const cells of [calm, risky]) {
    const empty = new Set(); // территория или её ландшафт, где добычи нет: второй раз не проверяем
    for (const c of cells.slice().sort(near(w.slime))) {
      const kind = `${c.territory_id}:${c.terrain}`;
      if (empty.has(c.territory_id) || empty.has(kind)) continue;
      if (!prey.some((k) => MONSTERS[k].where.terrains.includes(c.terrain))) continue;
      const info = await world.getCellInfo(db, c.q, c.r);
      if (info.is_town) continue;
      const here = combatSim.monstersAt({ terrain: c.terrain, isStarterZone: info.is_starter_zone, regionKey: info.region_key, now: w.now });
      if (!here.some((k) => prey.includes(k))) { empty.add(kind); continue; }
      const game = (await reserves.listReserves(db, c.territory_id)).find((x) => x.resource === GAME.resource);
      if (game && Number(game.amount) <= 0) { empty.add(c.territory_id); continue; }
      return { cell: c, step: { type: 'hunt', until: { kind: 'have', resource, n }, anySkill: true } };
    }
  }
  return null;
}

/**
 * Снаряжение для боя (указ «🐉 Боссы»): слотов без рабочего оружия / доспеха нет — null; иначе шаги,
 * чтобы его получить (надеть из сумки, сделать из сумки, со склада или добыть материалы). Достать негде или
 * некуда положить — { without: true }: в бой без него (решение владельца 2026-12-26).
 */
async function gearSteps(db, slot, w) {
  if (workingGear(w.equipped, slot)) return null;
  if (workingGear(w.inventory, slot)) return { id: `e${slot}`, steps: [{ type: 'equip', slot }] };
  const recipe = DECREES.bossGear[slot];
  const inputs = Object.entries(RECIPES[recipe].inputs);
  const craft = [{ type: 'craft', recipe, until: { kind: 'times', n: 1 }, anySkill: true }, { type: 'equip', slot }];
  if (inputs.every(([k, n]) => (w.counts[k] || 0) >= n)) return { id: `c${slot}`, steps: craft };
  // Со склада страны: ближайший, где хватает материалов (с тем, что уже в сумке).
  const st = w.storages.filter((x) => inputs.every(([k, n]) => (x.counts[k] || 0) + (w.counts[k] || 0) >= n)).sort(near(w.slime))[0];
  if (!st) {
    const [resource, n] = inputs.find(([k, need]) => (w.counts[k] || 0) < need);
    if (!w.fits(resource)) return { without: true, full: true }; // набрать надо несколько штук — место нужно и начатой стопке
    const src = await materialSource(db, w, resource, n);
    if (!src) return { without: true };
    return { id: `m${slot}:${resource}:${src.cell.q},${src.cell.r}`, steps: [{ type: 'go', to: src.cell }, src.step, ...craft] };
  }
  return {
    id: `s${slot}:${st.id}`,
    steps: [{ type: 'go', to: st }, ...inputs.map(([resource, n]) => ({ type: 'fetch', resource, n })), ...craft]
  };
}

/**
 * Еда перед боем (указ «🐉 Боссы»): все слоты заняты — null; в сумке есть что съесть — съесть; иначе
 * разная еда с ближайшего склада страны; нет и там — добыть и приготовить самому (cookSteps). Негде —
 * { without: true }: в бой как есть (решение владельца 2026-12-26).
 */
async function foodSteps(db, w) {
  const missing = 3 - needs.activeSlots(w.foodSlots, w.now).length;
  if (missing <= 0) return null;
  if (bestFood(w.inventory, w.foodSlots, w.now, w.reactions)) return { id: 'eat', steps: Array.from({ length: missing }, () => ({ type: 'eat' })) };
  // Лежит в сумке, а не ест (реакция «несвежая еда») — такое же второй раз не нести.
  const edible = (k) => FOODS[k] && !FOODS[k].junk && !FOODS[k].temperament && !(w.counts[k] > 0) && !needs.eatRefusal(w.foodSlots, k, w.now) && !needs.poisonedBy(w.foodSlots, k, w.now);
  const kinds = (st) => Object.keys(st.counts).filter((k) => st.counts[k] > 0 && edible(k) && w.fits(k));
  const st = w.storages.filter((x) => kinds(x).length).sort(near(w.slime))[0];
  if (!st) return await cookSteps(db, w, edible) || { without: true };
  const take = kinds(st).slice(0, missing);
  return {
    id: `f:${st.id}`,
    steps: [{ type: 'go', to: st }, ...take.map((resource) => ({ type: 'fetch', resource, n: 1 })), ...take.map(() => ({ type: 'eat' }))]
  };
}

/**
 * Одна порция еды своими силами: приготовить из сумки или из запасов склада, собрать готовое или
 * ингредиенты на ближайшей клетке, негде — добыть мяса на охоте. Не из чего — null.
 */
async function cookSteps(db, w, edible) {
  const dishes = Object.keys(RECIPES).filter((k) => RECIPES[k].skill === 'cooking' && !RECIPES[k].knowledge && !RECIPES[k].station && edible(RECIPES[k].output));
  const cook = (recipe) => [{ type: 'craft', recipe, until: { kind: 'times', n: 1 } }, { type: 'eat' }];
  const lacks = (k, have = {}) => Object.entries(RECIPES[k].inputs).filter(([i, n]) => (w.counts[i] || 0) + (have[i] || 0) < n);
  const ready = dishes.find((k) => !lacks(k).length);
  if (ready) return { id: `c:${ready}`, steps: cook(ready) };
  const carry = (k) => lacks(k).every(([i]) => w.fits(i));
  for (const st of w.storages.slice().sort(near(w.slime))) {
    const dish = dishes.find((k) => !lacks(k, st.counts).length && carry(k));
    if (dish) return { id: `s:${dish}:${st.id}`, steps: [{ type: 'go', to: st }, ...lacks(dish).map(([resource, n]) => ({ type: 'fetch', resource, n })), ...cook(dish)] };
  }
  // Ближайшее: что добыть (вид → сколько) и какое из этого блюдо (ничего — едят сырым).
  const wild = Object.keys(GATHERABLES).filter((k) => edible(k) && w.fits(k)).map((k) => ({ id: k, need: [[k, 1]], after: [{ type: 'eat' }] }))
    .concat(dishes.filter((k) => carry(k) && lacks(k).every(([i]) => GATHERABLES[i])).map((k) => ({ id: k, need: lacks(k), after: cook(k) })));
  const cells = new Map(); // ресурс → клетка (или null): у блюд общие ингредиенты
  let best = null;
  for (const o of wild) {
    const stops = [];
    for (const [resource, n] of o.need) {
      if (!cells.has(resource)) cells.set(resource, (await gatherCell(db, w.gatherCells, resource, w.slime, w.now)).cell || null);
      const cell = cells.get(resource);
      if (cell) stops.push({ cell, resource, n });
    }
    if (stops.length < o.need.length) continue;
    const d = stops.reduce((s, x) => s + hex.distance(x.cell, w.slime), 0);
    if (!best || d < best.d) best = { ...o, stops, d };
  }
  if (best) {
    return {
      id: `g:${best.id}:${best.stops.map((x) => `${x.cell.q},${x.cell.r}`).join(':')}`,
      steps: [...best.stops.flatMap(({ cell, resource, n }) => [{ type: 'go', to: cell }, { type: 'gather', resource, until: { kind: 'count', n } }]), ...best.after]
    };
  }
  const meat = edible('fried_meat') && w.fits('meat') ? await materialSource(db, w, 'meat', 1) : null;
  return meat ? { id: `m:${meat.cell.q},${meat.cell.r}`, steps: [{ type: 'go', to: meat.cell }, meat.step, ...cook('fried_meat')] } : null;
}

/**
 * 🐉 Боссы (GDD §3.15.3): ближайший живой босс на земле страны. Готовится, насколько может: простые
 * оружие и доспех, полные слоты еды — со склада или своими силами; чего не достать — идёт без него.
 */
async function bossPlan(db, slime, w) {
  const territories = [...new Set(w.cells.map((c) => c.territory_id))];
  const bosses = await realmBosses(db, territories);
  if (!bosses.length) return { skip: 'no_bosses' };
  // Клетка боя — ближайшая проходимая клетка территории босса (на ней — уже здесь).
  const here = w.cells.find((c) => c.q === Number(slime.q) && c.r === Number(slime.r));
  let target = null;
  for (const b of bosses) {
    const cell = here && here.territory_id === b.territory_id ? here
      : w.cells.filter((c) => c.territory_id === b.territory_id && isPassable(c.terrain)).sort(near(slime))[0];
    if (cell && (!target || hex.distance(cell, slime) < hex.distance(target.cell, slime))) target = { boss: b, cell };
  }
  if (!target) return { skip: 'no_place' };
  const [equipped, inventory] = await Promise.all([items.listEquipped(db, slime.id), items.listInventory(db, slime.id)]);
  const ctx = {
    ...w, slime, equipped, inventory, foodSlots: slime.food_slots, reactions: normalizeBehavior(slime.behavior).reactions,
    bossTerritories: new Set(bosses.map((b) => b.territory_id))
  };
  // По порядку: снаряжение, еда (последней — чтобы не выдохлась), бой.
  for (const slot of Object.keys(DECREES.bossGear)) {
    const g = await gearSteps(db, slot, ctx);
    if (g?.full) { // материалы не влезают — сначала разгрузиться
      const unload = unloadPlan('boss', slime, w);
      if (unload) return unload;
    }
    if (g && !g.without) return scenario(`decree:boss:g:${g.id}`, 'boss', g.steps);
  }
  const f = await foodSteps(db, ctx);
  if (f && !f.without) return scenario(`decree:boss:f:${f.id}`, 'boss', f.steps);
  return scenario(`decree:boss:r:${target.boss.id}:${target.cell.q},${target.cell.r}`, 'boss', [
    { type: 'go', to: target.cell },
    { type: 'raid', bossId: target.boss.id, tactic: DECREES.bossTactic }
  ]);
}

/** Земля страны рода для указов: клетки (border — ничьи у границы), склады с содержимым, запас — общие для слаймов рода. */
async function realmLandOf(db, houseId) {
  const cells = await realmCells(db, houseId);
  return { cells, border: await borderCells(db, cells), storages: await realmStorages(db, houseId, [...new Set(cells.map((c) => c.territory_id))]), stock: await houseStock(db, houseId) };
}

/** Что умеет и несёт слайм — для planFor. */
async function carryOf(db, slime) {
  const mastered = new Set((await items.listSkills(db, slime.id)).filter((x) => x.mastered_at).map((x) => x.skill));
  const [counts, inventory, limits] = await Promise.all([items.countByType(db, slime.id), items.listInventory(db, slime.id), items.inventoryLimits(db, slime.id)]);
  return { mastered, counts, canCarry: (r) => !gathering.inventoryFits(inventory, r, 1, limits) };
}

/**
 * Кто возьмётся за указ kind (GDD §3.15.4) — до издания: по каждому слайму рода { slime, status, reason }.
 * status: go — в АФК или самоиграйке, возьмётся; join — свободен, подключится сразу при издании;
 * later — занят по приказу игрока; skip — не пойдёт (reason: как у planFor, или hold, dead, no_inspiration).
 */
async function previewFor(db, houseId, kind, now = new Date()) {
  const { inspirationActive } = require('./afkService');
  const realmLand = kind === 'rally' ? null : await realmLandOf(db, houseId);
  const out = [];
  for (const slime of await players.listSlimesOfHouse(db, houseId)) {
    const add = (status, reason = null) => out.push({ slime, status, reason });
    if (slime.decree_exempt) { add('skip', 'exempt'); continue; }
    if (slime.state === 'dead') { add('skip', 'dead'); continue; }
    if (slime.hold) { add('skip', 'hold'); continue; }
    const auto = Boolean(slime.afk || slime.autoplay_since);
    if (!inspirationActive(slime, now)) { add('skip', 'no_inspiration'); continue; }
    if (kind !== 'rally') {
      const plan = await planFor(db, slime, { ...(await carryOf(db, slime)), afkState: null, now, decree: { kind, point: null }, realmLand });
      if (plan?.skip) { add('skip', plan.skip); continue; }
    }
    add(auto ? 'go' : slime.activity ? 'later' : 'join');
  }
  return out;
}

/**
 * Свободные слаймы рода берутся за изданный указ сразу, не дожидаясь часа простоя (GDD §3.15.2):
 * у них начинается самоиграйка. Любое ручное действие, как всегда, возвращает слайма игроку.
 * @returns {number} сколько подключилось
 */
async function joinFree(db, houseId, kind, now = new Date()) {
  const { scheduleThink } = require('./afkService');
  let joined = 0;
  for (const { slime, status } of await previewFor(db, houseId, kind, now)) {
    if (status !== 'join') continue;
    await players.setAutoplay(db, slime.id, now, { origin: { q: slime.q, r: slime.r }, next_wander_at: null });
    await events.addJournalEntry(db, { houseId, slimeId: slime.id, type: 'autoplay.on', params: { temperament: slime.temperament } });
    await scheduleThink(db, slime.id, now);
    joined += 1;
  }
  return joined;
}

/**
 * Что делать слайму по указу рода (GDD §3.15). @returns {null — указа нет |
 *   { kind, skip: reason } | { kind, rally: {q,r} } | { kind, scenario, targets }}
 * reason: exempt | builder_skill | bag_full | storage_refused | goal_reached | no_storage | no_place | no_sites | paused_sites | nothing_to_do | no_bosses
 * decree — указ для примерки до издания ({ kind, point }), realmLand — готовая земля страны (realmLandOf).
 * canCarry(resource) — влезет ли в сумку ещё единица (иначе слайм ходил бы впустую туда-обратно).
 */
async function planFor(db, slime, { mastered, counts = {}, afkState = null, now = new Date(), canCarry = () => true, decree = null, realmLand = null }) {
  const d = decree || await activeDecree(db, slime.house_id);
  if (!d) return null;
  if (slime.decree_exempt) return { kind: d.kind, skip: 'exempt' };
  if (d.kind === 'rally') return d.point ? { kind: 'rally', rally: d.point } : null;
  const { cells, border, storages, stock } = realmLand || await realmLandOf(db, slime.house_id);
  const w = {
    mastered, counts, afkState, now, cells, gatherCells: cells.concat(border),
    canCarry: (r) => (counts[r] || 0) > 0 || canCarry(r), // уже несёт — сначала отнесёт на склад
    fits: canCarry, storages, stock
  };
  const plans = { build: buildPlan, food: foodPlan, materials: materialsPlan, boss: bossPlan };
  const plan = await (plans[d.kind] || materialsPlan)(db, slime, w);
  return { ...plan, kind: d.kind };
}

/** Выполняет ли слайм указ сейчас (по состоянию АФК или самоиграйки). */
function busyByDecree(slime) {
  const id = slime.afk ? slime.afk_state?.scenario_id : slime.autoplay_since ? slime.autoplay_state?.decree?.scenario_id : null;
  return typeof id === 'string' && id.startsWith('decree:');
}

/**
 * Указ глазами слайма (GDD §3.15.4) — для экранов: null (указа нет) или { kind, point, status, reason }.
 * status: busy — выполняет; ready — возьмётся после сна, еды и смены; skip — пропускает (reason);
 * exempt — «вне указов»; manual — игрок ведёт сам (указ касается АФК и самоиграйки).
 */
async function statusFor(db, slime, now = new Date()) {
  const d = await activeDecree(db, slime.house_id);
  if (!d) return null;
  const base = { kind: d.kind, point: d.point };
  if (slime.decree_exempt) return { ...base, status: 'exempt' };
  if (slime.hold) return { ...base, status: 'hold' }; // «⚓ Стоять здесь» (GDD §3.5.9)
  if (!slime.afk && !slime.autoplay_since) return { ...base, status: 'manual' };
  // «Сбор», АФК, слайм на месте: стоит или делает здесь свои сценарии (GDD §3.15.3, 2027-01-02).
  if (d.kind === 'rally' && slime.afk && d.point && Number(d.point.q) === Number(slime.q) && Number(d.point.r) === Number(slime.r)) {
    return { ...base, status: 'busy', here: true };
  }
  if (busyByDecree(slime)) return { ...base, status: 'busy' };
  const { mastered, counts, canCarry } = await carryOf(db, slime);
  const afkState = slime.afk ? slime.afk_state : slime.autoplay_state?.decree;
  const plan = await planFor(db, slime, { mastered, counts, afkState, now, canCarry });
  if (plan?.skip) return { ...base, status: 'skip', reason: plan.skip };
  // Указ не вышел недавно (некуда дойти, нечего делать) — пропуск на время.
  const skip = slime.afk ? slime.afk_state?.decree_skip_until : slime.autoplay_state?.decree_skip_until;
  if (skip && new Date(skip) > now) return { ...base, status: 'skip', reason: 'nothing_to_do' };
  return { ...base, status: 'ready' };
}

/** Включить / выключить «🙉 Вне указов» у слайма. @returns {boolean} новое значение */
async function toggleExempt(db, slimeId) {
  const { rows: [s] } = await db.query('UPDATE slimes SET decree_exempt = NOT decree_exempt WHERE id = $1 RETURNING decree_exempt', [slimeId]);
  return Boolean(s?.decree_exempt);
}

/**
 * Насколько род близок к цели указа (GDD §3.15.4) — для экрана «📜 Указ».
 * @returns {null|{ food, goal }|{ stock: {wood,stone,clay}, goal }|{ sites, broken }|{ bosses }}
 */
async function progressFor(db, houseId, kind) {
  if (kind === 'food') return { food: foodTotal(await houseStock(db, houseId)), goal: DECREES.foodGoal };
  if (kind === 'materials') {
    const stock = await houseStock(db, houseId);
    return { stock: Object.fromEntries(DECREES.materials.map((r) => [r, Number(stock[r] || 0)])), goal: DECREES.materialsGoal };
  }
  if (kind === 'boss') return { bosses: (await realmBosses(db, [...new Set((await realmCells(db, houseId)).map((c) => c.territory_id))])).length };
  if (kind === 'build') {
    const { rows: [r] } = await db.query("SELECT count(*)::int AS n FROM buildings WHERE house_id = $1 AND status = 'site'", [houseId]);
    const territories = new Set((await realmCells(db, houseId)).map((c) => c.territory_id));
    return { sites: r.n, broken: (await brokenBuildings(db, houseId, territories)).length };
  }
  return null;
}

module.exports = { UPKEEP_EVENT, handleUpkeepEvent, scheduleUpkeep,
  DecreeError, progressFor, getDecree, activeDecree, isRuler, nextIssueAt, issue, cancel, rallyPoints, planFor, previewFor, joinFree, statusFor, busyByDecree, toggleExempt,
  realmCells, houseStock, COOKING
};
