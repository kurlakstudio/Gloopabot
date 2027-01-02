'use strict';

// Работа и наём (GDD §3.14): должность в постройке, заявки, наём и увольнение (§3.14.1); сутки,
// норма, прогулы, оклад и долг (§3.14.2, §3.14.4). Смену как занятие ведёт activityService.
// Функции работают внутри транзакции вызывающего.

const jobs = require('../repositories/jobs');
const land = require('../repositories/land');
const items = require('../repositories/items');
const players = require('../repositories/players');
const events = require('../repositories/events');
const realm = require('../repositories/realm');
const { escapeHtml } = require('../utils/html');
const inspirationSim = require('../sim/inspiration');
const { shiftMinutesBefore } = require('../sim/holdings');
const { JOB_POSTS, JOBS } = require('../constants/jobs');
const treasury = require('../repositories/treasury');

const HOUR = 60 * 60 * 1000;
const CHECK_EVENT = 'world.jobs_check';

class JobError extends Error {
  constructor(code, details = {}) {
    super(code);
    // not_owner | no_post | inactive | exists | no_job | taken | not_vacant | not_here | own_house | employed
    // | applied | no_inspiration | skill | perk | dead | no_application | other_house | debt | bad_term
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

/**
 * Чей слайм (GDD §3.14.1): имя рода и название его страны (у правителя; страна без названия —
 * null). Для экранов вакансии.
 */
async function signOf(db, houseId) {
  const name = await realm.realmName(db, houseId);
  const h = await realm.getHouse(db, houseId);
  return { house: h?.name || null, realm: name || null };
}

/** Параметры house / realm для отложенного сообщения: перевод — на языке получателя (sender). */
async function signParams(db, houseId) {
  const s = await signOf(db, houseId);
  return {
    house: s.house ? escapeHtml(s.house) : { key: realm.NAMELESS_KEY },
    realm: s.realm ? { key: 'job.realm_part', params: { realm: escapeHtml(s.realm) } } : ''
  };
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

/**
 * Что АФК и самоиграйке нужно знать о работе (GDD §3.14.6): клетка постройки и сколько минут
 * нормы суток осталось. Сутки прошли — новые, норма целиком. Не нанят — null.
 */
async function workPlan(db, slimeId, now = new Date()) {
  const job = await jobOf(db, slimeId, now);
  if (!job) return null;
  const start = job.day_started_at ? new Date(job.day_started_at).getTime() : null;
  const done = start != null && new Date(now).getTime() < start + DAY_MS ? Number(job.day_minutes) : 0;
  return { jobId: Number(job.id), q: Number(job.q), r: Number(job.r), kind: job.kind, left: Math.max(0, JOBS.quotaMinutes - done) };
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

/**
 * Задать условия явно (сайт, GDD §13.8): порог практики — из JOBS.practiceSteps не ниже порога
 * должности, оклад — из JOBS.salaryAmounts; чужое значение — bad_term. Бот листает по кругу (cycleTerm).
 */
async function setTerms(db, owner, jobId, { minPractice, salaryAmount }, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  const b = await land.getBuilding(db, job.building_id);
  const terms = { minPractice: Number(job.min_practice), salaryCoin: job.salary_coin, salaryAmount: Number(job.salary_amount) };
  if (minPractice != null) {
    if (!JOBS.practiceSteps.includes(Number(minPractice)) || Number(minPractice) < postOf(b).minPractice) throw new JobError('bad_term', { field: 'minPractice' });
    terms.minPractice = Number(minPractice);
  }
  if (salaryAmount != null) {
    if (!JOBS.salaryAmounts.includes(Number(salaryAmount))) throw new JobError('bad_term', { field: 'salaryAmount' });
    terms.salaryAmount = Number(salaryAmount);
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
    params: { name: escapeHtml(slime.name), practice: Math.floor(practice), ...coordsOf(b), ...(await signParams(db, slime.house_id)) },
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
  // Наём в чужой род — в летопись (GDD §8.2.3).
  await require('./worldFeedService').onHire(db, slime, await land.getBuilding(db, job.building_id), job.post);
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
  if (Number(job.debt) > 0) throw new JobError('debt'); // долг по окладу — новый наём закрыт (§3.14.4)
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
  if (Number(job.debt) > 0) throw new JobError('debt');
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
    await require('./worldFeedService').onQuit(db, slime, { house_id: job.house_id, kind: job.kind }, job.post); // летопись (GDD §8.2.3)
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
    await require('./worldFeedService').onFired(db, slime, b, job.post); // летопись (GDD §8.2.3)
  }
  return slime;
}

// ── Сутки, норма, прогулы (GDD §3.14.2) ───────────────────────────────────────

const DAY_MS = JOBS.dayHours * HOUR;

/**
 * Закрыть прошедшие рабочие сутки: норма не выполнена — прогул (работнику сообщение), выполнена —
 * счёт прогулов с нуля. Идущий круг смены засчитывается суткам своей частью (баг 2026-12-16: «не
 * засчитались текущие часы»). Прогулов подряд absenceLimit — увольнение, обоим по сообщению.
 * @returns {{ job: object|null, fired: boolean }} job — с новыми сутками (null — уволен)
 */
async function rollDay(db, job, now = new Date()) {
  if (!job?.slime_id || !job.day_started_at) return { job, fired: false };
  let start = new Date(job.day_started_at).getTime();
  let minutes = Number(job.day_minutes);
  let absences = Number(job.absences);
  let changed = false;
  const slime = await players.getSlime(db, job.slime_id);
  const worker = await players.getSlimeOwner(db, job.slime_id);
  const b = await land.getBuilding(db, job.building_id);
  while (new Date(now).getTime() >= start + DAY_MS) {
    changed = true;
    minutes += shiftMinutesBefore(slime.activity, job.id, start + DAY_MS) - shiftMinutesBefore(slime.activity, job.id, start);
    if (minutes < JOBS.quotaMinutes) {
      absences += 1;
      if (absences >= JOBS.absenceLimit) {
        await jobs.setWorker(db, job.id, null, now);
        await tell(db, worker?.user_id, { key: 'job.absent_fired', slimeId: Number(slime.id), params: { name: slime.name, n: absences }, keys: jobKeys(job, b.kind) });
        if (Number(slime.house_id) !== Number(job.house_id)) {
          await tell(db, await userOfHouse(db, job.house_id), { key: 'job.absent_fired_owner', params: { name: slime.name, n: absences }, keys: jobKeys(job, b.kind) });
          await require('./worldFeedService').onFired(db, slime, b, job.post, { absent: true });
        }
        return { job: null, fired: true };
      }
      await tell(db, worker?.user_id, {
        key: 'job.absence', slimeId: Number(slime.id),
        params: { name: slime.name, hours: Math.floor(minutes / 60), quota: JOBS.quotaMinutes / 60, left: JOBS.absenceLimit - absences },
        keys: jobKeys(job, b.kind)
      });
    } else {
      absences = 0;
    }
    start += DAY_MS;
    minutes = 0;
  }
  if (!changed) return { job, fired: false };
  await db.query('UPDATE jobs SET day_started_at = $2, day_minutes = $3, absences = $4 WHERE id = $1', [job.id, new Date(start), minutes, absences]);
  return { job: { ...job, day_started_at: new Date(start), day_minutes: minutes, absences }, fired: false };
}

/** Засчитать отработанные минуты круга: до конца прошлых суток — уже учёл rollDay, остальное — текущим. */
async function credit(db, job, minutes, now = new Date()) {
  const r = await rollDay(db, job, now);
  if (!r.job) return null;
  const slime = await players.getSlime(db, job.slime_id);
  const add = Math.max(0, Number(minutes) - shiftMinutesBefore(slime?.activity, job.id, r.job.day_started_at));
  await db.query('UPDATE jobs SET day_minutes = day_minutes + $2 WHERE id = $1', [job.id, add]);
  return { ...r.job, day_minutes: Number(r.job.day_minutes) + add };
}

// ── Оклад и долг (GDD §3.14.4) ─────────────────────────────────────────────────

/** Взять n монет у рода — из казны (GDD §4.4.1). Оклад работника идёт в казну его рода. */
async function takeCoins(db, houseId, _territoryId, coin, n) {
  if (n <= 0) return true;
  return treasury.take(db, houseId, coin, n);
}

/**
 * Погасить долг по окладу (GDD §3.14.4) — тому слайму, кому он причитается, из первых монет рода.
 * notify — сообщить ему (вне смены). @returns {number} сколько выплачено
 */
async function settleDebt(db, job, { notify = false } = {}) {
  const debt = Number(job.debt);
  if (debt <= 0 || !job.debt_slime_id) return 0;
  const b = await land.getBuilding(db, job.building_id);
  if (!(await takeCoins(db, job.house_id, b.territory_id, job.salary_coin, debt))) return 0;
  await items.addToInventory(db, job.debt_slime_id, { typeKey: job.salary_coin, quantity: debt });
  await db.query('UPDATE jobs SET debt = 0, debt_slime_id = NULL WHERE id = $1', [job.id]);
  if (notify) {
    const s = await players.getSlime(db, job.debt_slime_id);
    const owner = await players.getSlimeOwner(db, s.id);
    await tell(db, owner?.user_id, {
      key: 'job.debt_paid', slimeId: Number(s.id), params: { name: s.name, n: debt }, keys: { ...jobKeys(job, b.kind), coin: `item.${job.salary_coin}` }
    });
  }
  return debt;
}

/**
 * Доля оклада за minutes, отработанных после worked минут этой смены (GDD §3.14.4): оклад — за
 * смену, полная смена — ровно salary, часть — пропорционально, округление вниз по смене целиком
 * (копейки кругов не теряются). Чистая функция.
 */
function salaryDue(salary, worked, minutes) {
  const at = (m) => Math.floor(Number(salary) * Math.min(m, JOBS.shiftMinutes) / JOBS.shiftMinutes);
  return Math.max(0, at(worked + minutes) - at(worked));
}

/**
 * Оклад за отработанные минуты смены (worked — сколько уже было в этой смене); сначала — старый
 * долг. Нечем платить — в долг этому работнику; при появлении долга — сообщение хозяину.
 * @returns {{ paid, debt }}
 */
async function pay(db, job, slime, minutes, worked = 0) {
  const fresh = await jobs.getJob(db, job.id);
  const wasDebt = Number(fresh.debt);
  const paidDebt = await settleDebt(db, fresh);
  const due = salaryDue(fresh.salary_amount, worked, minutes);
  const debtLeft = paidDebt ? 0 : wasDebt;
  if (due <= 0) return { paid: paidDebt, debt: debtLeft };
  const b = await land.getBuilding(db, job.building_id);
  if (!debtLeft && await takeCoins(db, fresh.house_id, b.territory_id, fresh.salary_coin, due)) {
    await items.addToInventory(db, slime.id, { typeKey: fresh.salary_coin, quantity: due });
    return { paid: paidDebt + due, debt: 0 };
  }
  const debt = debtLeft + due;
  await db.query('UPDATE jobs SET debt = $2, debt_slime_id = $3 WHERE id = $1', [job.id, debt, slime.id]);
  if (!wasDebt) {
    await tell(db, await userOfHouse(db, fresh.house_id), {
      key: 'job.debt_owner', params: { name: slime.name, debt }, keys: { ...jobKeys(fresh, b.kind), coin: `item.${fresh.salary_coin}` }
    });
  }
  return { paid: paidDebt, debt };
}

// ── Заказ ремесленнику и склад хозяина (GDD §3.14.3) ──────────────────────────

/** Рецепты, которые может заказать хозяин: навык должности, без выключенных. */
function orderRecipes(post) {
  const def = Object.values(JOB_POSTS).find((p) => p.post === post);
  if (!def?.craft) return [];
  const { RECIPES } = require('../constants/recipes');
  return Object.entries(RECIPES).filter(([, r]) => r.skill === def.skill).map(([k]) => k);
}

/** Сменить заказ по кругу: field 'recipe' — следующий рецепт; 'count' — сколько (5…50, потом 0 — снять). */
async function cycleOrder(db, owner, jobId, field, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  const recipes = orderRecipes(job.post);
  if (!recipes.length) throw new JobError('no_post');
  let recipe = job.order_recipe && recipes.includes(job.order_recipe) ? job.order_recipe : null;
  let left = Number(job.order_left) || 0;
  if (field === 'recipe') {
    recipe = recipes[(recipes.indexOf(recipe) + 1) % recipes.length];
    if (!left) left = JOBS.orderCounts[0];
  } else {
    const steps = [...JOBS.orderCounts, 0];
    left = steps[(steps.indexOf(left) + 1) % steps.length] ?? JOBS.orderCounts[0];
    if (!recipe) recipe = recipes[0];
  }
  await db.query('UPDATE jobs SET order_recipe = $2, order_left = $3 WHERE id = $1', [job.id, recipe, left]);
  return { ...job, order_recipe: recipe, order_left: left };
}

/**
 * Задать заказ ремесленнику явно (сайт): рецепт — из рецептов должности, сколько — из
 * JOBS.orderCounts или 0 (снять). Бот листает по кругу (cycleOrder).
 */
async function setOrder(db, owner, jobId, { recipe, count }, now = new Date()) {
  const job = await ownerJob(db, owner, jobId, now);
  const recipes = orderRecipes(job.post);
  if (!recipes.length) throw new JobError('no_post');
  const left = count == null ? (Number(job.order_left) || JOBS.orderCounts[0]) : Number(count);
  if (left !== 0 && !JOBS.orderCounts.includes(left)) throw new JobError('bad_term', { field: 'count' });
  const key = recipe == null ? (recipes.includes(job.order_recipe) ? job.order_recipe : recipes[0]) : recipe;
  if (!recipes.includes(key)) throw new JobError('bad_term', { field: 'recipe' });
  await db.query('UPDATE jobs SET order_recipe = $2, order_left = $3 WHERE id = $1', [job.id, key, left]);
  return { ...job, order_recipe: key, order_left: left };
}

/**
 * Склады рода (GDD §4.4.2): любые свои склады, этой территории — первыми; «Склад» → усадьба →
 * шалаш → добывающие. typeKey — только те, что примут этот вид (добывающая — свой ресурс).
 */
async function houseStorages(db, houseId, territoryId, typeKey = null) {
  const { STORAGE_KINDS, storageFits } = require('./houseService');
  const { rows } = await db.query(
    `SELECT id, kind FROM buildings WHERE house_id = $1 AND kind = ANY($3::text[]) AND status IN ('active', 'neglected') AND upgrade_of IS NULL
      ORDER BY (territory_id = $2) DESC, kind = 'storage' DESC, kind = 'manor' DESC, kind = 'hut' DESC, id`,
    [houseId, territoryId, STORAGE_KINDS]
  );
  return rows.filter((b) => !typeKey || storageFits(b, typeKey)).map((r) => r.id);
}

/** Сколько предметов типа на складах рода. */
async function storagesCount(db, houseId, territoryId, typeKey) {
  const ids = await houseStorages(db, houseId, territoryId);
  if (!ids.length) return 0;
  const { rows: [r] } = await db.query(
    "SELECT COALESCE(sum(quantity), 0)::int AS n FROM items WHERE container_type = 'storage' AND container_id = ANY($1::bigint[]) AND type_key = $2",
    [ids, typeKey]
  );
  return r.n;
}

/**
 * Изделие работника — на свой склад рода (этой территории первым; GDD §4.4.2). Снаряжение — поштучно, с классом и
 * подписью мастера; еда и материалы — в стопку того же вида и качества (GDD §3.13.3).
 */
async function deposit(db, houseId, territoryId, product) {
  const [storageId] = await houseStorages(db, houseId, territoryId, product.typeKey);
  if (!storageId) {
    // Складов нет — выбранному слайму сверх сумки (GDD §4.4.2), а не пропадает.
    const houseService = require('./houseService');
    if (product.durability == null) return Boolean(await houseService.income(db, houseId, territoryId, product.typeKey, product.quantity || 1, product.quality ?? 3));
    const slimeId = await houseService.fallbackSlime(db, houseId);
    if (!slimeId) return false;
    await items.addGear(db, slimeId, { typeKey: product.typeKey, durability: product.durability, quality: product.quality ?? 3, rarity: product.rarity || 1, makerSlimeId: product.makerSlimeId || null, makerName: product.makerName || null });
    return true;
  }
  if (product.durability == null) {
    await require('./houseService').addToContainer(db, 'storage', storageId, product.typeKey, product.quantity || 1, product.quality ?? 3);
    return true;
  }
  await insertProduct(db, storageId, product);
  return true;
}

/** Изделие (со своим мастером, редкостью и прочностью) — отдельной строкой на склад storageId. */
async function insertProduct(db, storageId, product) {
  await db.query(
    `INSERT INTO items (type_key, quantity, quality, rarity, maker_slime_id, maker_name, durability, container_type, container_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'storage', $8)`,
    [product.typeKey, product.quantity || 1, product.quality ?? 3, product.rarity || 1, product.makerSlimeId || null, product.makerName || null, product.durability ?? null, storageId]
  );
}

// ── Проверка воркером: сутки и закрытые места ─────────────────────────────────

async function checkJobs(db, now = new Date()) {
  const { rows } = await db.query('SELECT * FROM jobs ORDER BY id');
  let n = 0;
  for (const job of rows) {
    const live = await liveJob(db, job, now);
    if (live && Number(live.debt) > 0) await settleDebt(db, live, { notify: true }); // монеты появились — долг гасится сам
    if (live?.slime_id && (await rollDay(db, live, now)).fired) n++;
  }
  return n;
}

async function scheduleCheck(db, now) {
  const { rows } = await db.query("SELECT 1 FROM scheduled_events WHERE type = $1 AND status = 'pending' LIMIT 1", [CHECK_EVENT]);
  if (rows.length) return false;
  await events.scheduleEvent(db, { type: CHECK_EVENT, dueAt: new Date(new Date(now).getTime() + JOBS.checkMinutes * 60000), payload: {} });
  return true;
}

async function handleCheckEvent(db, event, now) {
  await checkJobs(db, now);
  await events.scheduleEvent(db, { type: CHECK_EVENT, dueAt: new Date(new Date(now).getTime() + JOBS.checkMinutes * 60000), payload: {} });
  return 'done';
}

module.exports = {
  workPlan, signOf, signParams,
  JobError, postOf, usable, liveJob, jobOf, unfitReason, openVacancy, cycleTerm, closeVacancy,
  apply, decide, hireOwn, quit, fire, applicationsSince: since, setTerms, setOrder,
  rejectAll, rollDay, credit, pay, salaryDue, settleDebt, takeCoins, checkJobs, orderRecipes, cycleOrder, storagesCount, deposit, insertProduct, scheduleCheck, handleCheckEvent, CHECK_EVENT
};
