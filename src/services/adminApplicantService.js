'use strict';

// /admin_applicant [none] — для проверки на стенде подписи заявителя (GDD §3.14.1): чужой слайм
// «Мишень» служебного рода «🎯 Мишень» админа (тот же, что у /admin_pvp_target и /admin_intruder)
// подаёт заявку смотрителем в усадьбу рода выбранного слайма. Усадьба — как /admin_manor_hut,
// вакансия смотрителя открывается, если её нет. По умолчанию род Мишени — правитель страны
// «🎯 Земли Мишени»; none — без страны. Мишень встаёт на клетку усадьбы, вдохновлена на сутки,
// прежняя её заявка снимается, а если она уже смотритель этой усадьбы — увольняется. Хозяину —
// обычное сообщение «📨 Заявка…». Других родов не трогает; повтор — то же самое заново.

const jobs = require('../repositories/jobs');
const players = require('../repositories/players');
const events = require('../repositories/events');
const jobService = require('./jobService');
const adminManorHut = require('./adminManorHutService');
const { ensureTargetHouse } = require('./adminBanditService');
const { TARGET_NAME } = require('./adminPvpService');
const { JOB_POSTS, JOBS } = require('../constants/jobs');

const DAY_MS = 24 * 60 * 60 * 1000;
const FULL_HP = 1000; // заведомо больше максимума: здоровье обрезается по максимуму при чтении
const REALM_NAME = '🎯 Земли Мишени';

/** Аргумент: пусто — со страной, none — без; прочее — null (подсказка синтаксиса). */
function parseApplicantArgs(arg) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return 'realm';
  return a === 'none' ? 'none' : null;
}

/** Название страны рода Мишени (имя уникально: занято другим родом — с номером админа). */
async function setTargetRealm(db, houseId, adminUserId, mode) {
  if (mode === 'none') {
    await db.query('UPDATE houses SET realm_name = NULL WHERE id = $1', [houseId]);
    return null;
  }
  for (const name of [REALM_NAME, `${REALM_NAME} ${Math.abs(Number(adminUserId))}`]) {
    const { rowCount } = await db.query(
      `UPDATE houses SET realm_name = $2 WHERE id = $1
          AND NOT EXISTS (SELECT 1 FROM houses o WHERE lower(o.realm_name) = lower($2) AND o.id <> $1)`,
      [houseId, name]
    );
    if (rowCount) return name;
  }
  return null;
}

/**
 * Заявка Мишени в усадьбу рода выбранного слайма (в транзакции).
 * @returns {{ ok: true, realm: string|null, q: number, r: number, applicationId: number }
 *   | { ok: false, reason: 'no_slime'|'dead'|'busy'|'no_land'|'hut_limit'|'taken'|'target_busy' }}
 */
async function placeApplicant(db, adminUserId, slimeId, mode, now = new Date()) {
  const place = await adminManorHut.placeManorHut(db, slimeId, now);
  if (!place.ok) return place;
  const { rows: [owner] } = await db.query('SELECT house_id FROM slimes WHERE id = $1', [slimeId]);

  const houseId = await ensureTargetHouse(db, adminUserId);
  const { rows: [old] } = await db.query('SELECT * FROM slimes WHERE house_id = $1 ORDER BY id LIMIT 1 FOR UPDATE', [houseId]);
  if (old?.activity?.type === 'pvp') return { ok: false, reason: 'target_busy' };

  let job = await jobService.liveJob(db, await jobs.jobOfBuilding(db, place.manorId), now);
  if (job?.slime_id && old && Number(job.slime_id) === Number(old.id)) {
    await jobs.setWorker(db, job.id, null, now); // Мишень уже смотритель — снова вакансия
    job = await jobs.getJob(db, job.id);
  }
  if (job?.slime_id) return { ok: false, reason: 'taken' };
  if (!job) {
    const def = JOB_POSTS.manor;
    job = await jobs.createJob(db, {
      buildingId: place.manorId, houseId: owner.house_id, post: def.post, minPractice: def.minPractice,
      salaryCoin: JOBS.salaryCoins[0], salaryAmount: JOBS.salaryAmounts[0]
    });
  }

  const target = old || await players.createSlime(db, { houseId, name: TARGET_NAME, q: place.cell.q, r: place.cell.r });
  if (old) await events.cancelEvent(db, old.activity_event_id);
  if (old && await jobs.jobOfSlime(db, old.id)) await jobService.quit(db, old, now); // работает у другого рода
  await db.query(
    `UPDATE slimes SET q = $2, r = $3, activity = NULL, activity_event_id = NULL, state = 'alive', revive_at = NULL,
            hp = $4, hp_at = $5, afk = false, fatigue = 0, fled_until = NULL, inspired_until = $6 WHERE id = $1`,
    [target.id, place.cell.q, place.cell.r, FULL_HP, now, new Date(new Date(now).getTime() + DAY_MS)]
  );
  await jobs.withdrawOfSlime(db, target.id);
  const realm = await setTargetRealm(db, houseId, adminUserId, mode);
  const app = await jobService.apply(db, await players.getSlime(db, target.id), job.id, now);
  return { ok: true, realm, q: place.cell.q, r: place.cell.r, applicationId: Number(app.id) };
}

module.exports = { parseApplicantArgs, placeApplicant, REALM_NAME };
