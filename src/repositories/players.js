'use strict';

// Игроки, роды, слаймы. db — пул (database) или клиент транзакции.

async function upsertUser(db, { userId, username, firstName, language }) {
  // prev_active_at — отметка до этого входа (для daily_active, GDD §12.2); новый игрок — null.
  const { rows } = await db.query(
    `WITH prev AS (SELECT last_active_at FROM users WHERE user_id = $1)
     INSERT INTO users (user_id, username, first_name, language, last_active_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (user_id) DO UPDATE
       SET username = EXCLUDED.username, first_name = EXCLUDED.first_name,
           language = EXCLUDED.language, updated_at = now(), last_active_at = now()
     RETURNING *, (SELECT last_active_at FROM prev) AS prev_active_at`,
    [userId, username || null, firstName || null, language]
  );
  return rows[0];
}

/**
 * Игрок что-то нажал или написал: last_active_at — не чаще раза в минуту (GDD §13.4).
 * @returns {Promise<{ firstToday: boolean }>} первое действие за сутки МСК (daily_active, GDD §12.2):
 *   отметка обновилась, а прошлая была в другие сутки или её не было
 */
async function touchActive(db, userId) {
  const { rows } = await db.query(
    `WITH prev AS (SELECT last_active_at FROM users WHERE user_id = $1)
     UPDATE users SET last_active_at = now()
      WHERE user_id = $1 AND (last_active_at IS NULL OR last_active_at < now() - interval '1 minute')
     RETURNING (SELECT last_active_at FROM prev) AS prev, last_active_at AS now`,
    [userId]
  );
  if (!rows[0]) return { firstToday: false };
  return { firstToday: require('../sim/analytics').firstToday(rows[0].prev, rows[0].now) };
}

/** Источник игрока (GDD §12.1): один раз, не перезаписывает уже записанный. */
async function setAcquisition(db, userId, { source, slug }) {
  await db.query(
    'UPDATE users SET acq_source = $2, acq_slug = $3 WHERE user_id = $1 AND acq_source IS NULL',
    [userId, source, slug || null]
  );
}

async function getUser(db, userId) {
  const { rows } = await db.query('SELECT * FROM users WHERE user_id = $1', [userId]);
  return rows[0] || null;
}

async function setSelectedSlime(db, userId, slimeId) {
  await db.query('UPDATE users SET selected_slime_id = $2 WHERE user_id = $1', [userId, slimeId]);
}

async function getHouseByUser(db, userId) {
  const { rows } = await db.query('SELECT * FROM houses WHERE user_id = $1', [userId]);
  return rows[0] || null;
}

async function createHouse(db, userId) {
  const { rows } = await db.query('INSERT INTO houses (user_id) VALUES ($1) RETURNING *', [userId]);
  return rows[0];
}

async function createSlime(db, { houseId, name, q, r, temperament = null }) {
  // Характер новому слайму — случайный (GDD §3.5.7).
  const { TEMPERAMENT_KEYS } = require('../constants/autoplay');
  const t = temperament || TEMPERAMENT_KEYS[Math.floor(Math.random() * TEMPERAMENT_KEYS.length)];
  const { rows } = await db.query(
    `INSERT INTO slimes (house_id, name, ordinal, q, r, temperament)
     VALUES ($1, $2, (SELECT COALESCE(MAX(ordinal), 0) + 1 FROM slimes WHERE house_id = $1), $3, $4, $5)
     RETURNING *`,
    [houseId, name, q, r, t]
  );
  return rows[0];
}

/** @param {boolean} [forUpdate] заблокировать строку до конца транзакции */
async function getSlime(db, slimeId, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM slimes WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [slimeId]
  );
  return rows[0] || null;
}

async function listSlimesOfHouse(db, houseId) {
  const { rows } = await db.query('SELECT * FROM slimes WHERE house_id = $1 ORDER BY ordinal', [houseId]);
  return rows;
}

