'use strict';

// Союз на стенде (/admin_ally): служебный род админа «🎯 Мишень» (тот же, что у /admin_pvp_target)
// со страной — ему даётся одна ничья территория, если своей нет. Действует только на пару
// «род админа — род мишени», идемпотентно.
// offer — мишень предлагает союз роду админа (прежний союз и висящие предложения пары снимаются);
// off — снять союз и висящие предложения пары, чтобы админ сам предложил союз мишени.

const realm = require('../repositories/realm');
const { ensureTargetHouse } = require('./adminBanditService');
const { grantLand } = require('./adminLandService');
const realmService = require('./realmService');

const MODES = ['offer', 'off'];

/**
 * Аргумент /admin_ally: пусто — offer, иначе offer | off.
 * @returns {'offer'|'off'|null}
 */
function parseAllyArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'offer';
  return MODES.includes(a) ? a : null;
}

/**
 * @returns {{ status: 'no_realm'|'no_land'|'offered'|'cleared', targetHouseId?: number }}
 */
async function setupAlly(db, adminUserId, adminHouseId, mode, now) {
  if (!(await realm.hasRealm(db, adminHouseId))) return { status: 'no_realm' };
  const targetHouseId = await ensureTargetHouse(db, adminUserId);
  const land = await grantLand(db, targetHouseId, null, now);
  if (land.status === 'none') return { status: 'no_land' };
  const [a, b] = [adminHouseId, targetHouseId].sort((m, n) => m - n);
  await db.query('DELETE FROM alliances WHERE a_house_id = $1 AND b_house_id = $2', [a, b]);
  await db.query(
    `UPDATE realm_invites SET status = 'declined' WHERE kind = 'alliance' AND status = 'pending'
        AND ((vassal_house_id = $1 AND liege_house_id = $2) OR (vassal_house_id = $2 AND liege_house_id = $1))`,
    [adminHouseId, targetHouseId]
  );
  if (mode === 'off') return { status: 'cleared', targetHouseId };
  await realmService.propose(db, targetHouseId, adminHouseId, 'alliance');
  return { status: 'offered', targetHouseId };
}

module.exports = { parseAllyArgs, setupAlly };
