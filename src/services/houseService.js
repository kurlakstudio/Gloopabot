'use strict';

// Постройки рода (GDD §3.5.1, §3.7, §3.9.4–3.9.5; техдизайн слоя 7, §6): склад и доходы,
// убежища и отдых, таверна, ферма, недельное содержание и запустение. Функции работают в
// транзакции вызывающего.

const coords = require('../sim/coords');
const hex = require('../sim/hex');
const items = require('../repositories/items');
const events = require('../repositories/events');
const land = require('../repositories/land');
const jobs = require('../repositories/jobs');
const trades = require('../repositories/trades');
const treasury = require('../repositories/treasury');
const gathering = require('../sim/gathering');
const { processOf } = require('../sim/processing');
const worldSim = require('../sim/world');
const worldFeed = require('./worldFeedService');
const { shownKind, maxDurability } = require('../sim/building');
const { RENAME } = require('../constants/renames');
const { BUILDINGS, TAVERN, UPKEEP, REST, LAND } = require('../constants/buildings');
const { ITEM_TYPES } = require('../constants/items');
const { categoryOf } = require('../sim/itemOrder');

const STORAGE = 'storage';
// Постройки со складом: «Склад», усадьба, шалаш, добывающие (их склад — только свой ресурс).
// Отдельного «склада рода» нет (GDD §4.4.2): склады рода — склады его построек.
const STORAGE_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].storage));
// Склад только для своих видов — добывающие и перерабатывающие (GDD §3.9.4, §3.9.9).
const ONLY_KINDS = Object.freeze(STORAGE_KINDS.filter((k) => BUILDINGS[k].storage.only));
const EXTRACTION_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].extract));
const UPKEEP_EVENT = 'world.upkeep';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

class HouseError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_storage | walking | full | refused | raided | only_kind | no_item | no_room | not_here | no_access | capacity | no_coins | season | field_empty | field_full | no_seed | already_watered | bad_name | not_resident | paid_guest
    this.details = details;
  }
}

// ── Склады построек ───────────────────────────────────────────────────────────

/** Слайм в пути: до первого шага числится на старой клетке, но постройками её уже не пользуется. */
const isWalking = (slime) => slime.activity?.type === 'move';

/**
 * Склад, которым слайм пользуется здесь: свой шалаш или своя усадьба на этой клетке (их склады —
 * только на клетке, GDD §3.9), иначе постройка «Склад» на территории.
 */
/**
 * Все склады рода, доступные слайму здесь (GDD §3.9.4): свой шалаш и усадьба на этой клетке
 * (шалаш клетку не занимает — может стоять на клетке усадьбы), затем постройка «Склад» территории.
 */
async function storagesHere(db, slime) {
  if (isWalking(slime)) return []; // уже ушёл (GDD §4.4.2, баг игрока 2026-12-23)
  const { rows: huts } = await db.query(
    `SELECT * FROM buildings WHERE q = $1 AND r = $2 AND kind IN ('hut', 'manor') AND house_id = $3 AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY kind = 'hut' DESC, id`,
    [slime.q, slime.r, slime.house_id]
  );
  const list = [...huts];
  const cell = await db.query('SELECT territory_id FROM cells WHERE q = $1 AND r = $2', [slime.q, slime.r]);
  const territoryId = cell.rows[0]?.territory_id;
  if (territoryId) {
    const { rows } = await db.query(
      "SELECT * FROM buildings WHERE territory_id = $1 AND kind = 'storage' AND house_id = $2 AND status IN ('active', 'neglected') ORDER BY status = 'active' DESC, id LIMIT 1",
      [territoryId, slime.house_id]
    );
    if (rows[0]) list.push(rows[0]);
  }
  // Склад добывающей или перерабатывающей постройки на этой клетке — последним: он только для своих видов (GDD §3.9.4, §3.9.9).
  const { rows: extract } = await db.query(
    "SELECT * FROM buildings WHERE q = $1 AND r = $2 AND kind = ANY($3::text[]) AND house_id = $4 AND status IN ('active', 'neglected') ORDER BY id",
    [slime.q, slime.r, ONLY_KINDS, slime.house_id]
  );
  return [...list, ...extract];
}

/**
 * Единственные виды, которые принимает склад постройки: добывающая — свой ресурс, перерабатывающая —
 * сырьё и продукцию (GDD §3.9.4, §3.9.9); склад для всего — null. @returns {string[]|null}
 */
function storageOnly(b) {
  const only = BUILDINGS[b.kind]?.storage?.only;
  return only ? [].concat(only) : null;
}

/** Подходит ли вид складу постройки: склад для всего или вид — из его собственных. */
const storageFits = (b, typeKey) => storageOnly(b)?.includes(typeKey) ?? true;

/** Вред перерабатывающей постройки (GDD §3.9.9) — для карточки; у остальных null. share — в процентах. */
async function harmOf(db, b) {
  const pollution = BUILDINGS[b.kind]?.pollution;
  if (!pollution) return null;
  const { rows: [cell] } = await db.query('SELECT spoiled FROM cells WHERE q = $1 AND r = $2', [b.q, b.r]);
  return { spoiled: cell?.spoiled || [], radius: pollution.radius, share: Math.round(pollution.share * 100), monster: require('../sim/husbandry').wildOf(b), active: b.status === 'active', yard: Boolean(BUILDINGS[b.kind].yard) };
}

