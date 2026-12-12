'use strict';

// Сводки рода (GDD §8.1; техдизайн слоя 4): расписание по часовому поясу игрока, сборка из
// журнала, снимок навыков для «📈 было → стало», очистка старого журнала.

const { slimeLabel } = require('../sim/slime-tag');
const players = require('../repositories/players');
const items = require('../repositories/items');
const events = require('../repositories/events');
const digestSim = require('../sim/digest');
const tutorial = require('./tutorialService');
const { translate, normalizeLanguage } = require('../locales');
const { DIGEST } = require('../constants/digest');

const DIGEST_EVENT = 'house.digest';
const DAY = 24 * 60 * 60 * 1000;

/** Кнопки сводки: по слайму из записей (значок или имя), затем «настройки». */
function digestButtons(slimes, entries) {
  const seen = new Set(entries.map((e) => Number(e.slime_id)).filter(Boolean));
  const shown = slimes.filter((s) => seen.has(Number(s.id)));
  const list = shown.length > 1
    ? shown.map((s) => ({ text: `🟢 ${slimeLabel(s)}`, data: `s:open@${s.id}`, sameRow: true }))
    : [{ key: 'digest.btn_open', data: shown[0] ? `s:open@${shown[0].id}` : 's:open' }];
  return [...list, { key: 'digest.btn_settings', data: 'n:new' }];
}

function createDigestService({ database, clock, random = Math.random }) {
  async function getUserRow(db, userId) {
    const { rows } = await db.query('SELECT * FROM users WHERE user_id = $1', [userId]);
    return rows[0] || null;
  }

  /** Снять старые плановые сводки игрока и поставить следующую по его настройкам. */
  async function reschedule(db, userId) {
    await db.query(
      `UPDATE scheduled_events SET status = 'cancelled'
        WHERE type = $1 AND status = 'pending' AND (payload->>'userId')::bigint = $2`,
      [DIGEST_EVENT, userId]
    );
    const user = await getUserRow(db, userId);
    if (!user) return null;
    const settings = digestSim.normalizeSettings(user.notification_settings);
    const at = digestSim.nextDigestAt(clock.now(), digestSim.tzOffset(user), settings.digestPerDay, random);
    if (at) await events.scheduleEvent(db, { type: DIGEST_EVENT, dueAt: at, payload: { userId: Number(userId) } });
    return at;
  }

  /** Поставить сводки всем игрокам, у которых их нет (запуск worker'а). */
  async function bootstrap() {
    const { rows } = await database.query(
      `SELECT u.user_id FROM users u JOIN houses h ON h.user_id = u.user_id
        WHERE NOT EXISTS (SELECT 1 FROM scheduled_events e
                           WHERE e.type = $1 AND e.status = 'pending' AND (e.payload->>'userId')::bigint = u.user_id)`,
      [DIGEST_EVENT]
    );
    for (const r of rows) await database.transaction((db) => reschedule(db, r.user_id));
    return rows.length;
  }

  /**
   * Собрать сводку игрока за период с прошлой и поставить её в очередь.
   * @param {boolean} [opts.enqueue=true] false — только собрать (сводка по запросу из 🟢)
   * @param {number} [opts.periodMs] период назад от сейчас вместо «с прошлой сводки» (/admin_digest)
   * @returns {string|null} текст сводки или null, если нового ничего
   */
  async function sendDigest(db, userId, { enqueue = true, periodMs = null } = {}) {
    const now = clock.now();
    const user = await getUserRow(db, userId);
    const house = user && await players.getHouseByUser(db, userId);
    if (!house) return null;
    const lang = normalizeLanguage(user.language);
    const t = (key, params) => translate(lang, key, params);
    const since = periodMs ? new Date(now.getTime() - periodMs)
      : user.last_digest_at ? new Date(user.last_digest_at) : new Date(now.getTime() - DAY);

    const slimes = await players.listSlimesOfHouse(db, house.id);
    const { rows: entries } = await db.query(
      `SELECT slime_id, type, params FROM journal_entries
        WHERE house_id = $1 AND created_at > $2 AND created_at <= $3 ORDER BY id`,
      [house.id, since, now]
    );
    const skillsNow = {};
    for (const s of slimes) skillsNow[s.id] = await items.listSkills(db, s.id);
    const state = user.digest_state || {};

    const { text, recent } = digestSim.buildDigest({
      t,
      houseName: house.name,
      variants: (key) => translate(lang, `journal.${key}`),
      entries, slimes, skillsNow,
      skillsBefore: state.skills || {},
      since, now,
      offsetMin: digestSim.tzOffset(user),
      recent: state.recent || {},
      random
    });

    const snapshot = {};
    for (const s of slimes) snapshot[s.id] = Object.fromEntries(skillsNow[s.id].map((k) => [k.skill, k.practice]));
    await db.query(
      'UPDATE users SET last_digest_at = $2, digest_state = $3 WHERE user_id = $1',
      [userId, now, JSON.stringify({ skills: snapshot, recent })]
    );
    if (text && enqueue) {
      // Путь новичка (GDD §9.2, шаг 8): первая сводка — голос слайма в её начале, путь пройден.
      const voice = await tutorial.completeDigest(db, { userId, now, t, random });
      await events.enqueueMessage(db, {
        chatId: userId,
        kind: 'digest',
        // Кнопки по слаймам, о которых сводка (GDD §8.6): «🟢 🪵» — открыть именно его.
        payload: { text: voice ? `${voice}\n\n${text}` : text, buttons: digestButtons(slimes, entries) }
      });
    }
    return text;
  }

  /** Обработчик события `house.digest`: сводка и следующая по расписанию. */
  async function handleDigestEvent(db, event) {
    await sendDigest(db, event.payload.userId);
    await reschedule(db, event.payload.userId);
    return 'done';
  }

  /** Журнал хранится DIGEST.journalRetentionDays дней (GDD §13.7). */
  async function cleanupJournal() {
    const { rowCount } = await database.query(
      'DELETE FROM journal_entries WHERE created_at < $1',
      [new Date(clock.now().getTime() - DIGEST.journalRetentionDays * DAY)]
    );
    return rowCount;
  }

  return { reschedule, bootstrap, sendDigest, handleDigestEvent, cleanupJournal, DIGEST_EVENT };
}

module.exports = { createDigestService, DIGEST_EVENT, digestButtons };
