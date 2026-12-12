'use strict';

// Мишень для проверки разбоя на стенде (/admin_bandit_target): чужой шалаш на клетке выбранного
// слайма админа. Владелец — служебный род «🎯 Мишень» этого админа (user_id = −id админа: такого
// игрока в Telegram нет, слаймов у рода нет). Мишень у админа одна: прежняя сносится вместе с
// содержимым. В шалаше (или на его стройке) — трава ×10.

const land = require('../repositories/land');
const world = require('../repositories/world');
const { BUILDINGS } = require('../constants/buildings');

const TARGET_ITEM = 'herbs';
const TARGET_QUANTITY = 10;

/** Служебный род-мишень админа: создаёт при первом вызове. */
async function ensureTargetHouse(db, adminUserId) {
  const userId = -Math.abs(Number(adminUserId));
  await db.query(
    "INSERT INTO users (user_id, first_name, language) VALUES ($1, 'Мишень', 'ru') ON CONFLICT (user_id) DO NOTHING",
    [userId]
  );
  // Имя рода уникально: у второго админа мишень — «🎯 Мишень <id>».
  await db.query("INSERT INTO houses (user_id, name) VALUES ($1, '🎯 Мишень') ON CONFLICT DO NOTHING", [userId]);
  await db.query('INSERT INTO houses (user_id, name) VALUES ($1, $2) ON CONFLICT DO NOTHING', [userId, `🎯 Мишень ${Math.abs(userId)}`]);
  const { rows: [house] } = await db.query('SELECT id FROM houses WHERE user_id = $1', [userId]);
  return Number(house.id);
}

/**
 * @param {{ q: number, r: number }} at — клетка слайма админа
 * @param {{ site?: boolean }} opts — site: стройка шалаша вместо готового
 * @returns {{ building: object, starter: boolean }}
 */
async function placeTarget(db, adminUserId, at, { site = false } = {}) {
  const houseId = await ensureTargetHouse(db, adminUserId);
  const { rows: old } = await db.query(
    "SELECT id, status FROM buildings WHERE house_id = $1 AND status NOT IN ('ruined', 'cancelled') FOR UPDATE", [houseId]
  );
  for (const b of old) {
    await db.query("DELETE FROM items WHERE container_type IN ('storage', 'site') AND container_id = $1", [b.id]);
    await land.setStatus(db, b.id, b.status === 'site' ? 'cancelled' : 'ruined');
  }
  const cell = await world.getCellInfo(db, at.q, at.r);
  const building = await land.createBuilding(db, { territoryId: cell.territory_id, q: at.q, r: at.r, kind: 'hut', houseId });
  if (!site) await land.setStatus(db, building.id, 'active', { durability: BUILDINGS.hut.durability, completedAt: new Date() });
  await db.query(
    'INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)',
    [TARGET_ITEM, TARGET_QUANTITY, site ? 'site' : 'storage', building.id]
  );
  return { building: await land.getBuilding(db, building.id), starter: Boolean(cell.is_starter_zone) };
}

module.exports = { placeTarget, ensureTargetHouse, TARGET_ITEM, TARGET_QUANTITY };