/** Хозяин выбирает, что делает постройка с несколькими рецептами (кузница, GDD §3.9.9); можно издалека. */
async function setProduct(db, slime, buildingId, product) {
  const b = await require('../repositories/land').getBuilding(db, buildingId, { forUpdate: true });
  if (!b || Number(b.house_id) !== Number(slime.house_id) || !BUILDINGS[b.kind]?.process?.recipes?.includes(product)) throw new HouseError('no_access');
  await db.query("UPDATE buildings SET state = COALESCE(state, '{}'::jsonb) || $2 WHERE id = $1", [b.id, JSON.stringify({ product })]);
  return product;
}

/**
 * Склад здесь: с storageId — именно он, если доступен отсюда; без — главный (шалаш, усадьба,
 * «Склад» — в таком порядке; его же берёт АФК).
 */
async function storageHere(db, slime, storageId = null) {
  const list = await storagesHere(db, slime);
  if (storageId) return list.find((b) => Number(b.id) === Number(storageId)) || null;
  return list.find((b) => !storageOnly(b)) || null; // главный — склад для всего
}

/** Кто из слаймов рода сейчас может пользоваться этим складом (правило storagesHere) — id. */
async function slimesAtStorage(db, st) {
  const { rows } = await db.query(
    `SELECT s.id FROM slimes s LEFT JOIN cells c ON c.q = s.q AND c.r = s.r
      WHERE s.house_id = $1 AND COALESCE(s.activity->>'type', '') <> 'move' AND CASE WHEN $2 = 'storage' THEN c.territory_id = $3 ELSE s.q = $4 AND s.r = $5 END`,
    [st.house_id, st.kind, st.territory_id, st.q, st.r]
  );
  return rows.map((r) => Number(r.id));
}

/** Ключ подписи кнопки склада по виду постройки. */
function storageButtonKey(b) {
  if (storageOnly(b)) return 'house.btn_extract_storage';
  return b.kind === 'hut' ? 'house.btn_hut_storage' : b.kind === 'manor' ? 'house.btn_manor_storage' : 'house.btn_storage';
}

