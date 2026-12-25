'use strict';
const { slimeLabel, tagData } = require('../sim/slime-tag');

// Запланированные события (GDD §13.2), журнал и исходящие сообщения.

async function scheduleEvent(db, { type, dueAt, payload = {} }) {
  const { rows } = await db.query(
    'INSERT INTO scheduled_events (type, due_at, payload) VALUES ($1, $2, $3) RETURNING id',
    [type, dueAt, JSON.stringify(payload)]
  );
  return rows[0].id;
}

async function cancelEvent(db, eventId) {
  if (!eventId) return;
  await db.query(
    "UPDATE scheduled_events SET status = 'cancelled' WHERE id = $1 AND status = 'pending'",
    [eventId]
  );
}

/** Отменить ожидающие события слайма этого вида; те, что сейчас выполняются (заблокированы), — пропустить. */
async function cancelPending(db, type, slimeId) {
  await db.query(
    `UPDATE scheduled_events SET status = 'cancelled' WHERE id IN (
       SELECT id FROM scheduled_events WHERE status = 'pending' AND type = $1 AND payload->>'slimeId' = $2 FOR UPDATE SKIP LOCKED)`,
    [type, String(slimeId)]
  );
}

/** Взять одно созревшее событие с блокировкой (в транзакции). */
async function claimDueEvent(db, now) {
  const { rows } = await db.query(
    `SELECT * FROM scheduled_events
      WHERE status = 'pending' AND due_at <= $1
      ORDER BY due_at, id
      LIMIT 1
      FOR UPDATE SKIP LOCKED`,
    [now]
  );
  return rows[0] || null;
}

async function markEventDone(db, eventId, status = 'done') {
  await db.query('UPDATE scheduled_events SET status = $2 WHERE id = $1', [eventId, status]);
}

/** Ошибка обработчика: повтор позже или failed после maxAttempts. */
async function markEventFailedAttempt(db, eventId, { error, retryAt, maxAttempts }) {
  await db.query(
    `UPDATE scheduled_events
        SET attempts = attempts + 1,
            last_error = $2,
            due_at = $3,
            status = CASE WHEN attempts + 1 >= $4 THEN 'failed' ELSE 'pending' END
      WHERE id = $1`,
    [eventId, String(error && error.stack || error).slice(0, 2000), retryAt, maxAttempts]
  );
}

// Канал живого обновления сайта (GDD §13.8): NOTIFY при записи в журнал рода и в очередь
// сообщений; web-дино слушает его и раздаёт игрокам по SSE. Внутри транзакции уведомление
// уходит при COMMIT.
const HOUSE_EVENTS_CHANNEL = 'house_events';

async function addJournalEntry(db, { houseId, slimeId = null, type, params = {} }) {
  await db.query(
    `WITH ins AS (INSERT INTO journal_entries (house_id, slime_id, type, params) VALUES ($1, $2, $3, $4))
     SELECT pg_notify('${HOUSE_EVENTS_CHANNEL}', json_build_object('houseId', $1::int, 'type', $3::text)::text)`,
    [houseId, slimeId, type, JSON.stringify(params)]
  );
}

/**
 * Поставить сообщение в очередь. payload: { key, params } — текст переводится на языке игрока
 * в момент отправки. payload.slimeId — сообщение о слайме (GDD §8.6): имя в params.name
 * получает его значок, кнопки — метку слайма «@id» (нажатие выбирает этого слайма).
 */
async function enqueueMessage(db, { chatId, kind = 'text', payload }) {
  if (payload?.slimeId) {
    const { rows: [s] } = await db.query('SELECT id, name, emoji FROM slimes WHERE id = $1', [payload.slimeId]);
    if (s) {
      if (payload.params?.name === s.name) payload = { ...payload, params: { ...payload.params, name: slimeLabel(s) } };
      if (payload.buttons) payload = { ...payload, buttons: payload.buttons.map((b) => ({ ...b, data: tagData(b.data, s.id) })) };
    }
  }
  await db.query(
    `WITH ins AS (INSERT INTO outbox (chat_id, kind, payload) VALUES ($1, $2, $3))
     SELECT pg_notify('${HOUSE_EVENTS_CHANNEL}', json_build_object('houseId', h.id, 'type', 'message')::text)
       FROM houses h WHERE h.user_id = $1`,
    [chatId, kind, JSON.stringify(payload)]
  );
}

async function claimOutboxBatch(db, limit) {
  const { rows } = await db.query(
    `SELECT o.*, u.language, u.timezone_offset, u.notification_settings, u.accessible, u.selected_slime_id
       FROM outbox o LEFT JOIN users u ON u.user_id = o.chat_id
      WHERE o.status = 'pending'
      ORDER BY o.created_at, o.id
      LIMIT $1
      FOR UPDATE OF o SKIP LOCKED`,
    [limit]
  );
  return rows;
}

/** Не отправлено по настройкам игрока (категория выключена или тихие часы) — событие есть в журнале. */
async function markOutboxSkipped(db, id) {
  await db.query("UPDATE outbox SET status = 'skipped' WHERE id = $1", [id]);
}

/** Отправлено; messageId — id сообщения в Telegram (летопись — для ссылки на пост). */
async function markOutboxSent(db, id, messageId = null) {
  await db.query("UPDATE outbox SET status = 'sent', sent_at = now(), message_id = COALESCE($2, message_id) WHERE id = $1", [id, messageId]);
}

async function markOutboxFailedAttempt(db, id, maxAttempts) {
  await db.query(
    `UPDATE outbox SET attempts = attempts + 1,
            status = CASE WHEN attempts + 1 >= $2 THEN 'failed' ELSE 'pending' END
      WHERE id = $1`,
    [id, maxAttempts]
  );
}

module.exports = {
  HOUSE_EVENTS_CHANNEL,
  scheduleEvent, cancelEvent, cancelPending, claimDueEvent, markEventDone, markEventFailedAttempt,
  addJournalEntry, enqueueMessage, claimOutboxBatch, markOutboxSent, markOutboxSkipped, markOutboxFailedAttempt
};
