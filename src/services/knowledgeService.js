'use strict';

// Наука страны (GDD §3.10; техдизайн слоя 9, §4). Знания и очки — у правителя страны; знание
// действует для всех её родов. Функции — в транзакции вызывающего (или с пулом для чтения).

const realm = require('../repositories/realm');
const { KNOWLEDGE, SCIENCE } = require('../constants/science');

class ScienceError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // unknown | known | locked | not_owner | no_library
  }
}

/** Правитель страны рода (сам род, если он никому не присягал). */
async function rulerOf(db, houseId) {
  const chain = await realm.liegeChain(db, houseId);
  return chain.length ? chain[chain.length - 1].id : houseId;
}

async function knownOf(db, houseId) {
  const ruler = await rulerOf(db, houseId);
  const { rows } = await db.query('SELECT * FROM realm_knowledge WHERE ruler_house_id = $1 ORDER BY at', [ruler]);
  return rows;
}

/** Есть ли знание у страны рода. */
async function has(db, houseId, key) {
  if (!houseId) return false;
  const ruler = await rulerOf(db, houseId);
  const { rows } = await db.query('SELECT 1 FROM realm_knowledge WHERE ruler_house_id = $1 AND knowledge = $2', [ruler, key]);
  return rows.length > 0;
}

/** Что можно изучать: ещё не открыто, а для 2-го уровня открыт 1-й в ветке. */
async function available(db, houseId) {
  const known = new Set((await knownOf(db, houseId)).map((k) => k.knowledge));
  return Object.entries(KNOWLEDGE).filter(([key, k]) => !known.has(key)
    && (k.tier === 1 || Object.entries(KNOWLEDGE).some(([o, x]) => x.branch === k.branch && x.tier === k.tier - 1 && known.has(o))))
    .map(([key]) => key);
}

async function progressOf(db, houseId) {
  const ruler = await rulerOf(db, houseId);
  const { rows } = await db.query('SELECT knowledge, points FROM realm_research WHERE ruler_house_id = $1 AND points > 0', [ruler]);
  return Object.fromEntries(rows.map((r) => [r.knowledge, r.points]));
}

/** Владелец библиотеки выбирает, что в ней изучать. */
async function setTarget(db, houseId, libraryId, key) {
  if (!KNOWLEDGE[key]) throw new ScienceError('unknown');
  const { rows: [b] } = await db.query('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [libraryId]);
  if (!b || b.kind !== 'library') throw new ScienceError('no_library');
  if (b.house_id !== houseId) throw new ScienceError('not_owner');
  if (!(await available(db, houseId)).includes(key)) throw new ScienceError((await has(db, houseId, key)) ? 'known' : 'locked');
  await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [b.id, JSON.stringify({ target: key })]);
}

/**
 * Очки исследования стране рода-владельца библиотеки. Набралось — знание открыто.
 * @returns {{ points, need, opened: boolean }}
 */
async function addPoints(db, houseId, key, points, now) {
  const ruler = await rulerOf(db, houseId);
  const need = SCIENCE.cost[KNOWLEDGE[key].tier];
  if (await has(db, houseId, key)) return { points: need, need, opened: false };
  const { rows: [r] } = await db.query(
    `INSERT INTO realm_research (ruler_house_id, knowledge, points) VALUES ($1, $2, $3)
     ON CONFLICT (ruler_house_id, knowledge) DO UPDATE SET points = realm_research.points + EXCLUDED.points RETURNING points`,
    [ruler, key, points]
  );
  if (r.points < need) return { points: r.points, need, opened: false };
  await db.query('INSERT INTO realm_knowledge (ruler_house_id, knowledge, opened_by_house_id, at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [ruler, key, houseId, now]);
  await db.query('DELETE FROM realm_research WHERE ruler_house_id = $1 AND knowledge = $2', [ruler, key]);
  await db.query("UPDATE buildings SET state = state - 'target' WHERE kind = 'library' AND state->>'target' = $1", [key]);
  await require('./worldFeedService').onKnowledge(db, ruler, key); // летопись: страна открыла знание
  return { points: need, need, opened: true };
}

/** Знания переходят к стране: присяга — знания рода добавляются стране господина. */
async function mergeInto(db, fromRulerId, toRulerId) {
  await db.query(
    `INSERT INTO realm_knowledge (ruler_house_id, knowledge, opened_by_house_id, at)
     SELECT $2, knowledge, opened_by_house_id, at FROM realm_knowledge WHERE ruler_house_id = $1
     ON CONFLICT DO NOTHING`,
    [fromRulerId, toRulerId]
  );
  await db.query('DELETE FROM realm_knowledge WHERE ruler_house_id = $1', [fromRulerId]);
  await db.query('DELETE FROM realm_research WHERE ruler_house_id = $1', [fromRulerId]);
}

/** Мятеж удался: мятежник (теперь правитель) уносит копии знаний, открытых им самим. */
async function rebelCopies(db, rebelHouseId, oldRulerId) {
  await db.query(
    `INSERT INTO realm_knowledge (ruler_house_id, knowledge, opened_by_house_id, at)
     SELECT $1, knowledge, opened_by_house_id, at FROM realm_knowledge WHERE ruler_house_id = $2 AND opened_by_house_id = $1
     ON CONFLICT DO NOTHING`,
    [rebelHouseId, oldRulerId]
  );
}

/** Распад страны: каждый бывший прямой вассал получает копию всех знаний. */
async function collapseCopies(db, oldRulerId, vassalIds) {
  for (const v of vassalIds) {
    await db.query(
      `INSERT INTO realm_knowledge (ruler_house_id, knowledge, opened_by_house_id, at)
       SELECT $1, knowledge, opened_by_house_id, at FROM realm_knowledge WHERE ruler_house_id = $2
       ON CONFLICT DO NOTHING`,
      [v, oldRulerId]
    );
  }
}

/** Библиотека разрушена: четверть очков её текущего исследования сгорает. */
async function libraryDestroyed(db, building) {
  const key = building.state?.target;
  if (!key) return;
  const ruler = await rulerOf(db, building.house_id);
  await db.query(
    'UPDATE realm_research SET points = FLOOR(points * $3::numeric) WHERE ruler_house_id = $1 AND knowledge = $2',
    [ruler, key, 1 - SCIENCE.lossOnDestroy]
  );
}

/** Прибавка к лимитам поведения от «Сложного поведения» страны рода (или null). */
async function behaviorBonus(db, houseId) {
  return (await has(db, houseId, 'complex_behavior')) ? SCIENCE.effects.behaviorBonus : null;
}

module.exports = {
  behaviorBonus,
  ScienceError, rulerOf, knownOf, has, available, progressOf, setTarget, addPoints, mergeInto, rebelCopies, collapseCopies, libraryDestroyed
};