/** Чужие (и свои другие) слаймы на клетке — для экрана «кто рядом». */
async function listSlimesAtCell(db, q, r, excludeSlimeId) {
  const { rows } = await db.query(
    `SELECT s.id, s.name, s.house_id, h.name AS house_name, h.user_id, s.activity
       FROM slimes s JOIN houses h ON h.id = s.house_id
      WHERE s.q = $1 AND s.r = $2 AND s.id <> $3
      ORDER BY s.id LIMIT 20`,
    [q, r, excludeSlimeId]
  );
  return rows;
}

async function isSlimeNameTaken(db, name, exceptSlimeId = null) {
  const { rows } = await db.query(
    'SELECT 1 FROM slimes WHERE lower(name) = lower($1) AND id IS DISTINCT FROM $2 LIMIT 1', [name, exceptSlimeId]
  );
  return rows.length > 0;
}

/** Переименовать. @returns {boolean} false — имя уже занято другим слаймом */
/** Значок слайма (эмодзи из SLIME_EMOJI) или null — без значка. */
async function setSlimeEmoji(db, slimeId, emoji) {
  await db.query('UPDATE slimes SET emoji = $2 WHERE id = $1', [slimeId, emoji]);
}

async function renameSlime(db, slimeId, name) {
  try {
    await db.query('UPDATE slimes SET name = $2 WHERE id = $1', [slimeId, name]);
    return true;
  } catch (err) {
    if (err.code === '23505') return false; // unique_violation: slimes_name_lower_uq
    throw err;
  }
}

/** Назвать род. @returns {boolean} false — имя занято другим родом */
async function renameHouse(db, houseId, name) {
  try {
    await db.query('UPDATE houses SET name = $2 WHERE id = $1', [houseId, name]);
    return true;
  } catch (err) {
    if (err.code === '23505') return false; // houses_name_lower_uq
    throw err;
  }
}

async function updateSlimeState(db, slimeId, { q, r, activity, activityEventId }) {
  await db.query(
    // last_busy_at — когда слайм последний раз сменил занятие (простой для самоиграйки, GDD §3.5.7).
    'UPDATE slimes SET q = $2, r = $3, activity = $4, activity_event_id = $5, last_busy_at = now() WHERE id = $1',
    [slimeId, q, r, activity ? JSON.stringify(activity) : null, activityEventId || null]
  );
}

/** Потребности слайма (документ одного слайма): только переданные поля. */
async function updateSlimeNeeds(db, slimeId, fields) {
  const allowed = ['hp', 'hp_at', 'stamina', 'stamina_at', 'fatigue', 'food_slots', 'state', 'revive_at', 'rested_until', 'rest_bonus', 'sick_until'];
  const unknown = Object.keys(fields).filter((k) => !allowed.includes(k));
  // Неизвестное поле — ошибка, а не тихий пропуск: так потерялось hp_at (2026-12-08).
  if (unknown.length) throw new Error(`updateSlimeNeeds: неизвестные поля ${unknown.join(', ')}`);
  const keys = Object.keys(fields);
  if (!keys.length) return;
  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const values = keys.map((k) => (k === 'food_slots' ? JSON.stringify(fields[k]) : fields[k]));
  await db.query(`UPDATE slimes SET ${sets} WHERE id = $1`, [slimeId, ...values]);
}

/** Поведение (сценарии, реакции) — документ одного слайма. */
async function setBehavior(db, slimeId, behavior) {
  await db.query('UPDATE slimes SET behavior = $2 WHERE id = $1', [slimeId, JSON.stringify(behavior)]);
}

/** АФК вкл./выкл. Самоиграйка на время простоя в АФК (GDD §3.5.7) кончается вместе с ним. */
async function setAfk(db, slimeId, afk) {
  await db.query('UPDATE slimes SET afk = $2, afk_state = NULL, autoplay_since = CASE WHEN afk THEN NULL ELSE autoplay_since END, autoplay_state = CASE WHEN afk THEN NULL ELSE autoplay_state END, bell_until = NULL, bell_wait_until = NULL WHERE id = $1', [slimeId, afk]);
}