async function listStorage(db, storageId) {
  const { rows } = await db.query(
    'SELECT * FROM items WHERE container_type = $1 AND container_id = $2 ORDER BY type_key, id',
    [STORAGE, storageId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/** Число мест склада: знание «Большой склад» страны владельца — 90 вместо 60 (слой 9c). */
async function storageSlots(db, storage) {
  if (storage.kind !== 'storage') return BUILDINGS[storage.kind].storage.slots; // шалаш — 10, усадьба — 20, без знаний
  const big = await require('./knowledgeService').has(db, storage.house_id, 'big_storage');
  return big ? require('../constants/science').SCIENCE.effects.storageSlots : BUILDINGS.storage.storage.slots;
}

/** Принимает ли склад вид вещей (GDD §4.4.2, пожелание игроков P5): правило склада для того, что несут слаймы. */
const storageAccepts = (b, typeKey) => !(b.refused || []).includes(typeKey);

/** Виды, приём которых можно выключить: еда, сырьё и материалы. */
const ACCEPT_KINDS = Object.freeze(Object.keys(ITEM_TYPES).filter((k) => ['food', 'raw'].includes(categoryOf(k)) && !treasury.isCoin(k)));

/** Свой склад рода издалека: действующий, с замком на строку. */
async function ownStorage(db, houseId, storageId) {
  const b = await land.getBuilding(db, storageId, { forUpdate: true });
  if (!b || Number(b.house_id) !== Number(houseId) || !STORAGE_KINDS.includes(b.kind) || !['active', 'neglected'].includes(b.status) || b.upgrade_of) throw new HouseError('no_storage');
  return b;
}

/** Принимать ли вид на склад (accept); издалека. @returns {string[]} что склад теперь не принимает */
async function setStorageAccept(db, houseId, storageId, typeKey, accept) {
  const b = await ownStorage(db, houseId, storageId);
  if (storageOnly(b) || !ACCEPT_KINDS.includes(typeKey)) throw new HouseError('no_item');
  const refused = ACCEPT_KINDS.filter((k) => (k === typeKey ? !accept : !storageAccepts(b, k)));
  await db.query('UPDATE buildings SET refused = $2 WHERE id = $1', [b.id, refused]);
  return refused;
}

/**
 * Выбросить со своего склада издалека (GDD §4.4.2): стопку или её часть, безвозвратно. Пока склад
 * грабят — нельзя: иначе добычу можно было бы уничтожить из-под носа разбойника.
 */
async function discardFromStorage(db, slime, storageId, itemId, quantity) {
  const b = await ownStorage(db, slime.house_id, storageId);
  if ((await require('./intruderService').raidersOf(db, [b.id])).size) throw new HouseError('raided');
  const { rows: [item] } = await db.query('SELECT * FROM items WHERE id = $1 AND container_type = $2 AND container_id = $3 FOR UPDATE', [itemId, STORAGE, b.id]);
  if (!item) throw new HouseError('no_item');
  return destroy(db, slime, item, quantity);
}

/** Уничтожить стопку или её часть с записью в журнал. */
async function destroy(db, slime, item, quantity) {
  const q = Math.max(1, Math.min(Number(item.quantity), Number(quantity) || Number(item.quantity)));
  if (q >= Number(item.quantity)) await db.query('DELETE FROM items WHERE id = $1', [item.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [item.id, q]);
  await events.addJournalEntry(db, { houseId: slime.house_id, slimeId: slime.id, type: 'item.dropped', params: { item: item.type_key, quantity: q } });
  return { typeKey: item.type_key, quantity: q };
}

/** Почему склада здесь нет: слайм уже идёт или склада нет вовсе. */
const noStorageCode = (slime) => (isWalking(slime) ? 'walking' : 'no_storage');

/** Положить вещь из сумки на склад (стоя на его территории). */
async function putToStorage(db, slime, itemId, quantity, storageId = null) {
  let st = await storageHere(db, slime, storageId);
  if (!st) throw new HouseError(noStorageCode(slime));
  const { rows } = await db.query(
    "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 AND equipped_slot IS NULL FOR UPDATE",
    [itemId, slime.id]
  );
  const item = rows[0];
  if (!item || treasury.isCoin(item.type_key)) throw new HouseError('no_item'); // монет на складах нет (GDD §4.4.1)
  // Склад вид не принимает (GDD §4.4.2): без явного выбора — другой свой склад клетки, который принимает.
  if (!storageAccepts(st, item.type_key)) {
    const other = storageId ? null : (await storagesHere(db, slime)).find((b) => !storageOnly(b) && storageAccepts(b, item.type_key));
    if (!other) throw new HouseError('refused');
    st = other;
  }
  // Склад добывающей постройки — «готовая продукция»: только свой ресурс (GDD §3.9.4).
  if (!storageFits(st, item.type_key)) throw new HouseError('only_kind', { only: storageOnly(st) });
  const content = await listStorage(db, st.id);
  const types = new Set(content.map((i) => i.type_key));
  if (!types.has(item.type_key) && types.size >= (await storageSlots(db, st))) throw new HouseError('full');
  const q = Math.max(1, Math.min(Number(item.quantity), Number(quantity) || Number(item.quantity)));
  await trades.moveItem(db, item, q, STORAGE, st.id);
  return { typeKey: item.type_key, quantity: q, quality: item.quality };
}

/**
 * Выбросить из сумки (GDD §3.13.2): стопку или её часть, безвозвратно; надетое — нельзя.
 * @returns {{ typeKey, quantity }}
 */
async function dropItem(db, slime, itemId, quantity) {
  const { rows: [item] } = await db.query(
    "SELECT * FROM items WHERE id = $1 AND container_type = 'slime' AND container_id = $2 FOR UPDATE", [itemId, slime.id]
  );
  if (!item) throw new HouseError('no_item');
  if (item.equipped_slot) throw new HouseError('equipped');
  return destroy(db, slime, item, quantity);
}

/**
 * Взять со склада в сумку. Не влезает всё — берётся сколько влезет (пожелание игрока 2026-12-13);
 * не влезает ни одной — no_room. @returns {{ typeKey, quantity, quality, asked }} asked — сколько просили
 */
async function takeFromStorage(db, slime, itemId, quantity, storageId = null) {
  const st = await storageHere(db, slime, storageId);
  if (!st) throw new HouseError(noStorageCode(slime));
  const { rows } = await db.query('SELECT * FROM items WHERE id = $1 AND container_type = $2 AND container_id = $3 FOR UPDATE', [itemId, STORAGE, st.id]);
  const item = rows[0];
  if (!item) throw new HouseError('no_item');
  const asked = Math.max(1, Math.min(Number(item.quantity), Number(quantity) || Number(item.quantity)));
  const room = gathering.inventoryRoom(await items.listInventory(db, slime.id), item.type_key, await items.inventoryLimits(db, slime.id));
  const q = Math.min(asked, room);
  if (q < 1) throw new HouseError('no_room');
  // Часть стопки отделяется «в пути» и сразу ложится в сумку (сливаясь с такой же стопкой).
  const movedId = await trades.moveItem(db, item, q, 'transit', st.id);
  const moved = (await db.query('SELECT * FROM items WHERE id = $1', [movedId])).rows[0];
  await trades.deliver(db, { ...moved, quantity: Number(moved.quantity) }, { slimeId: slime.id, houseId: slime.house_id });
  return { typeKey: item.type_key, quantity: q, quality: item.quality, asked };
}

async function addToContainer(db, containerType, containerId, typeKey, quantity, quality = 3) {
  // Стопка того же качества (GDD §3.13.3): разное качество — разные стопки.
  const { rows } = await db.query(
    `UPDATE items SET quantity = quantity + $4 WHERE id = (SELECT id FROM items WHERE container_type = $1 AND container_id = $2
       AND type_key = $3 AND quality = $5 AND rarity = 1 AND maker_slime_id IS NULL AND durability IS NULL AND attrs = '{}'::jsonb
       ORDER BY id LIMIT 1 FOR UPDATE) RETURNING id`,
    [containerType, containerId, typeKey, quantity, quality]
  );
  if (!rows[0]) {
    await db.query('INSERT INTO items (type_key, quantity, quality, container_type, container_id) VALUES ($1, $2, $3, $4, $5)', [typeKey, quantity, quality, containerType, containerId]);
  }
}

// Порядок складов рода (GDD §4.4.2): «Склад» → усадьба → шалаш → добывающие.
const KIND_ORDER_SQL = "kind = 'storage' DESC, kind = 'manor' DESC, kind = 'hut' DESC";

/**
 * Свой склад на территории, куда можно положить typeKey (GDD §4.4.2): любой вид, в запустении
 * тоже; склад добывающей — только для своего ресурса. Нет — null.
 */
async function storageOn(db, houseId, territoryId, typeKey) {
  if (!territoryId) return null;
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND territory_id = $2 AND kind = ANY($3::text[]) AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY status = 'active' DESC, ${KIND_ORDER_SQL}, id`,
    [houseId, territoryId, STORAGE_KINDS]
  );
  const fit = rows.filter((b) => storageFits(b, typeKey));
  return fit.find((b) => storageAccepts(b, typeKey)) || fit[0] || null; // не принимает никто — всё равно на склад: доход не теряется
}

/** Есть ли у рода хоть один действующий склад (любой постройки, GDD §4.4.2). */
async function hasStorage(db, houseId) {
  const { rows } = await db.query("SELECT 1 FROM buildings WHERE house_id = $1 AND kind = ANY($2::text[]) AND status = 'active' LIMIT 1", [houseId, STORAGE_KINDS]);
  return rows.length > 0;
}

/** Слайм рода для вещей «без места» (GDD §4.4.2): выбранный игроком, иначе первый. */
async function fallbackSlime(db, houseId) {
  const { rows: [r] } = await db.query(
    `SELECT COALESCE(
       (SELECT s.id FROM slimes s JOIN houses h ON h.id = s.house_id JOIN users u ON u.user_id = h.user_id
         WHERE s.house_id = $1 AND s.id = u.selected_slime_id),
       (SELECT s.id FROM slimes s WHERE s.house_id = $1 ORDER BY s.ordinal LIMIT 1)) AS id`,
    [houseId]
  );
  return r?.id ? Number(r.id) : null;
}

/**
 * Не влезло в сумку (награда рейда, лут руин, GDD §3.13.2, §4.4.2): монеты — в казну; вещи — на
 * свой склад этой территории; нет — слайму сверх сумки (перегруз). parts — [{ quality, quantity }].
 * @returns {'storage'|'bag'|'treasury'} куда ушло
 */
async function overflow(db, slime, territoryId, typeKey, parts) {
  if (treasury.isCoin(typeKey)) {
    for (const p of parts) await treasury.add(db, slime.house_id, typeKey, p.quantity);
    return 'treasury';
  }
  const st = await storageOn(db, slime.house_id, territoryId, typeKey);
  if (st) {
    for (const p of parts) await addToContainer(db, STORAGE, st.id, typeKey, p.quantity, p.quality ?? 3);
    return 'storage';
  }
  for (const p of parts) await items.addToInventory(db, slime.id, { typeKey, quantity: p.quantity, quality: p.quality ?? 3 });
  return 'bag';
}

/**
 * Шалаш — временный (GDD §3.9.4): через LAND.hutDays реальных дней после постройки сносится сам.
 * Содержимое склада — на свой склад территории (нет — слайму сверх сумки, GDD §4.4.2), жильцы теряют ночлег, владельцу — одно
 * сообщение. Стройки шалашей не трогаем. @returns {number} снесено
 */
async function expireHuts(db, now) {
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE kind = 'hut' AND status IN ('active', 'neglected') AND completed_at IS NOT NULL
      AND completed_at <= $1 ORDER BY id FOR UPDATE`,
    [new Date(now.getTime() - LAND.hutDays * DAY)]
  );
  for (const b of rows) {
    // Сначала шалаш рушится, потом раздаёт вещи: иначе income выбрал бы его же склад (GDD §4.4.2).
    await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE id = $1", [b.id]);
    const content = await listStorage(db, b.id);
    await db.query("DELETE FROM items WHERE container_type = $1 AND container_id = $2", [STORAGE, b.id]);
    for (const it of content) await income(db, b.house_id, b.territory_id, it.type_key, Number(it.quantity), it.quality);
    await db.query('DELETE FROM shelters WHERE building_id = $1', [b.id]);
    const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [b.house_id]);
    const t = await land.getTerritory(db, b.territory_id);
    await events.enqueueMessage(db, {
      chatId: house.user_id,
      payload: {
        key: content.length ? 'house.hut_expired_moved' : 'house.hut_expired', params: { ...coords.params(b), days: LAND.hutDays },
        localized: { territory: { ru: t.name_ru, en: t.name_en } },
        lists: { moved: content.map((it) => ({ typeKey: it.type_key, quantity: Number(it.quantity) })) }
      }
    });
  }
  return rows.length;
}

/**
 * Доход рода (GDD §4.4): монеты и вдохновение — в казну; вещи (урожай, снос, налог ресурсом) —
 * на свой склад этой территории, нет — выбранному слайму сверх сумки. В казну вещи не идут.
 * @returns {'treasury'|'storage'|'bag'|null}
 */
async function income(db, houseId, territoryId, typeKey, quantity, quality = 3) {
  if (!(quantity > 0)) return null;
  if (treasury.isCoin(typeKey) || typeKey.startsWith('inspiration_')) {
    await treasury.add(db, houseId, typeKey, quantity);
    return 'treasury';
  }
  const st = await storageOn(db, houseId, territoryId, typeKey);
  if (st) {
    await addToContainer(db, STORAGE, st.id, typeKey, quantity, quality);
    return 'storage';
  }
  const slimeId = await fallbackSlime(db, houseId);
  if (!slimeId) return null;
  await items.addToInventory(db, slimeId, { typeKey, quantity, quality });
  return 'bag';
}

/**
 * Списать need = {type: n} (GDD §4.4): монеты — из казны рода, вещи — со всех своих складов, и в
 * запустении тоже, сначала этой территории: «Склад», усадьба, шалаши, добывающие (содержание
 * §3.9.5, материалы работника §3.14). Не хватило хоть чего-то — ничего не списано.
 * Опция allKinds оставлена для совместимости: склады теперь всегда любые. @returns {boolean}
 */
async function takeFromStorages(db, houseId, territoryId, need, _opts = {}) {
  const coinNeed = Object.entries(need).filter(([type, n]) => treasury.isCoin(type) && n > 0);
  for (const [type, n] of coinNeed) if ((await treasury.count(db, houseId, type)) < n) return false;
  const itemNeed = Object.fromEntries(Object.entries(need).filter(([type, n]) => !treasury.isCoin(type) && n > 0));
  if (Object.keys(itemNeed).length && !(await takeItemsFromStorages(db, houseId, territoryId, itemNeed))) return false;
  for (const [type, n] of coinNeed) await treasury.take(db, houseId, type, n);
  return true;
}

async function takeItemsFromStorages(db, houseId, territoryId, need) {
  const { rows: stores } = await db.query(
    `SELECT id FROM buildings WHERE house_id = $1 AND kind = ANY($3::text[]) AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY (territory_id = $2) DESC, ${KIND_ORDER_SQL}, id`,
    [houseId, territoryId, STORAGE_KINDS]
  );
  return takeItemsFrom(db, stores.map((s) => s.id), need);
}

/**
 * Сырьё работника перерабатывающей постройки b (GDD §3.9.9): сначала со склада её самой, недостающее —
 * с других складов рода, и в запустении тоже (своя территория первой): склады для всего, добывающие,
 * перерабатывающие. У другой перерабатывающей не берёт её собственное сырьё. Не хватило — ничего не списано.
 * check — только проверить. taken — что списано: { вид: [{ quality, quantity }] }.
 * @returns {null | { fetched: boolean }} fetched — что-то взято не со своего склада
 */
async function takeProcessInputs(db, b, need, taken = {}, { check = false } = {}) {
  const types = Object.keys(need).filter((t) => need[t] > 0);
  const { rows: stores } = await db.query(
    `SELECT id, kind, state FROM buildings WHERE house_id = $1 AND id <> $3 AND kind = ANY($4::text[]) AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY (territory_id = $2) DESC, ${KIND_ORDER_SQL}, id`,
    [b.house_id, b.territory_id, b.id, STORAGE_KINDS]
  );
  const rank = new Map([[Number(b.id), 0]]);
  const ownRaw = new Map(); // склад другой перерабатывающей → её сырьё
  stores.forEach((s, i) => {
    rank.set(Number(s.id), i + 1);
    const p = BUILDINGS[s.kind]?.process ? processOf(s) : null;
    if (p) ownRaw.set(Number(s.id), new Set(Object.keys(p.inputs)));
  });
  const { rows } = await db.query(
    `SELECT id, container_id, type_key, quantity, quality FROM items
      WHERE container_type = $1 AND container_id = ANY($2::bigint[]) AND type_key = ANY($3::text[]) ORDER BY id FOR UPDATE`,
    [STORAGE, [...rank.keys()], types]
  );
  const have = rows
    .filter((i) => !ownRaw.get(Number(i.container_id))?.has(i.type_key))
    .sort((x, y) => rank.get(Number(x.container_id)) - rank.get(Number(y.container_id)) || Number(x.id) - Number(y.id));
  let fetched = false;
  for (const type of types) {
    let left = need[type];
    for (const i of have.filter((x) => x.type_key === type)) {
      if (left <= 0) break;
      if (Number(i.container_id) !== Number(b.id)) fetched = true;
      left -= Number(i.quantity);
    }
    if (left > 0) return null;
  }
  if (check) return { fetched };
  for (const type of types) {
    let left = need[type];
    for (const i of have.filter((x) => x.type_key === type)) {
      if (left <= 0) break;
      const q = Number(i.quantity);
      (taken[type] ||= []).push({ quality: Number(i.quality), quantity: Math.min(q, left) });
      if (q <= left) { await db.query('DELETE FROM items WHERE id = $1', [i.id]); left -= q; } else {
        await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [i.id, left]);
        left = 0;
      }
    }
  }
  return { fetched };
}

/**
 * Списать need = {type: n} со складов ids по порядку строк; не хватило — ничего не списано.
 * taken — сюда пишется, что списано: { вид: [{ quality, quantity }] }.
 * @returns {boolean}
 */
async function takeItemsFrom(db, ids, need, taken = {}) {
  if (!ids.length) return false;
  const { rows: have } = await db.query(
    `SELECT id, type_key, quantity, quality FROM items WHERE container_type = $1 AND container_id = ANY($2::bigint[]) ORDER BY id FOR UPDATE`,
    [STORAGE, ids]
  );
  for (const [type, n] of Object.entries(need)) {
    if (have.filter((i) => i.type_key === type).reduce((s, i) => s + Number(i.quantity), 0) < n) return false;
  }
  for (const [type, n] of Object.entries(need)) {
    let left = n;
    for (const i of have.filter((x) => x.type_key === type)) {
      if (left <= 0) break;
      const q = Number(i.quantity);
      (taken[type] ||= []).push({ quality: Number(i.quality), quantity: Math.min(q, left) });
      if (q <= left) { await db.query('DELETE FROM items WHERE id = $1', [i.id]); left -= q; } else {
        await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [i.id, left]);
        left = 0;
      }
    }
  }
  return true;
}

