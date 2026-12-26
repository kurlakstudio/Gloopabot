'use strict';

// Предметы и навыки слайма. Предмет — строка (GDD §13.4.2); стопка — одинаковые
// тип + качество в одном контейнере. Подпись мастера и класс — только у поштучных вещей
// (снаряжение, addGear), у стопок их нет (GDD §3.13.3, решение владельца 2026-12-16).

const treasury = require('./treasury');

const SLIME = 'slime';

async function listInventory(db, slimeId) {
  const { rows } = await db.query(
    `SELECT * FROM items WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL
      ORDER BY type_key, quality DESC, id`,
    [SLIME, slimeId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/**
 * Добавить в инвентарь, сложив в существующую стопку того же вида и качества. Класс и подпись
 * мастера у стопки не хранятся (GDD §3.13.3): еда разных поваров — одна стопка.
 */
async function addToInventory(db, slimeId, { typeKey, quantity, quality = 3 }) {
  // Монета — не вещь (GDD §4.4.1): «слайм получил монеты» = монеты в казну его рода.
  if (treasury.isCoin(typeKey)) {
    await treasury.add(db, await treasury.houseOfSlime(db, slimeId), typeKey, quantity);
    return null;
  }
  const rarity = 1;
  const makerSlimeId = null;
  const makerName = null;
  const { rows } = await db.query(
    `UPDATE items SET quantity = quantity + $7
      WHERE id = (
        SELECT id FROM items
         WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL
           AND type_key = $3 AND quality = $4 AND rarity = $5
           AND maker_slime_id IS NOT DISTINCT FROM $6
         ORDER BY id LIMIT 1 FOR UPDATE)
      RETURNING id`,
    [SLIME, slimeId, typeKey, quality, rarity, makerSlimeId, quantity]
  );
  if (rows[0]) return rows[0].id;
  const ins = await db.query(
    `INSERT INTO items (type_key, quantity, quality, rarity, maker_slime_id, maker_name, container_type, container_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [typeKey, quantity, quality, rarity, makerSlimeId, makerName, SLIME, slimeId]
  );
  return ins.rows[0].id;
}

/**
 * Забрать quantity предметов типа typeKey (с худшего качества).
 * @returns {false|{quality, rarity, quantity}[]} не хватило — false; иначе что списано (по качеству)
 */
async function takeFromInventory(db, slimeId, typeKey, quantity) {
  // Монеты платит казна рода слайма (GDD §4.4.1), где бы он ни был.
  if (treasury.isCoin(typeKey)) {
    const ok = await treasury.take(db, await treasury.houseOfSlime(db, slimeId), typeKey, quantity);
    return ok ? [{ quality: 3, rarity: 1, quantity }] : false;
  }
  const { rows } = await db.query(
    `SELECT id, quantity, quality, rarity FROM items
      WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL AND type_key = $3
      ORDER BY quality, id FOR UPDATE`,
    [SLIME, slimeId, typeKey]
  );
  const total = rows.reduce((s, r) => s + Number(r.quantity), 0);
  if (total < quantity) return false;
  let left = quantity;
  const taken = [];
  for (const r of rows) {
    if (left <= 0) break;
    const q = Number(r.quantity);
    if (q <= left) {
      await db.query('DELETE FROM items WHERE id = $1', [r.id]);
      taken.push({ quality: r.quality, rarity: r.rarity, quantity: q });
      left -= q;
    } else {
      await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [r.id, left]);
      taken.push({ quality: r.quality, rarity: r.rarity, quantity: left });
      left = 0;
    }
  }
  return taken;
}

/**
 * Вернуть в сумку то, что списал takeFromInventory, — тем же качеством и классом.
 * parts нет (занятие начато до слоя качества) — quantity обычного качества, как раньше.
 */
async function giveBack(db, slimeId, typeKey, parts, quantity) {
  if (!parts) return addToInventory(db, slimeId, { typeKey, quantity });
  for (const p of parts) await addToInventory(db, slimeId, { typeKey, quantity: p.quantity, quality: p.quality, rarity: p.rarity });
}

/** Забрать один предмет конкретной стопки (съесть, выбросить). @returns {object|null} */
async function takeOneById(db, slimeId, itemId) {
  const { rows } = await db.query(
    `SELECT * FROM items WHERE id = $1 AND container_type = $2 AND container_id = $3 FOR UPDATE`,
    [itemId, SLIME, slimeId]
  );
  const item = rows[0];
  if (!item) return null;
  if (Number(item.quantity) > 1) await db.query('UPDATE items SET quantity = quantity - 1 WHERE id = $1', [itemId]);
  else await db.query('DELETE FROM items WHERE id = $1', [itemId]);
  return item;
}

async function countByType(db, slimeId) {
  const { rows } = await db.query(
    `SELECT type_key, SUM(quantity)::int AS quantity FROM items
      WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NULL GROUP BY type_key`,
    [SLIME, slimeId]
  );
  return Object.fromEntries(rows.map((r) => [r.type_key, r.quantity]));
}

/**
 * Чем слайм может заплатить (GDD §4.4.1): вещи из сумки и монеты казны его рода. Для проверок
 * «хватает ли» перед takeFromInventory (монеты он списывает из казны).
 */
async function spendable(db, slimeId) {
  const counts = await countByType(db, slimeId);
  const houseId = await treasury.houseOfSlime(db, slimeId);
  if (houseId) for (const [k, n] of Object.entries(await treasury.coins(db, houseId))) counts[k] = (counts[k] || 0) + n;
  return counts;
}

/** Новый предмет снаряжения (не стакается: у каждого своя прочность). */
async function addGear(db, slimeId, { typeKey, durability, quality = 3, rarity = 1, makerSlimeId = null, makerName = null }) {
  const { rows } = await db.query(
    `INSERT INTO items (type_key, quantity, quality, rarity, durability, maker_slime_id, maker_name, container_type, container_id)
     VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [typeKey, quality, rarity, durability, makerSlimeId, makerName, SLIME, slimeId]
  );
  return rows[0].id;
}

async function listEquipped(db, slimeId) {
  const { rows } = await db.query(
    `SELECT * FROM items WHERE container_type = $1 AND container_id = $2 AND equipped_slot IS NOT NULL ORDER BY equipped_slot`,
    [SLIME, slimeId]
  );
  return rows.map((r) => ({ ...r, durability: r.durability === null ? null : Number(r.durability) }));
}

/** Надеть предмет из инвентаря в слот; предмет, бывший в слоте, — обратно в инвентарь. */
async function equip(db, slimeId, itemId, slot) {
  await db.query(
    `UPDATE items SET equipped_slot = NULL
      WHERE container_type = $1 AND container_id = $2 AND equipped_slot = $3`,
    [SLIME, slimeId, slot]
  );
  const { rowCount } = await db.query(
    `UPDATE items SET equipped_slot = $4
      WHERE id = $3 AND container_type = $1 AND container_id = $2 AND equipped_slot IS NULL`,
    [SLIME, slimeId, itemId, slot]
  );
  // Новый инструмент — поломка прежнего забыта (реакция АФК «Инструмент сломан»).
  if (rowCount === 1 && slot === 'tool') await db.query('UPDATE slimes SET broken_tool = NULL WHERE id = $1 AND broken_tool IS NOT NULL', [slimeId]);
  return rowCount === 1;
}

async function unequip(db, slimeId, slot) {
  const { rowCount } = await db.query(
    `UPDATE items SET equipped_slot = NULL WHERE container_type = $1 AND container_id = $2 AND equipped_slot = $3`,
    [SLIME, slimeId, slot]
  );
  return rowCount === 1;
}

/** Износ: снизить прочность предметов на amount (не ниже 0). @returns {{id, type_key}[]} сломавшиеся */
async function wearItems(db, itemIds, amount) {
  if (!itemIds.length) return [];
  const { rows } = await db.query('UPDATE items SET durability = GREATEST(0, durability - $2) WHERE id = ANY($1::bigint[]) RETURNING id, type_key, durability', [itemIds, amount]);
  return rows.filter((r) => Number(r.durability) <= 0);
}

/** Сломанное исчезает (GDD §3.13.1). toolSkill — навык сломавшегося надетого инструмента: запомнить у слайма. */
async function removeBroken(db, slimeId, itemIds, toolSkill = null) {
  if (itemIds.length) await db.query('DELETE FROM items WHERE id = ANY($1::bigint[])', [itemIds]);
  if (toolSkill) await db.query('UPDATE slimes SET broken_tool = $2 WHERE id = $1', [slimeId, toolSkill]);
}

/** Износ надетого на долю share от полной прочности. @returns [{ id, typeKey, from, to, broke }] — что и как изношено; broke — сломалось сейчас */
async function wearEquippedShare(db, slimeId, share, fullOf) {
  const worn = [];
  for (const it of await listEquipped(db, slimeId)) {
    const max = fullOf(it);
    if (!max || it.durability === null) continue;
    const from = Number(it.durability);
    const to = Math.max(0, from - max * share);
    await db.query('UPDATE items SET durability = $2 WHERE id = $1', [it.id, to]);
    worn.push({ id: it.id, broke: from > 0 && to <= 0, typeKey: it.type_key, from: Math.round(from), to: Math.round(to) });
  }
  return worn;
}

/** Штраф гибели: из каждой стопки ресурсов в инвентаре теряется доля share (вниз). @returns потери */
async function loseResourcesShare(db, slimeId, share, isResource) {
  const lost = [];
  for (const it of await listInventory(db, slimeId)) {
    if (!isResource(it.type_key)) continue;
    const n = Math.floor(it.quantity * share);
    if (n <= 0) continue;
    if (n >= it.quantity) await db.query('DELETE FROM items WHERE id = $1', [it.id]);
    else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [it.id, n]);
    lost.push({ typeKey: it.type_key, quantity: n });
  }
  return lost;
}

async function getSkill(db, slimeId, skill) {
  const { rows } = await db.query('SELECT * FROM slime_skills WHERE slime_id = $1 AND skill = $2', [slimeId, skill]);
  return rows[0]
    ? { ...rows[0], practice: Number(rows[0].practice) }
    : { slime_id: slimeId, skill, practice: 0, manual_successes: 0, mastered_at: null, theory: 0 };
}

async function saveSkill(db, slimeId, skill, { practice, manual_successes, mastered_at }, now) {
  await db.query(
    `INSERT INTO slime_skills (slime_id, skill, practice, manual_successes, mastered_at, last_used_at)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (slime_id, skill) DO UPDATE
       SET practice = EXCLUDED.practice, manual_successes = EXCLUDED.manual_successes,
           mastered_at = EXCLUDED.mastered_at, last_used_at = EXCLUDED.last_used_at`,
    [slimeId, skill, practice, manual_successes, mastered_at, now]
  );
}

/** Лимиты сумки слайма: грузоподъёмность растёт со «Странствием» (слой 7c). */
/** Перегруз: вес вещей больше грузоподъёмности (GDD §3.13.2). @returns {{over:boolean, weight, max}} */
async function overloadOf(db, slimeId) {
  const { inventoryLoad } = require('../sim/gathering');
  const { weight } = inventoryLoad(await listInventory(db, slimeId));
  const { baseWeightKg } = await inventoryLimits(db, slimeId);
  return { over: weight > baseWeightKg + 1e-9, weight, max: baseWeightKg };
}

/**
 * Множитель времени шага от вещей (GDD §3.13): перегруз (×2) и надетое (хитиновые черевички ×0,9).
 * @returns {{factor:number, load:{over, weight, max}}}
 */
async function stepFactorOf(db, slimeId) {
  const { OVERLOAD } = require('../constants/recipes');
  const { moveSpeedMultiplier } = require('../sim/equipment');
  const load = await overloadOf(db, slimeId);
  const factor = (load.over ? OVERLOAD.stepMultiplier : 1) * moveSpeedMultiplier(await listEquipped(db, slimeId));
  return { factor, load };
}

async function inventoryLimits(db, slimeId) {
  const { INVENTORY, CARRY } = require('../constants/recipes');
  const { rows } = await db.query("SELECT practice FROM slime_skills WHERE slime_id = $1 AND skill = 'travel'", [slimeId]);
  const bonus = Math.min(CARRY.maxBonusKg, Math.floor(Number(rows[0]?.practice || 0) * CARRY.kgPerPractice));
  return { baseSlots: INVENTORY.baseSlots, baseWeightKg: INVENTORY.baseWeightKg + bonus };
}

/** Открыть следующую веху навыка (прочитана книга). */
async function addTheory(db, slimeId, skill) {
  await db.query(
    `INSERT INTO slime_skills (slime_id, skill, practice, theory) VALUES ($1, $2, 0, 1)
     ON CONFLICT (slime_id, skill) DO UPDATE SET theory = slime_skills.theory + 1`,
    [slimeId, skill]
  );
}

async function listSkills(db, slimeId) {
  const { rows } = await db.query('SELECT * FROM slime_skills WHERE slime_id = $1 ORDER BY skill', [slimeId]);
  return rows.map((r) => ({ ...r, practice: Number(r.practice) }));
}

module.exports = {
  spendable,
  listInventory, addToInventory, takeFromInventory, takeOneById, countByType,
  addGear, listEquipped, equip, unequip, wearItems, removeBroken, wearEquippedShare, loseResourcesShare,
  getSkill, saveSkill, listSkills, inventoryLimits, addTheory, giveBack, overloadOf, stepFactorOf
};
