'use strict';

// /admin_raid_boss [здоровье] [veteran] | off — для проверки указа «🐉 Боссы» на стенде (GDD §3.15.3):
// на территории клетки выбранного слайма живой рейд-босс («Вожак стаи», в стартовой зоне — молодой);
// уже есть живой — он и остаётся. Здоровье — задать числом (по умолчанию как у настоящего), чтобы бой
// кончался быстро. veteran — выбранный слайм записан бившимся с этим боссом (урон 0): освоенный рейд
// (GDD §3.6.1) без ручного боя. off — живые боссы этой территории сняты (без награды). Запас дичи не
// трогает; другие территории и слаймы — тоже. Повтор — то же состояние.

const reserves = require('../repositories/reserves');
const worldSim = require('../sim/world');
const { GAME } = require('../constants/world');

const ADMIN_BOSS_HP_MAX = 5000;

/**
 * Аргументы: «off» | [n] [veteran] в любом порядке. @returns {{ off: true }|{ hp: number|null, veteran: boolean }|null}
 */
function parseRaidBossArgs(arg) {
  const parts = String(arg || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 1 && parts[0] === 'off') return { off: true };
  let hp = null;
  let veteran = false;
  for (const p of parts) {
    if (p === 'veteran' && !veteran) veteran = true;
    else if (/^\d+$/.test(p) && hp === null && Number(p) >= 1 && Number(p) <= ADMIN_BOSS_HP_MAX) hp = Number(p);
    else return null;
  }
  return { hp, veteran };
}

/**
 * @returns {{ ok: true, off: true, removed: number }
 *   | { ok: true, created: boolean, bossKey: string, hp: number, maxHp: number, veteran: boolean }
 *   | { ok: false, reason: 'no_slime'|'no_territory' }}
 */
async function setRaidBoss(db, slimeId, args, now) {
  const { rows: [s] } = await db.query(
    `SELECT s.id, c.territory_id, t.is_starter_zone FROM slimes s
       JOIN cells c ON c.q = s.q AND c.r = s.r LEFT JOIN territories t ON t.id = c.territory_id
      WHERE s.id = $1`, [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (!s.territory_id) return { ok: false, reason: 'no_territory' };
  const alive = await reserves.listAliveBosses(db, s.territory_id);
  if (args.off) {
    for (const b of alive) await reserves.markDefeated(db, b.id, now);
    return { ok: true, off: true, removed: alive.length };
  }
  let boss = alive[0] || null;
  const created = !boss;
  if (!boss) {
    const def = worldSim.raidBossFor(GAME.resource, s.is_starter_zone);
    const bossKey = s.is_starter_zone ? `${def.key}_young` : def.key;
    boss = await reserves.spawnBoss(db, { territoryId: s.territory_id, resource: GAME.resource, bossKey, hp: args.hp || def.hp, at: now });
  } else if (args.hp) {
    const { rows: [b] } = await db.query(
      'UPDATE raid_bosses SET hp = $2, max_hp = GREATEST(max_hp, $2) WHERE id = $1 RETURNING *', [boss.id, args.hp]);
    boss = b;
  }
  if (args.veteran) {
    await db.query(
      'INSERT INTO raid_damage (boss_id, slime_id, damage) VALUES ($1, $2, 0) ON CONFLICT (boss_id, slime_id) DO NOTHING', [boss.id, slimeId]);
  }
  return { ok: true, created, bossKey: boss.boss_key, hp: Number(boss.hp), maxHp: Number(boss.max_hp), veteran: args.veteran };
}

module.exports = { parseRaidBossArgs, setRaidBoss, ADMIN_BOSS_HP_MAX };
