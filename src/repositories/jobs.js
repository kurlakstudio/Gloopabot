'use strict';

// Должности и заявки (GDD §3.14; миграция 0041). Только SQL — правила в jobService.

async function getJob(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM jobs WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

async function jobOfBuilding(db, buildingId) {
  const { rows } = await db.query('SELECT * FROM jobs WHERE building_id = $1', [buildingId]);
  return rows[0] || null;
}

/** Должность слайма вместе с постройкой (вид, клетка, статус, род-владелец). */
async function jobOfSlime(db, slimeId) {
  const { rows } = await db.query(
    `SELECT j.*, b.kind, b.q, b.r, b.status AS building_status, b.house_id AS building_house_id, b.territory_id
       FROM jobs j JOIN buildings b ON b.id = j.building_id WHERE j.slime_id = $1`, [slimeId]
  );
  return rows[0] || null;
}

async function createJob(db, { buildingId, houseId, post, minPractice, salaryCoin, salaryAmount }) {
  const { rows } = await db.query(
    `INSERT INTO jobs (building_id, house_id, post, min_practice, salary_coin, salary_amount)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [buildingId, houseId, post, minPractice, salaryCoin, salaryAmount]
  );
  return rows[0];
}

async function deleteJob(db, id) {
  await db.query('DELETE FROM jobs WHERE id = $1', [id]);
}

async function setTerms(db, id, { minPractice, salaryCoin, salaryAmount }) {
  await db.query('UPDATE jobs SET min_practice = $2, salary_coin = $3, salary_amount = $4 WHERE id = $1', [id, minPractice, salaryCoin, salaryAmount]);
}

/** Нанять (slimeId) или освободить место (null): норма и прогулы — с нуля. */
async function setWorker(db, id, slimeId, now) {
  await db.query(
    `UPDATE jobs SET slime_id = $2, hired_at = $3, day_started_at = $3, day_minutes = 0, absences = 0 WHERE id = $1`,
    [id, slimeId, slimeId ? now : null]
  );
}

// ── Заявки ────────────────────────────────────────────────────────────────────

/** Живые заявки на должность (не старше since), с именем слайма и рода. */
async function pendingApplications(db, jobId, since) {
  const { rows } = await db.query(
    `SELECT a.*, s.name AS slime_name, s.house_id, h.name AS house_name
       FROM job_applications a JOIN slimes s ON s.id = a.slime_id JOIN houses h ON h.id = s.house_id
      WHERE a.job_id = $1 AND a.status = 'pending' AND a.created_at > $2 ORDER BY a.id`, [jobId, since]
  );
  return rows;
}

/** Живая заявка слайма (не старше since) или null. */
async function pendingOfSlime(db, slimeId, since) {
  const { rows } = await db.query(
    "SELECT * FROM job_applications WHERE slime_id = $1 AND status = 'pending' AND created_at > $2", [slimeId, since]
  );
  return rows[0] || null;
}

/** Просроченные заявки слайма — в expired (у слайма одна живая заявка, уникальный индекс). */
async function expireOfSlime(db, slimeId, since) {
  await db.query("UPDATE job_applications SET status = 'expired' WHERE slime_id = $1 AND status = 'pending' AND created_at <= $2", [slimeId, since]);
}

async function createApplication(db, { jobId, slimeId, now }) {
  const { rows } = await db.query(
    'INSERT INTO job_applications (job_id, slime_id, created_at) VALUES ($1, $2, $3) RETURNING *', [jobId, slimeId, now]
  );
  return rows[0];
}

async function getApplication(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM job_applications WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

async function setApplicationStatus(db, id, status) {
  await db.query('UPDATE job_applications SET status = $2 WHERE id = $1', [id, status]);
}

/** Все живые заявки должности — в status; возвращает их (кому сообщить). */
async function closeApplications(db, jobId, status) {
  const { rows } = await db.query(
    "UPDATE job_applications SET status = $2 WHERE job_id = $1 AND status = 'pending' RETURNING *", [jobId, status]
  );
  return rows;
}

/** Живая заявка слайма — отозвать (слайм нанят куда-то ещё). */
async function withdrawOfSlime(db, slimeId) {
  await db.query("UPDATE job_applications SET status = 'withdrawn' WHERE slime_id = $1 AND status = 'pending'", [slimeId]);
}

/** Должности рода (GDD §8.7) с именем работника и числом живых заявок (не старше since). */
async function listOfHouse(db, houseId, since) {
  const { rows } = await db.query(
    `SELECT j.*, s.name AS worker_name,
            (SELECT COUNT(*)::int FROM job_applications a WHERE a.job_id = j.id AND a.status = 'pending' AND a.created_at > $2) AS apps
       FROM jobs j LEFT JOIN slimes s ON s.id = j.slime_id WHERE j.house_id = $1 ORDER BY j.id`,
    [houseId, since]
  );
  return rows;
}

module.exports = {
  getJob, jobOfBuilding, jobOfSlime, createJob, deleteJob, setTerms, setWorker,
  pendingApplications, pendingOfSlime, expireOfSlime, createApplication, getApplication, setApplicationStatus,
  closeApplications, withdrawOfSlime, listOfHouse
};
