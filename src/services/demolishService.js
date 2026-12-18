'use strict';

// Снос постройки (GDD §3.9.7, утверждено владельцем 2026-12-14): род-владелец сносит свою постройку
// сразу и издалека, кроме усадьбы и ратуши. Роду — DEMOLISH.refundShare ресурсов стройки (вниз) и
// вещи склада постройки; жильцы теряют ночлег; работник увольняется с расчётом; заявки снимаются;
// дела слаймов в этой постройке прерываются. Рынок с лотами или выручкой и доска с живыми квестами
// или ящиком — сначала освободить (иначе пропали бы чужие вещи).

const land = require('../repositories/land');
const jobs = require('../repositories/jobs');
const events = require('../repositories/events');
const players = require('../repositories/players');
const houseService = require('./houseService');
const jobService = require('./jobService');
const { BUILDINGS, DEMOLISH } = require('../constants/buildings');

class DemolishError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // not_found | not_owner | protected | busy_market | busy_board | dead
    this.details = details;
  }
}

/** Можно ли сносить постройку этого вида и статуса (без проверки владельца). */
function demolishable(b) {
  if (!b || b.upgrade_of) return false;
  if (!['active', 'neglected', 'abandoned'].includes(b.status)) return false;
  return !DEMOLISH.protectedKinds.includes(b.kind);
}

/** Возврат ресурсов стройки: refundShare от цены, вниз; нули отбрасываются. */
function refundOf(kind) {
  const out = {};
  for (const [type, n] of Object.entries(BUILDINGS[kind]?.cost || {})) {
    const k = Math.floor(n * DEMOLISH.refundShare);
    if (k > 0) out[type] = k;
  }
  return out;
}

/**
 * Снести постройку buildingId рода слайма owner (слайм — от чьего имени, его род — владелец).
 * @returns {{ kind, refund: Object<string, number>, moved: {typeKey, quantity}[] }}
 */
async function demolish(db, owner, buildingId, now = new Date()) {
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || ['ruined', 'cancelled'].includes(b.status)) throw new DemolishError('not_found');
  if (Number(b.house_id) !== Number(owner.house_id)) throw new DemolishError('not_owner');
  if (b.status === 'site' || !demolishable(b)) throw new DemolishError('protected', { kind: b.kind });
  const def = BUILDINGS[b.kind] || {};
  if (def.market) {
    const { rows: [m] } = await db.query(
      `SELECT (SELECT count(*) FROM market_lots WHERE market_id = $1 AND closed_at IS NULL)::int AS lots,
              (SELECT COALESCE(sum(amount), 0) FROM market_accounts WHERE market_id = $1)::int AS revenue`, [b.id]
    );
    if (m.lots || m.revenue) throw new DemolishError('busy_market', { lots: m.lots, revenue: m.revenue });
  }
  if (def.board) {
    const { rows: [q] } = await db.query(
      `SELECT (SELECT count(*) FROM quests WHERE board_id = $1 AND status IN ('open', 'taken'))::int AS live,
              (SELECT count(*) FROM items i JOIN quests qq ON qq.id = i.container_id
                WHERE i.container_type = 'board_box' AND qq.board_id = $1)::int AS box`, [b.id]
    );
    if (q.live || q.box) throw new DemolishError('busy_board', { live: q.live, box: q.box });
  }

  // Сначала постройка исчезает — свой склад для вещей ищется уже без неё (GDD §4.4.2).
  await db.query("UPDATE buildings SET status = 'ruined', durability = 0 WHERE id = $1", [b.id]);
  // Дела слаймов в этой постройке (смена, ферма, разбой) прерываются.
  const { rows: busy } = await db.query("SELECT id, q, r, activity_event_id FROM slimes WHERE (activity->>'buildingId')::bigint = $1", [b.id]);
  for (const s of busy) {
    if (s.activity_event_id) await events.cancelEvent(db, s.activity_event_id);
    await players.updateSlimeState(db, s.id, { q: s.q, r: s.r, activity: null, activityEventId: null });
  }
  // Склад постройки — роду: монеты в казну, вещи на свой склад территории, нет — слайму сверх сумки (GDD §4.4).
  const content = await houseService.listStorage(db, b.id);
  for (const it of content) await houseService.income(db, b.house_id, b.territory_id, it.type_key, Number(it.quantity), it.quality);
  await db.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [b.id]);
  // Сданное на содержание и ремонт (GDD §3.9.5) — тоже роду.
  for (const [type, n] of Object.entries(await land.restoreStock(db, b.id))) await houseService.income(db, b.house_id, b.territory_id, type, n);
  await land.clearRestoreStock(db, b.id);
  // Возврат части ресурсов стройки.
  const refund = refundOf(b.kind);
  for (const [type, n] of Object.entries(refund)) await houseService.income(db, b.house_id, b.territory_id, type, n);
  // Жильцы теряют ночлег.
  await db.query('DELETE FROM shelters WHERE building_id = $1', [b.id]);
  // Должность: расчёт по долгу, работник уволен (чужому — сообщение), заявки отклонены, место закрыто.
  const job = await jobs.jobOfBuilding(db, b.id);
  if (job) {
    await jobService.settleDebt(db, job, { notify: true });
    if (job.slime_id) {
      const worker = await players.getSlime(db, job.slime_id);
      await jobs.setWorker(db, job.id, null, now);
      if (worker && Number(worker.house_id) !== Number(b.house_id)) {
        const u = await players.getSlimeOwner(db, worker.id);
        if (u) await events.enqueueMessage(db, { chatId: u.user_id, payload: { key: 'job.fired', slimeId: Number(worker.id), params: { name: worker.name }, keys: { post: `job.post_${job.post}`, building: `building.${b.kind}` } } });
      }
    }
    await jobService.rejectAll(db, job);
    await jobs.deleteJob(db, job.id);
  }
  if (b.kind === 'library') await require('./knowledgeService').libraryDestroyed(db, b);
  const moved = content.map((it) => ({ typeKey: it.type_key, quantity: Number(it.quantity) }));
  await events.addJournalEntry(db, { houseId: b.house_id, slimeId: owner.id ?? null, type: 'build.demolished', params: { kind: b.kind, territoryId: b.territory_id } });
  return { kind: b.kind, refund, moved };
}

module.exports = { demolish, demolishable, refundOf, DemolishError };
