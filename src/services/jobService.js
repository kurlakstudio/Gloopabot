'use strict';

// Работа и наём (GDD §3.14.1): должность в постройке, заявки, наём и увольнение. Смены, норма
// и оклад — слой 2. Функции работают внутри транзакции вызывающего.

const jobs = require('../repositories/jobs');
const land = require('../repositories/land');
const items = require('../repositories/items');
const players = require('../repositories/players');
const events = require('../repositories/events');
const inspirationSim = require('../sim/inspiration');
const { JOB_POSTS, JOBS } = require('../constants/jobs');

const HOUR = 60 * 60 * 1000;

class JobError extends Error {
  constructor(code, details = {}) {
    super(code);
    // not_owner | no_post | inactive | exists | no_job | taken | not_vacant | not_here | own_house | employed
    // | applied | no_inspiration | skill | perk | dead | no_application | other_house
    this.code = code;
    this.details = details;
  }
}

/** Должность постройки (вид, навык, порог) или null: шалаш, улучшения и выключенные — без работы. */
function postOf(building) {
  if (!building || building.upgrade_of) return null;
  return JOB_POSTS[building.kind] || null;
}

/** Работает ли постройка как место работы: цела и у того же рода, что открыл должность. */
function usable(job, building) {
  return Boolean(building) && building.status === 'active' && Number(building.house_id) === Number(job.house_id);
}

const since = (now) => new Date(new Date(now).getTime() - JOBS.applicationHours * HOUR);

async function userOfHouse(db, houseId) {
  const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [houseId]);
  return h?.user_id;
}

async function tell(db, chatId, payload) {
  if (chatId) await events.enqueueMessage(db, { chatId, payload });
}

/** Ключи для текста сообщения: должность и постройка. */
const jobKeys = (job, kind) => ({ post: `job.post_${job.post}`, building: `building.${kind}` });

/**
 * Должность постройки, если она ещё действительна. Постройка в запустении, разрушена или
 * сменила род — должность закрыта: заявки отклонены, работнику — сообщение (GDD §3.14.1).
 */
async function liveJob(db, job, now = new Date()) {
  if (!job) return null;
  const b = await land.getBuilding(db, job.building_id);
  if (usable(job, b)) return job;
  await jobs.closeApplications(db, job.id, 'rejected');
  if (job.slime_id) {
    const owner = await players.getSlimeOwner(db, job.slime_id);
    const s = await players.getSlime(db, job.slime_id);
    await tell(db, owner?.user_id, { key: 'job.closed', slimeId: Number(job.slime_id), params: { name: s.name }, keys: jobKeys(job, b?.kind || 'manor') });
  }
  await jobs.deleteJob(db, job.id);
  return null;
}

/** Должность слайма (живая) с постройкой — или null. */
async function jobOf(db, slimeId, now = new Date()) {
  const job = await jobs.jobOfSlime(db, slimeId);
  return (await liveJob(db, job, now)) ? job : null;
}

/** Почему слайм не подходит на должность (код) — или null (GDD §3.14.1). */
async function unfitReason(db, slime, job, now = new Date()) {
  if (slime.state === 'dead') return 'dead';
  if (!inspirationSim.isActive(slime, now)) return 'no_inspiration';
  const def = JOB_POSTS[(await land.getBuilding(db, job.building_id))?.kind];
  if (def?.skill) {
    const skill = await items.getSkill(db, slime.id, def.skill);
    if (Number(skill.practice) < Number(job.min_practice)) return 'skill';
  }
  if (def?.perk) {
    const { rows } = await db.query('SELECT 1 FROM slime_perks WHERE slime_id = $1 AND perk = $2', [slime.id, def.perk]);
    if (!rows.length) return 'perk';
  }
  return null;
}

async function ownerBuilding(db, owner, buildingId) {
  const b = await land.getBuilding(db, buildingId);
  if (!b || Number(b.house_id) !== Number(owner.house_id)) throw new JobError('not_owner');
  if (!postOf(b)) throw new JobError('no_post');
  if (b.status !== 'active') throw new JobError('inactive');
  return b;
}