// ── Убежища и отдых ───────────────────────────────────────────────────────────

async function shelterOf(db, slimeId) {
  const { rows } = await db.query(
    'SELECT s.*, b.kind, b.q, b.r, b.status, b.house_id AS owner_house_id FROM shelters s JOIN buildings b ON b.id = s.building_id WHERE s.slime_id = $1',
    [slimeId]
  );
  return rows[0] || null;
}

/** Действует ли убежище: постройка стоит, аренда (если есть) оплачена. */
function shelterActive(s, now) {
  return Boolean(s) && s.status === 'active' && (!s.paid_until || new Date(s.paid_until) > now);
}

/** Действующее убежище слайма или null (воскрешение в его клетке, GDD §3.3). */
async function activeShelter(db, slimeId, now) {
  const s = await shelterOf(db, slimeId);
  return shelterActive(s, now) ? s : null;
}

async function occupants(db, buildingId, now) {
  // Жильцы и гости на один сон (GDD §3.5.8).
  const { rows } = await db.query(
    `SELECT (SELECT count(*) FROM shelters WHERE building_id = $1 AND (paid_until IS NULL OR paid_until > $2))::int
          + (SELECT count(*) FROM slimes WHERE activity->>'type' = 'sleep' AND activity->>'guest' = $1::text)::int AS n`,
    [buildingId, now]
  );
  return rows[0].n;
}

