'use strict';

// Мишень для проверки ПК на стенде (/admin_pvp_target): слайм «Мишень» служебного рода
// «🎯 Мишень» админа (тот же род, что у /admin_bandit_target) на клетке выбранного слайма админа.
// Мишень у админа одна: повтор переносит её к слайму, воскрешает и лечит. Мишень не в АФК —
// сама ничего не делает; в бою не отвечает ходом (за 30 секунд — блок).
// Режимы: plain — без защиты; fled — мишень «только что сбежала из боя»; me — «только что сбежал»
// выбранный слайм админа (защита после бегства, GDD §6.3.1); nameless — род мишени без имени
// («безфамильный», GDD §3.7), остальные режимы возвращают ему имя.

const players = require('../repositories/players');
const events = require('../repositories/events');
const world = require('../repositories/world');
const { ensureTargetHouse } = require('./adminBanditService');
const { FLEE_PROTECTION_SECONDS } = require('../sim/pvp');

const TARGET_NAME = 'Мишень';
const MODES = ['plain', 'fled', 'me', 'nameless'];
const FULL_HP = 1000; // заведомо больше максимума: здоровье обрезается по максимуму при чтении

/** Род мишени без имени (nameless) или снова с именем «🎯 Мишень» (занято — «🎯 Мишень <id>»). */
async function setTargetHouseName(db, houseId, adminUserId, named) {
  if (!named) {
    await db.query('UPDATE houses SET name = NULL WHERE id = $1', [houseId]);
    return;
  }
  await db.query(
    `UPDATE houses SET name = CASE WHEN EXISTS (SELECT 1 FROM houses WHERE name = '🎯 Мишень' AND id <> $1)
       THEN $2 ELSE '🎯 Мишень' END
      WHERE id = $1 AND name IS NULL`,
    [houseId, `🎯 Мишень ${Math.abs(Number(adminUserId))}`]
  );
}

/**
 * @param {{ id: number, q: number, r: number }} slime — выбранный слайм админа
 * @param {'plain'|'fled'|'me'|'nameless'} mode
 * @returns {{ status: 'ok'|'busy', target?: object, starter?: boolean }}
 */
async function placePvpTarget(db, adminUserId, slime, mode, now) {
  const houseId = await ensureTargetHouse(db, adminUserId);
  await setTargetHouseName(db, houseId, adminUserId, mode !== 'nameless');
  const { rows: [old] } = await db.query('SELECT * FROM slimes WHERE house_id = $1 ORDER BY id LIMIT 1 FOR UPDATE', [houseId]);
  if (old?.activity?.type === 'pvp') return { status: 'busy' };
  const target = old || await players.createSlime(db, { houseId, name: TARGET_NAME, q: slime.q, r: slime.r });
  if (old) await events.cancelEvent(db, old.activity_event_id); // воскрешение или занятие — не нужно
  const until = new Date(now.getTime() + FLEE_PROTECTION_SECONDS * 1000);
  await db.query(
    `UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL, state = 'alive', revive_at = NULL,
            hp = $4, hp_at = $5, afk = false, fled_until = $6 WHERE id = $1`,
    [target.id, slime.q, slime.r, FULL_HP, now, mode === 'fled' ? until : null]
  );
  await db.query('UPDATE slimes SET fled_until = $2 WHERE id = $1', [slime.id, mode === 'me' ? until : null]);
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  return { status: 'ok', target: await players.getSlime(db, target.id), starter: Boolean(cell.is_starter_zone) };
}

/**
 * Аргумент /admin_pvp_target: пусто — plain, иначе fled | me | nameless.
 * @returns {'plain'|'fled'|'me'|'nameless'|null}
 */
function parsePvpTargetArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'plain';
  return MODES.includes(a) && a !== 'plain' ? a : null;
}

module.exports = { placePvpTarget, parsePvpTargetArgs, TARGET_NAME };