async function ownerJob(db, owner, jobId, now) {
  const job = await liveJob(db, await jobs.getJob(db, jobId, { forUpdate: true }), now);
  if (!job) throw new JobError('no_job');
  if (Number(job.house_id) !== Number(owner.house_id)) throw new JobError('not_owner');
  return job;
}

/** Открыть вакансию в своей постройке: требования и оклад — по умолчанию (§3.14.3). */
async function openVacancy(db, owner, buildingId) {
  const b = await ownerBuilding(db, owner, buildingId);
  if (await jobs.jobOfBuilding(db, b.id)) throw new JobError('exists');
  const def = postOf(b);
  return jobs.createJob(db, {
    buildingId: b.id, houseId: b.house_id, post: def.post, minPractice: def.minPractice,
    salaryCoin: JOBS.salaryCoins[0], salaryAmount: JOBS.salaryAmounts[0]
  });
}

/** Следующее значение по кругу: порог практики (не ниже порога должности) или оклад. */
async function cycleTerm(db, owner, jobId, field, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  const b = await land.getBuilding(db, job.building_id);
  const terms = { minPractice: job.min_practice, salaryCoin: job.salary_coin, salaryAmount: job.salary_amount };
  const next = (list, cur) => list[(list.indexOf(Number(cur)) + 1) % list.length];
  if (field === 'practice') {
    const steps = JOBS.practiceSteps.filter((p) => p >= postOf(b).minPractice);
    terms.minPractice = next(steps, job.min_practice) ?? steps[0];
  } else if (field === 'salary') {
    terms.salaryAmount = next(JOBS.salaryAmounts, job.salary_amount) ?? JOBS.salaryAmounts[0];
  }
  await jobs.setTerms(db, job.id, terms);
  return { ...job, min_practice: terms.minPractice, salary_amount: terms.salaryAmount };
}

/** Закрыть вакансию (место свободно): живые заявки отклонены, заявителям — по сообщению. */
async function closeVacancy(db, owner, jobId, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  if (job.slime_id) throw new JobError('taken');
  await rejectAll(db, job);
  await jobs.deleteJob(db, job.id);
}

async function rejectAll(db, job) {
  const b = await land.getBuilding(db, job.building_id);
  for (const a of await jobs.closeApplications(db, job.id, 'rejected')) {
    const s = await players.getSlime(db, a.slime_id);
    const owner = await players.getSlimeOwner(db, a.slime_id);
    await tell(db, owner?.user_id, { key: 'job.rejected', slimeId: Number(a.slime_id), params: { name: s.name }, keys: jobKeys(job, b.kind) });
  }
}

/**
 * Подать заявку (GDD §3.14.1): слайм на клетке постройки, чужого рода, без должности и без
 * другой живой заявки, отвечает требованиям. Хозяину — сообщение с «Нанять» / «Отказать».
 */
async function apply(db, slime, jobId, now = new Date()) {
  const job = await liveJob(db, await jobs.getJob(db, jobId), now);
  if (!job) throw new JobError('no_job');
  const b = await land.getBuilding(db, job.building_id);
  if (Number(slime.q) !== Number(b.q) || Number(slime.r) !== Number(b.r)) throw new JobError('not_here');
  if (Number(job.house_id) === Number(slime.house_id)) throw new JobError('own_house');
  if (job.slime_id) throw new JobError('not_vacant');
  if (await jobs.jobOfSlime(db, slime.id)) throw new JobError('employed');
  await jobs.expireOfSlime(db, slime.id, since(now));
  if (await jobs.pendingOfSlime(db, slime.id, since(now))) throw new JobError('applied');
  const reason = await unfitReason(db, slime, job, now);
  if (reason) throw new JobError(reason, { min: job.min_practice });
  const app = await jobs.createApplication(db, { jobId: job.id, slimeId: slime.id, now });
  const def = postOf(b);
  const practice = def.skill ? Number((await items.getSkill(db, slime.id, def.skill)).practice) : 0;
  await tell(db, await userOfHouse(db, job.house_id), {
    key: def.skill ? 'job.application_new' : 'job.application_new_noskill',
    params: { name: slime.name, practice: Math.floor(practice), ...coordsOf(b) },
    keys: { ...jobKeys(job, b.kind), ...(def.skill ? { skill: `skill.${def.skill}` } : {}) },
    buttons: [{ key: 'job.btn_accept', data: `j:ok:${app.id}` }, { key: 'job.btn_reject', data: `j:no:${app.id}` }]
  });
  return app;
}