/**
 * Кто живёт в постройке (GDD §3.5.1): жильцы (свои — бессрочно, гости за плату — до срока) и
 * слаймы рода, занявшие место на один сон (guest). Свои — первыми.
 */
async function residents(db, buildingId, now) {
  const { rows } = await db.query(
    `SELECT s.id, s.name, s.emoji, s.house_id, h.name AS house_name, r.paid_until, r.guest
       FROM (SELECT slime_id, paid_until, false AS guest FROM shelters WHERE building_id = $1 AND (paid_until IS NULL OR paid_until > $2)
             UNION ALL
             SELECT id, NULL, true FROM slimes WHERE activity->>'type' = 'sleep' AND activity->>'guest' = $1::text) r
       JOIN slimes s ON s.id = r.slime_id JOIN houses h ON h.id = s.house_id
      ORDER BY r.guest, r.paid_until NULLS FIRST, s.id`,
    [buildingId, now]
  );
  return rows.map((r) => ({
    id: Number(r.id), name: r.name, emoji: r.emoji || null, houseId: Number(r.house_id), houseName: r.house_name || null,
    until: r.paid_until ? new Date(r.paid_until).toISOString() : null, guest: r.guest
  }));
}

/**
 * Выселить своего слайма из постройки рода (GDD §3.5.1) — издалека. Снявшего комнату за плату — нельзя
 * до конца оплаченного срока. Спит прямо сейчас — досыпает гостем: место занято, пока не проснётся.
 */
