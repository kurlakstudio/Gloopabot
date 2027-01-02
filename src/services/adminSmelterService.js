'use strict';

// /admin_smelter — для проверки на стенде (пожелание игрока 2026-12-31: плавильщик сторожил, когда сырья
// не было на складе плавильни): у рода выбранного слайма — усадьба (как /admin_manor_hut) и готовая
// плавильня на той же территории; склад плавильни пуст, на складе усадьбы ровно ADMIN_RAW сырья;
// выбранный слайм нанят плавильщиком (прежняя должность своего рода снята) и стоит у плавильни.
// Дальше /admin_shift и /admin_finish — круги смены: работник берёт сырьё со склада усадьбы (GDD §3.9.9).
// Плавильня ставится без уничтожения ресурса клетки (служебная). Повтор — та же плавильня и те же
// числа. Только свой живой свободный слайм; других родов не трогает.

const land = require('../repositories/land');
const jobs = require('../repositories/jobs');
const jobService = require('./jobService');
const houseService = require('./houseService');
const adminManorHut = require('./adminManorHutService');
const { BUILDINGS } = require('../constants/buildings');
const { JOB_POSTS, JOBS } = require('../constants/jobs');

const ADMIN_SMELTER_KIND = 'smelter';
const ADMIN_RAW = Object.freeze({ copper_ore: 4, wood: 2 });

/**
 * @returns {{ ok: true, smelterId: number, manorId: number, cell: {q, r}, created: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit'|'taken' }}
 */
function placeSmelter(db, slimeId, now = new Date()) {
  return placeProcessor(db, slimeId, now, { kind: ADMIN_SMELTER_KIND, raw: ADMIN_RAW, quality: 3, rawAt: 'manor' });
}

/**
 * Готовая перерабатывающая постройка kind рода выбранного слайма, слайм — её работник.
 * raw качества quality кладётся на склад усадьбы (rawAt 'manor') или самой постройки ('self'),
 * склад постройки перед этим очищается. Используют /admin_smelter и /admin_mint.
 */
async function placeProcessor(db, slimeId, now, { kind, raw, quality, rawAt }) {
  const { rows: [s] } = await db.query('SELECT * FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  const r = await adminManorHut.placeManorHut(db, s.id, now); // жив, свободен, усадьба рода
  if (!r.ok) return r;
  const houseId = Number(s.house_id);
  const manor = await land.getBuilding(db, r.manorId);

  const { rows: [existing] } = await db.query(
    `SELECT * FROM buildings WHERE house_id = $1 AND territory_id = $2 AND kind = $3 AND status = 'active' AND upgrade_of IS NULL ORDER BY id LIMIT 1`,
    [houseId, manor.territory_id, kind]
  );
  let smelter = existing || null;
  if (!smelter) {
    const cell = await adminManorHut.freeCell(db, manor.territory_id);
    if (!cell) return { ok: false, reason: 'no_land' };
    const b = await land.createBuilding(db, { territoryId: manor.territory_id, q: cell.q, r: cell.r, kind, houseId });
    await land.setStatus(db, b.id, 'active', { completedAt: now, durability: BUILDINGS[kind].durability });
    smelter = await land.getBuilding(db, b.id);
  }

  // Склад постройки пуст; на складе усадьбы (или самой постройки) — ровно raw.
  await db.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1", [smelter.id]);
  const rawId = rawAt === 'self' ? smelter.id : manor.id;
  if (rawAt !== 'self') await db.query("DELETE FROM items WHERE container_type = 'storage' AND container_id = $1 AND type_key = ANY($2::text[])", [manor.id, Object.keys(raw)]);
  for (const [type, n] of Object.entries(raw)) await houseService.addToContainer(db, 'storage', rawId, type, n, quality);

  // Должность плавильщика — у выбранного слайма.
  let job = await jobService.liveJob(db, await jobs.jobOfBuilding(db, smelter.id), now);
  if (!job) {
    const def = JOB_POSTS[kind];
    job = await jobs.createJob(db, {
      buildingId: smelter.id, houseId, post: def.post, minPractice: def.minPractice,
      salaryCoin: JOBS.salaryCoins[0], salaryAmount: JOBS.salaryAmounts[0]
    });
  }
  if (Number(job.slime_id) !== Number(s.id)) {
    if (job.slime_id) return { ok: false, reason: 'taken' };
    const prev = await jobs.jobOfSlime(db, s.id);
    if (prev && Number(prev.house_id) === houseId) await jobs.setWorker(db, prev.id, null, now);
    else if (prev) return { ok: false, reason: 'busy' };
    await jobs.setWorker(db, job.id, s.id, now);
    await jobs.withdrawOfSlime(db, s.id);
  }
  const cell = { q: Number(smelter.q), r: Number(smelter.r) };
  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [s.id, cell.q, cell.r]);
  return { ok: true, smelterId: Number(smelter.id), manorId: Number(manor.id), cell, created: !existing };
}

module.exports = { placeSmelter, placeProcessor, ADMIN_RAW, ADMIN_SMELTER_KIND };
