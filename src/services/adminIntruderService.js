'use strict';

// /admin_intruder [go|raid] — для проверки «Чужих у твоих построек» на стенде (GDD §6.3.3).
// Чужой слайм «Мишень» служебного рода «🎯 Мишень» админа (тот же, что у /admin_pvp_target):
// go — встаёт на соседнюю проходимую клетку и идёт к клетке выбранного слайма админа, где
// стоит своя усадьба, склад рода или шалаш (прежнее «раз в час» для мишени сбрасывается);
// raid — встаёт на клетку и грабит эту постройку (обычный разбой: 30 минут, 10 % склада).
// Других родов не трогает; повтор — то же самое заново.

const players = require('../repositories/players');
const events = require('../repositories/events');
const land = require('../repositories/land');
const world = require('../repositories/world');
const hex = require('../sim/hex');
const intruders = require('../sim/intruders');
const { TERRAINS } = require('../constants/terrain');
const { ensureTargetHouse } = require('./adminBanditService');
const { TARGET_NAME } = require('./adminPvpService');

const MODES = ['go', 'raid'];
const FULL_HP = 1000; // заведомо больше максимума: здоровье обрезается по максимуму при чтении

/** Аргумент: пусто — go, иначе go | raid; прочее — null (подсказка синтаксиса). */
function parseIntruderArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'go';
  return MODES.includes(a) ? a : null;
}

/** Первая проходимая соседняя клетка (для go). */
async function startCell(db, at) {
  for (const n of hex.neighbors(Number(at.q), Number(at.r))) {
    const c = await world.getCellInfo(db, n.q, n.r);
    if (c && TERRAINS[c.terrain]?.passable) return { q: n.q, r: n.r };
  }
  return null;
}

/**
 * Поставить мишень (в транзакции). Движение и разбой запускает вызывающий — обычными сервисами.
 * @param {{ id, house_id, q, r }} slime выбранный слайм админа
 * @returns {{ ok: true, target, building, from } | { ok: false, reason: 'starter'|'no_building'|'busy'|'no_path' }}
 */
async function placeIntruder(db, adminUserId, slime, mode, now) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  if (cell?.is_starter_zone) return { ok: false, reason: 'starter' };
  const houseId = await ensureTargetHouse(db, adminUserId);
  const mine = (await land.buildingsAt(db, slime.q, slime.r)).filter((b) => Number(b.house_id) === Number(slime.house_id));
  const [building] = intruders.alertTargets(mine, houseId);
  if (!building) return { ok: false, reason: 'no_building' };
  const from = mode === 'go' ? await startCell(db, slime) : { q: Number(slime.q), r: Number(slime.r) };
  if (!from) return { ok: false, reason: 'no_path' };
  const { rows: [old] } = await db.query('SELECT * FROM slimes WHERE house_id = $1 ORDER BY id LIMIT 1 FOR UPDATE', [houseId]);
  if (old?.activity?.type === 'pvp') return { ok: false, reason: 'busy' };
  const target = old || await players.createSlime(db, { houseId, name: TARGET_NAME, q: from.q, r: from.r });
  if (old) await events.cancelEvent(db, old.activity_event_id);
  await db.query(
    `UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL, state = 'alive', revive_at = NULL,
            hp = $4, hp_at = $5, afk = false, fatigue = 0, fled_until = NULL WHERE id = $1`,
    [target.id, from.q, from.r, FULL_HP, now]
  );
  await db.query('DELETE FROM intruder_alerts WHERE slime_id = $1', [target.id]); // «раз в час» — заново
  return { ok: true, target: await players.getSlime(db, target.id), building, from };
}

module.exports = { parseIntruderArgs, placeIntruder, MODES };