async function evict(db, owner, buildingId, slimeId, now) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || Number(b.house_id) !== Number(owner.house_id)) throw new HouseError('no_access');
  const { rows: [r] } = await db.query('SELECT paid_until FROM shelters WHERE slime_id = $1 AND building_id = $2 FOR UPDATE', [slimeId, b.id]);
  if (!r) throw new HouseError('not_resident');
  if (r.paid_until && new Date(r.paid_until) > now) throw new HouseError('paid_guest');
  await db.query('DELETE FROM shelters WHERE slime_id = $1', [slimeId]);
  await db.query(
    `UPDATE slimes SET activity = activity || jsonb_build_object('guest', $2::bigint)
      WHERE id = $1 AND activity->>'type' = 'sleep' AND (activity->>'shelter')::boolean AND q = $3 AND r = $4`,
    [slimeId, b.id, b.q, b.r]
  );
}

/**
 * Убежища слайма (GDD §3.5.8): все жилые постройки рода и своё снятое место, ближние первыми.
 * mine — «ночует здесь»; residents — кто живёт.
 */
async function sheltersFor(db, slime, now) {
  const own = await activeShelter(db, slime.id, now);
  const { rows } = await db.query(
    `SELECT * FROM buildings WHERE upgrade_of IS NULL AND status = 'active'
       AND ((house_id = $1 AND kind = ANY($2::text[])) OR id = $3)`,
    [slime.house_id, HOME_KINDS, own?.building_id ?? null]
  );
  const out = [];
  for (const b of rows) {
    out.push({
      id: Number(b.id), kind: b.kind, name: Number(b.house_id) === Number(slime.house_id) ? b.name || null : null, q: Number(b.q), r: Number(b.r),
      steps: hex.distance(slime, b), capacity: BUILDINGS[b.kind].shelter.capacity, occupants: await occupants(db, b.id, now),
      mine: Number(own?.building_id) === Number(b.id), residents: await residents(db, b.id, now)
    });
  }
  return out.sort((a, b) => a.steps - b.steps || a.id - b.id);
}

/**
 * Своё название постройки (GDD §3.9.8, §4.2): первое бесплатно, дальше — монеты казны; пустая строка
 * или null — убрать, даром. Новое название видят все в «Летописи мира», поэтому знаки — как в именах.
 * @returns {{ name: string|null, price: number }}
 */
