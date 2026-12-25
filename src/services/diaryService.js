'use strict';

// «📖 Последние дела» слайма (GDD §8.3) — последние записи журнала рода об этом слайме.

const { diaryEntry, DIARY_TYPES } = require('../sim/diary');
const { DIARY } = require('../constants/digest');

/** Последние дела слайма, новые первыми: [{ at, key, params, keys, names, lists }]. */
async function recent(db, slime, limit = DIARY.entries) {
  // Смены («job.worked») лежат в журнале хозяина постройки; прочее — только своего рода: слайм мог сменить род.
  const { rows } = await db.query(
    `SELECT type, params, created_at FROM journal_entries
      WHERE slime_id = $1 AND (house_id = $2 OR type = 'job.worked') AND type = ANY($3::text[]) ORDER BY id DESC LIMIT $4`,
    [slime.id, slime.house_id, DIARY_TYPES, limit]
  );
  return rows.map((r) => ({ at: new Date(r.created_at).toISOString(), ...diaryEntry(r) }));
}

module.exports = { recent };