/** Самоиграйка (GDD §3.5.7): since — начало (null — выкл.), state — { origin, next_wander_at }. */
async function setAutoplay(db, slimeId, since, state = null) {
  await db.query('UPDATE slimes SET autoplay_since = $2, autoplay_state = $3 WHERE id = $1',
    [slimeId, since, since && state ? JSON.stringify(state) : null]);
}

/** Простой засчитать длиннее на minutes: после сна самоиграйка ждёт меньше (GDD §3.5.7). */
async function shortenIdle(db, slimeId, minutes) {
  await db.query("UPDATE slimes SET last_busy_at = last_busy_at - $2 * interval '1 minute' WHERE id = $1", [slimeId, minutes]);
}

/** Ручное действие с слаймом: простой — заново, самоиграйка — выкл. */
async function touchBusy(db, slimeId) {
  await db.query('UPDATE slimes SET last_busy_at = now(), autoplay_since = NULL, autoplay_state = NULL, bell_until = NULL, bell_wait_until = NULL WHERE id = $1', [slimeId]);
}

/** Зов колокола (GDD §3.5.11): { q, r, until } или null — отменить. Приказ игрока зов тоже отменяет. */
async function setBellCall(db, slimeId, call) {
  await db.query('UPDATE slimes SET bell_q = $2, bell_r = $3, bell_until = $4, bell_wait_until = NULL WHERE id = $1',
    [slimeId, call?.q ?? null, call?.r ?? null, call?.until ?? null]);
}

/** Пришёл на зов: ждёт до until. */
async function setBellWait(db, slimeId, until) {
  await db.query('UPDATE slimes SET bell_until = $2, bell_wait_until = $2 WHERE id = $1', [slimeId, until]);
}

/** «⚓ Стоять здесь» (GDD §3.5.9). */
async function setHold(db, slimeId, hold) {
  await db.query('UPDATE slimes SET hold = $2, bell_until = NULL, bell_wait_until = NULL WHERE id = $1', [slimeId, hold]);
}

/** Когда игроку написали «выбился из сил» (GDD §3.5.8); null — выспался. */
async function setWearyAt(db, slimeId, at) {
  await db.query('UPDATE slimes SET weary_at = $2 WHERE id = $1', [slimeId, at]);
}

async function setAfkState(db, slimeId, state) {
  await db.query('UPDATE slimes SET afk_state = $2 WHERE id = $1', [slimeId, state ? JSON.stringify(state) : null]);
}

/** Настройки уведомлений (single-owner JSONB, GDD §13.4.2) и часовой пояс игрока. */
async function setNotificationSettings(db, userId, settings) {
  await db.query('UPDATE users SET notification_settings = $2 WHERE user_id = $1', [userId, JSON.stringify(settings)]);
}

async function setTimezoneOffset(db, userId, offsetMin) {
  await db.query('UPDATE users SET timezone_offset = $2 WHERE user_id = $1', [userId, offsetMin]);
}

/** Владелец слайма: user_id и язык — для сообщений. */
async function getSlimeOwner(db, slimeId) {
  const { rows } = await db.query(
    `SELECT u.user_id, u.language, h.id AS house_id
       FROM slimes s JOIN houses h ON h.id = s.house_id JOIN users u ON u.user_id = h.user_id
      WHERE s.id = $1`,
    [slimeId]
  );
  return rows[0] || null;
}

/** Хозяин рода (user_id) — для сообщений роду. */
async function getHouseUser(db, houseId) {
  const { rows } = await db.query('SELECT user_id FROM houses WHERE id = $1', [houseId]);
  return rows[0]?.user_id ?? null;
}

module.exports = {
  setAcquisition,
  getHouseUser,
  renameHouse,
  setNotificationSettings, setTimezoneOffset,
  upsertUser, touchActive, getUser, setSelectedSlime, getHouseByUser, createHouse, createSlime, getSlime,
  listSlimesOfHouse, listSlimesAtCell, isSlimeNameTaken, renameSlime, updateSlimeState, updateSlimeNeeds, getSlimeOwner,
  setBehavior, setAfk, setAfkState, setSlimeEmoji, setAutoplay, shortenIdle, touchBusy, setBellCall, setBellWait, setHold, setWearyAt
};