async function renameBuilding(db, slime, buildingId, text) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || ['ruined', 'cancelled', 'abandoned'].includes(b.status)) throw new HouseError('no_item');
  if (Number(b.house_id) !== Number(slime.house_id)) throw new HouseError('no_access');
  const name = String(text ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (name === (b.name || '')) return { name: name || null, price: 0 };
  if (!name) {
    await db.query('UPDATE buildings SET name = NULL WHERE id = $1', [b.id]);
    return { name: null, price: 0 };
  }
  if ([...name].length > LAND.nameMax || !/^[\p{L}\p{N} '\-]+$/u.test(name)) throw new HouseError('bad_name', { max: LAND.nameMax });
  const price = require('./renameService').buildingPrice(b);
  if (!(await treasury.take(db, b.house_id, RENAME.coin, price))) throw new HouseError('no_money', { n: price });
  await db.query('UPDATE buildings SET name = $2, renames = renames + 1 WHERE id = $1', [b.id, name]);
  await require('./worldFeedService').onBuildingNamed(db, b, await land.getTerritory(db, b.territory_id), name);
  return { name, price };
}

/** Убежища рода, где свои живут бесплатно: усадьба, (старый) дом рода, шалаш. */
const HOME_KINDS = Object.freeze(['manor', 'house_home', 'hut']);
/** Убежища, где чужие снимают комнату за плату владельцу. */
const RENT_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].shelter?.rent));

/** Сделать убежище рода (усадьба, дом рода, шалаш) убежищем слайма — свой род, стоя на клетке. */
async function settleHome(db, slime, buildingId, now) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || !HOME_KINDS.includes(b.kind) || b.status !== 'active') throw new HouseError('no_item');
  if (b.house_id !== slime.house_id) throw new HouseError('no_access');
  if (b.q !== slime.q || b.r !== slime.r) throw new HouseError('not_here');
  const cur = await shelterOf(db, slime.id);
  const capacity = BUILDINGS[b.kind].shelter.capacity;
  if (Number(cur?.building_id) !== Number(b.id) && (await occupants(db, b.id, now)) >= capacity) {
    throw new HouseError('capacity', { max: capacity });
  }
  await db.query(
    'INSERT INTO shelters (slime_id, building_id, paid_until) VALUES ($1, $2, NULL) ON CONFLICT (slime_id) DO UPDATE SET building_id = $2, paid_until = NULL',
    [slime.id, b.id]
  );
}

/** Цена комнаты (таверна, усадьба). */
function tavernPrice(b) {
  return { coin: b.state?.coin || TAVERN.defaultCoin, price: b.state?.price || TAVERN.defaultPrice };
}

/**
 * Снять комнату на сутки (стоя на клетке): в чужой таверне или свободное место в чужой усадьбе;
 * монеты — владельцу. В своей усадьбе не снимают — там заселяются бесплатно.
 */
async function rentRoom(db, slime, buildingId, now) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || !RENT_KINDS.includes(b.kind) || b.status !== 'active') throw new HouseError('no_item');
  if (HOME_KINDS.includes(b.kind) && b.house_id === slime.house_id) throw new HouseError('no_access');
  if (b.q !== slime.q || b.r !== slime.r) throw new HouseError('not_here');
  const cur = await shelterOf(db, slime.id);
  const same = Number(cur?.building_id) === Number(b.id);
  const capacity = BUILDINGS[b.kind].shelter.capacity;
  if (!same && (await occupants(db, b.id, now)) >= capacity) throw new HouseError('capacity', { max: capacity });
  const { coin, price } = tavernPrice(b);
  if (b.house_id !== slime.house_id) {
    if (!(await items.takeFromInventory(db, slime.id, coin, price))) throw new HouseError('no_coins', { coin, amount: price });
    await income(db, b.house_id, b.territory_id, coin, price);
  }
  const from = same && cur.paid_until && new Date(cur.paid_until) > now ? new Date(cur.paid_until) : now;
  const until = new Date(from.getTime() + TAVERN.nightHours * HOUR);
  await db.query(
    'INSERT INTO shelters (slime_id, building_id, paid_until) VALUES ($1, $2, $3) ON CONFLICT (slime_id) DO UPDATE SET building_id = $2, paid_until = $3',
    [slime.id, b.id, until]
  );
  return until;
}

async function setTavernPrice(db, slime, buildingId, { coin, price }) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || !RENT_KINDS.includes(b.kind) || b.house_id !== slime.house_id) throw new HouseError('no_access');
  await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [b.id, JSON.stringify({ coin, price })]);
}

/** Спит ли слайм в своём убежище: стоит на его клетке, оно действует и оплачено. */
async function sleepsInShelter(db, slime, now) {
  const s = await shelterOf(db, slime.id);
  if (!s || s.status !== 'active' || s.q !== slime.q || s.r !== slime.r) return false;
  return !s.paid_until || new Date(s.paid_until) > now;
}

/** Ночлег на рабочем месте (GDD §3.14.8) — как в шалаше: та же скорость сна и тот же отдых. */
const WORK_BED = BUILDINGS.hut.shelter;

/**
 * Рабочее место слайма для ночлега: постройка, где он нанят, если она действует, — { building_id, kind, q, r }
 * или null. Места жильцов не занимает; своё убежище слайма не меняется.
 */
async function workBedOf(db, slimeId) {
  const j = await jobs.jobOfSlime(db, slimeId);
  if (!j || j.building_status !== 'active' || Number(j.building_house_id) !== Number(j.house_id)) return null;
  return { building_id: Number(j.building_id), kind: j.kind, q: Number(j.q), r: Number(j.r) };
}

