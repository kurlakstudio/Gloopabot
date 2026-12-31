'use strict';

// /admin_raid_boss [здоровье] [veteran] | off — для проверки указа «🐉 Боссы» на стенде (GDD §3.15.3):
// на территории клетки выбранного слайма живой рейд-босс (выбитой дичи — по тому, кого там били чаще; в стартовой зоне — молодой);
// уже есть живой — он и остаётся. Здоровье — задать числом (по умолчанию как у настоящего), чтобы бой
// кончался быстро. veteran — выбранный слайм записан бившимся с этим боссом (урон 0): освоенный рейд
// (GDD §3.6.1) без ручного боя. off — живые боссы этой территории сняты (без награды), а истощённые
// запасы, которые они сторожили, снова полные: без босса запас не восстановить ничем. Неистощённый запас,
// другие территории и слаймы не трогает. Повтор — то же состояние.
// near — то же, но на ближайшей территории вне страны слайма (не его территория, не земля его
// страны; постоянная клетка босса — не дальше радиуса карты района): проверить боссов «за страной»
// на карте района (GDD §15.5). «off near» — снять боссов той же ближайшей территории.

const reserves = require('../repositories/reserves');
const worldService = require('./worldService');
const world = require('../repositories/world');
const hex = require('../sim/hex');
const { GAME } = require('../constants/world');
const { bossCell } = require('./mapScene');
const { territoryRulers, AREA_MAP } = require('./biomeMap');

const ADMIN_BOSS_HP_MAX = 5000;

/**
 * Аргументы: «off» [near] | [n] [veteran] [near] в любом порядке.
 * @returns {{ off: true, near?: true }|{ hp: number|null, veteran: boolean, near: boolean }|null}
 */
function parseRaidBossArgs(arg) {
  const parts = String(arg || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 1 && parts[0] === 'off') return { off: true };
  if (parts.length === 2 && parts.includes('off') && parts.includes('near')) return { off: true, near: true };
  let hp = null;
  let veteran = false;
  let near = false;
  for (const p of parts) {
    if (p === 'veteran' && !veteran) veteran = true;
    else if (p === 'near' && !near) near = true;
    else if (/^\d+$/.test(p) && hp === null && Number(p) >= 1 && Number(p) <= ADMIN_BOSS_HP_MAX) hp = Number(p);
    else return null;
  }
  return { hp, veteran, near };
}

/**
 * Ближайшая к слайму территория вне его страны (GDD §15.5): не та, где он стоит, и не земля страны его
 * рода (правитель и вассалы); расстояние — до постоянной клетки босса дичи. null — такой нет в радиусе
 * карты района.
 * @returns {{ id: number, isStarterZone: boolean, name_ru, name_en, cell: {q,r}, steps: number }|null}
 */
async function nearTerritory(db, slime) {
  const { rows } = await db.query(
    `SELECT c.q, c.r, c.terrain, c.territory_id, t.is_starter_zone, t.name_ru, t.name_en
       FROM cells c JOIN territories t ON t.id = c.territory_id ORDER BY c.territory_id, c.q, c.r`);
  const { owner, selfRuler } = territoryRulers(await world.listRealmOwnership(db), slime.house_id ?? null);
  const byTerritory = new Map();
  for (const c of rows) {
    const tid = Number(c.territory_id);
    if (!byTerritory.has(tid)) byTerritory.set(tid, { id: tid, isStarterZone: Boolean(c.is_starter_zone), name_ru: c.name_ru, name_en: c.name_en, cells: [] });
    byTerritory.get(tid).cells.push({ q: c.q, r: c.r, terrain: c.terrain });
  }
  let best = null;
  for (const t of byTerritory.values()) {
    if (t.id === Number(slime.territory_id)) continue;
    if (selfRuler != null && owner.get(t.id) === selfRuler) continue;
    if (!t.cells.some((c) => hex.distance(slime, c) <= AREA_MAP.radius)) continue;
    const cell = bossCell({ resource: GAME.resource }, t.cells);
    const steps = cell ? hex.distance(slime, cell) : Infinity;
    if (steps > AREA_MAP.radius) continue;
    if (!best || steps < best.steps) best = { id: t.id, isStarterZone: t.isStarterZone, name_ru: t.name_ru, name_en: t.name_en, cell: { q: cell.q, r: cell.r }, steps };
  }
  return best;
}

/**
 * @returns {{ ok: true, off: true, removed: number }
 *   | { ok: true, created: boolean, bossKey: string, hp: number, maxHp: number, veteran: boolean,
 *       near: null|{ id, name_ru, name_en, cell: {q,r}, steps } }
 *   | { ok: false, reason: 'no_slime'|'no_territory'|'no_near' }}
 */
async function setRaidBoss(db, slimeId, args, now) {
  const { rows: [s] } = await db.query(
    `SELECT s.id, s.q, s.r, s.house_id, c.territory_id, t.is_starter_zone FROM slimes s
       JOIN cells c ON c.q = s.q AND c.r = s.r LEFT JOIN territories t ON t.id = c.territory_id
      WHERE s.id = $1`, [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  let near = null;
  if (args.near) {
    near = await nearTerritory(db, s);
    if (!near) return { ok: false, reason: 'no_near' };
    s.territory_id = near.id;
    s.is_starter_zone = near.isStarterZone;
  }
  if (!s.territory_id) return { ok: false, reason: 'no_territory' };
  const alive = await reserves.listAliveBosses(db, s.territory_id);
  if (args.off) {
    for (const b of alive) {
      await reserves.markDefeated(db, b.id, now);
      // Истощение без босса — тупик (GDD §3.6.1): новый босс просыпается только в миг истощения.
      const r = await reserves.lockReserve(db, s.territory_id, b.resource); // null — страж руин, запаса нет
      if (r && r.amount <= 0) await reserves.setReserve(db, s.territory_id, b.resource, r.max);
    }
    return { ok: true, off: true, removed: alive.length };
  }
  let boss = alive[0] || null;
  const created = !boss;
  if (!boss) {
    ({ boss } = await worldService.wakeBoss(db, s.territory_id, GAME.resource, s.is_starter_zone, now, { hp: args.hp }));
  } else if (args.hp) {
    const { rows: [b] } = await db.query(
      'UPDATE raid_bosses SET hp = $2, max_hp = GREATEST(max_hp, $2) WHERE id = $1 RETURNING *', [boss.id, args.hp]);
    boss = b;
  }
  if (args.veteran) {
    await db.query(
      'INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, 0) ON CONFLICT (boss_id, slime_id) DO NOTHING', [boss.id, slimeId]);
  }
  return {
    ok: true, created, bossKey: boss.boss_key, hp: Number(boss.hp), maxHp: Number(boss.max_hp), veteran: args.veteran,
    near: near && { id: near.id, name_ru: near.name_ru, name_en: near.name_en, cell: near.cell, steps: near.steps }
  };
}

module.exports = { parseRaidBossArgs, setRaidBoss, nearTerritory, ADMIN_BOSS_HP_MAX };
