'use strict';

// Книги и теория (GDD §5.1.2, §5.3; техдизайн слоя 8, §2): перк «Грамотность», что можно
// написать и прочесть. Занятия «написать / переписать / прочесть» — в activityService.

const items = require('../repositories/items');
const { MILESTONES } = require('../constants/skills');

const BOOK = 'book';

async function perksOf(db, slimeId) {
  const { rows } = await db.query('SELECT perk FROM slime_perks WHERE slime_id = $1', [slimeId]);
  return new Set(rows.map((r) => r.perk));
}

/** «Грамотность» открывается, когда любой навык дошёл до первой вехи. */
async function literacyReady(db, slimeId) {
  const skills = await items.listSkills(db, slimeId);
  return skills.some((s) => s.practice >= MILESTONES[0]);
}

async function takeLiteracy(db, slimeId) {
  if (!(await literacyReady(db, slimeId))) return false;
  await db.query("INSERT INTO slime_perks (slime_id, perk) VALUES ($1, 'literacy') ON CONFLICT DO NOTHING", [slimeId]);
  return true;
}

/** Книги, которые слайм может написать: по навыкам, где он сам дошёл до вехи. */
async function writable(db, slimeId) {
  const out = [];
  for (const s of await items.listSkills(db, slimeId)) {
    MILESTONES.forEach((m, i) => { if (s.practice >= m) out.push({ skill: s.skill, milestone: i }); });
  }
  return out;
}

/** Книги в сумке слайма. */
async function booksOf(db, slimeId) {
  const { rows } = await db.query(
    "SELECT * FROM items WHERE container_type = 'slime' AND container_id = $1 AND type_key = $2 ORDER BY id",
    [slimeId, BOOK]
  );
  return rows;
}

/** Новая книга в сумку (каждая — отдельная строка: свой навык, веха, автор, переписчик). */
async function addBook(db, slimeId, attrs) {
  const { rows } = await db.query(
    "INSERT INTO items (type_key, quantity, attrs, container_type, container_id) VALUES ($1, 1, $2, 'slime', $3) RETURNING id",
    [BOOK, JSON.stringify(attrs), slimeId]
  );
  return rows[0].id;
}

module.exports = { BOOK, perksOf, literacyReady, takeLiteracy, writable, booksOf, addBook };