function coordsOf(b) {
  return require('../sim/coords').params(b);
}

/** Нанять слайма на должность: норма с нуля, его прочие заявки отозваны, остальные — отклонены. */
async function hire(db, job, slime, now) {
  await jobs.setWorker(db, job.id, slime.id, now);
  await jobs.withdrawOfSlime(db, slime.id);
  await rejectAll(db, job);
}

/** Ответ хозяина на заявку (GDD §3.14.1). */
async function decide(db, owner, applicationId, accept, now = new Date()) {
  const app = await jobs.getApplication(db, applicationId, { forUpdate: true });
  if (!app || app.status !== 'pending' || new Date(app.created_at) <= since(now)) throw new JobError('no_application');
  const job = await ownerJob(db, owner, app.job_id, now);
  const b = await land.getBuilding(db, job.building_id);
  const slime = await players.getSlime(db, app.slime_id);
  const worker = await players.getSlimeOwner(db, slime.id);
  if (!accept) {
    await jobs.setApplicationStatus(db, app.id, 'rejected');
    await tell(db, worker?.user_id, { key: 'job.rejected', slimeId: Number(slime.id), params: { name: slime.name }, keys: jobKeys(job, b.kind) });
    return { accepted: false, slime };
  }
  if (job.slime_id) throw new JobError('taken');
  if (await jobs.jobOfSlime(db, slime.id)) throw new JobError('employed');
  const reason = await unfitReason(db, slime, job, now);
  if (reason) throw new JobError(reason, { min: job.min_practice });
  await jobs.setApplicationStatus(db, app.id, 'accepted');
  await hire(db, job, slime, now);
  await tell(db, worker?.user_id, {
    key: 'job.hired', slimeId: Number(slime.id),
    params: { name: slime.name, quota: JOBS.quotaMinutes / 60, salary: job.salary_amount, ...coordsOf(b) },
    keys: { ...jobKeys(job, b.kind), coin: `item.${job.salary_coin}` }
  });
  return { accepted: true, slime };
}

/** Свой род нанимает своего слайма сразу, без заявки (GDD §3.14.1). */
async function hireOwn(db, owner, jobId, slimeId, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  if (job.slime_id) throw new JobError('taken');
  const slime = await players.getSlime(db, slimeId);
  if (!slime || Number(slime.house_id) !== Number(owner.house_id)) throw new JobError('other_house');
  if (await jobs.jobOfSlime(db, slime.id)) throw new JobError('employed');
  const reason = await unfitReason(db, slime, job, now);
  if (reason) throw new JobError(reason, { min: job.min_practice });
  await hire(db, job, slime, now);
  return slime;
}

/** Уволиться: место снова вакансия; хозяину чужого рода — сообщение. */
async function quit(db, slime, now = new Date()) {
  const job = await jobs.jobOfSlime(db, slime.id);
  if (!job) throw new JobError('no_job');
  await jobs.setWorker(db, job.id, null, now);
  if (Number(job.house_id) !== Number(slime.house_id)) {
    await tell(db, await userOfHouse(db, job.house_id), {
      key: 'job.quit', params: { name: slime.name, ...coordsOf(job) }, keys: jobKeys(job, job.kind)
    });
  }
  return job;
}

/** Уволить работника: место снова вакансия; работнику чужого рода — сообщение. */
async function fire(db, owner, jobId, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  if (!job.slime_id) throw new JobError('not_vacant');
  const b = await land.getBuilding(db, job.building_id);
  const slime = await players.getSlime(db, job.slime_id);
  await jobs.setWorker(db, job.id, null, now);
  if (Number(slime.house_id) !== Number(owner.house_id)) {
    const worker = await players.getSlimeOwner(db, slime.id);
    await tell(db, worker?.user_id, { key: 'job.fired', slimeId: Number(slime.id), params: { name: slime.name }, keys: jobKeys(job, b.kind) });
  }
  return slime;
}

module.exports = {
  JobError, postOf, usable, liveJob, jobOf, unfitReason, openVacancy, cycleTerm, closeVacancy,
  apply, decide, hireOwn, quit, fire, applicationsSince: since
};