/** Множитель прироста практики: отдых после сна в убежище. */
function restMultiplier(slime, now) {
  return slime.rested_until && new Date(slime.rested_until) > now ? 1 + Number(slime.rest_bonus ?? REST.bonus) : 1;
}

// ── Содержание ────────────────────────────────────────────────────────────────

async function scheduleUpkeep(db, now) {
  const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [UPKEEP_EVENT]);
  if (rows.length) return false;
  await events.scheduleEvent(db, { type: UPKEEP_EVENT, dueAt: worldSim.nextSeasonStart(now), payload: {} });
  return true;
}

/**
 * Недельное содержание (GDD §3.9.5): со складов рода; не хватило — запустение и −25 % прочности;
 * на нуле — разрушена; разрушенная усадьба — земля ничья.
 * @returns {{ paid: number, neglected: number, ruined: number }}
 */
async function collectUpkeep(db, now) {
  const out = { paid: 0, neglected: 0, ruined: 0 };
  const { rows } = await db.query("SELECT * FROM buildings WHERE status IN ('active', 'neglected') ORDER BY id FOR UPDATE");
  const fallenHalls = new Set(); // кварталы рухнувшей ратуши уже разрушены вместе с ней
  for (const b of rows) {
    const def = BUILDINGS[b.kind];
    if (!def?.upkeep || fallenHalls.has(Number(b.quarter_of))) continue;
    if (await takeFromStorages(db, b.house_id, b.territory_id, def.upkeep, { allKinds: true })) {
      if (b.status === 'neglected') {
        await land.setStatus(db, b.id, 'active');
        await require('./husbandryService').begin(db, b, now);
      }
      out.paid++;
      continue;
    }
    const max = maxDurability(b); // у замка, цитадели и дворца — своя (GDD §3.9.3a)
    const durability = Math.max(0, Number(b.durability ?? max) - Math.ceil(max * UPKEEP.neglectLoss));
    const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [b.house_id]);
    const t = await land.getTerritory(db, b.territory_id);
    const localized = { territory: { ru: t.name_ru, en: t.name_en } };
    if (durability > 0) {
      await db.query("UPDATE buildings SET status = 'neglected', durability = $2 WHERE id = $1", [b.id, durability]);
      out.neglected++;
      const lost = b.status === 'active' ? await require('./husbandryService').flee(db, b) : null; // стадо разбежалось (GDD §3.9.11)
      await events.enqueueMessage(db, { chatId: house.user_id, payload: { key: 'upkeep.neglected', localized, keys: { kind: `building.${shownKind(b)}` }, params: { durability, max }, ...(lost ? { lines: [{ key: lost }] } : {}) } });
      continue;
    }
    await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE id = $1", [b.id]);
    await land.clearRestoreStock(db, b.id); // сданное на содержание и ремонт рухнуло вместе с ней
    // Ратуша рухнула — кварталы города рушатся вместе с ней (GDD §3.9.6).
    if (b.kind === 'town_hall') fallenHalls.add(Number(b.id));
    if (b.kind === 'town_hall') await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE quarter_of = $1 AND status NOT IN ('ruined', 'cancelled')", [b.id]);
    if (b.kind === 'manor') await require('./seatService').dropUpgrade(db, b.id, now); // недостроенный замок — вместе с усадьбой
    out.ruined++;
    if (b.kind === 'library') await require('./knowledgeService').libraryDestroyed(db, b);
    await events.enqueueMessage(db, { chatId: house.user_id, payload: { key: 'upkeep.ruined', localized, keys: { kind: `building.${shownKind(b)}` }, params: {} } });
    if (def.claims && t.owner_house_id === b.house_id) {
      for (const other of await land.listBuildings(db, t.id)) {
        if (other.id !== b.id && other.status !== 'site' && !BUILDINGS[other.kind]?.claimless) await land.setStatus(db, other.id, 'abandoned', { at: now });
      }
      await land.setOwner(db, t.id, null, now);
      await worldFeed.onLandLost(db, t, b.house_id);
      await worldFeed.announceTitles(db);
    }
  }
  return out;
}

async function handleUpkeepEvent(db, event, now) {
  await collectUpkeep(db, now);
  await require('./roadService').collectUpkeep(db); // дороги — после построек (GDD §3.9.10)
  await events.scheduleEvent(db, { type: UPKEEP_EVENT, dueAt: worldSim.nextSeasonStart(new Date(Math.max(now.getTime(), new Date(event.due_at).getTime()) + 1000)), payload: {} });
  return 'done';
}

module.exports = {
  setProduct, storageSlots, dropItem, storageAccepts, ACCEPT_KINDS, setStorageAccept, discardFromStorage, slimesAtStorage, isWalking, noStorageCode,
  HouseError, STORAGE_KINDS, EXTRACTION_KINDS, storageOnly, storageFits, takeItemsFrom, takeProcessInputs, harmOf, HOME_KINDS, RENT_KINDS, expireHuts, hasStorage, storageOn, fallbackSlime, overflow, storageHere, storagesHere, storageButtonKey, listStorage, addToContainer, putToStorage, takeFromStorage, income, takeFromStorages,
  shelterOf, shelterActive, activeShelter, occupants, residents, evict, sheltersFor, renameBuilding, settleHome, rentRoom, tavernPrice, setTavernPrice, sleepsInShelter, WORK_BED, workBedOf, restMultiplier,
  scheduleUpkeep, collectUpkeep, handleUpkeepEvent, UPKEEP_EVENT
};
