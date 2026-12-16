'use strict';

// /admin_shift — для проверки на стенде: выбранный слайм встаёт на смену (GDD §3.14.2), чтобы
// увидеть отметку «💼» в ряду слаймов (GDD §8.6 п. 4). Уже нанят — идёт на клетку своей постройки;
// не нанят — усадьба рода (как /admin_manor_hut), должность смотрителя в ней (своих — сразу, без
// заявки) и наём. Нет активного вдохновения — пробное на сутки. Саму смену начинает activityService.
// Повтор на смене — «уже». Только свой живой свободный слайм; других родов не трогает.

const jobs = require('../repositories/jobs');
const jobService = require('./jobService');
const inspirationSim = require('../sim/inspiration');
const adminManorHut = require('./adminManorHutService');
const { JOB_POSTS, JOBS } = require('../constants/jobs');

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Подготовить смену: слайм нанят, стоит на клетке постройки, вдохновлён.
 * @returns {{ ok: true, already?: boolean, buildingId: number, kind: string, q: number, r: number, inspired: boolean }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit'|'taken' }}
 */
async function prepareShift(db, slimeId, now = new Date()) {
  const { rows: [s] } = await db.query('SELECT * FROM slimes WHERE id = $1 FOR UPDATE', [slimeId]);
  if (!s) return { ok: false, reason: 'no_slime' };
  if (s.state === 'dead') return { ok: false, reason: 'dead' };
  let job = await jobService.jobOf(db, s.id, now);
  if (s.activity?.type === 'shift' && job) {
    return { ok: true, already: true, buildingId: Number(job.building_id), kind: job.kind, q: Number(job.q), r: Number(job.r), inspired: false };
  }
  if (s.activity) return { ok: false, reason: 'busy' };

  const inspired = !inspirationSim.isActive(s, now);
  if (inspired) {
    await db.query("UPDATE slimes SET inspired_until = $2, inspiration_source = 'trial' WHERE id = $1",
      [s.id, new Date(new Date(now).getTime() + DAY_MS)]);
  }

  if (!job) {
    const r = await adminManorHut.placeManorHut(db, s.id, now);
    if (!r.ok) return r;
    let manorJob = await jobService.liveJob(db, await jobs.jobOfBuilding(db, r.manorId), now);
    if (!manorJob) {
      const def = JOB_POSTS.manor;
      manorJob = await jobs.createJob(db, {
        buildingId: r.manorId, houseId: s.house_id, post: def.post, minPractice: def.minPractice,
        salaryCoin: JOBS.salaryCoins[0], salaryAmount: JOBS.salaryAmounts[0]
      });
    }
    if (manorJob.slime_id) return { ok: false, reason: 'taken' };
    await jobService.hireOwn(db, { house_id: s.house_id }, manorJob.id, s.id, now);
    job = await jobs.jobOfSlime(db, s.id);
  }
  await db.query('UPDATE slimes SET q = $2, r = $3 WHERE id = $1', [s.id, job.q, job.r]);
  return { ok: true, buildingId: Number(job.building_id), kind: job.kind, q: Number(job.q), r: Number(job.r), inspired };
}

module.exports = { prepareShift };
