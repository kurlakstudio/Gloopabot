'use strict';

// Для проверки длинной сводки на стенде (GDD §8.1.1: сводка длиннее 4096 знаков — несколькими
// сообщениями, режется между блоками слаймов, кнопки под последним).
// /admin_journal_fill [знаков] — журнал своего рода: тестовые записи (сбор, готовка, ремесло, бои,
//   переходы) по слаймам, пока сводка из них не наберёт ≈ N знаков. Повтор заменяет прежние
//   тестовые записи, а не добавляет к ним. Настоящие записи журнала не трогает.
// /admin_digest [часов] — своя сводка прямо сейчас за последние N часов, через очередь воркера —
//   тем же путём, что плановая.

const players = require('../repositories/players');
const digestSim = require('../sim/digest');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES } = require('../constants/recipes');
const { translate, normalizeLanguage } = require('../locales');

const FILL = Object.freeze({ default: 5000, min: 500, max: 20000, blockChars: 3000 });
const DIGEST_HOURS_ARG = Object.freeze({ default: 24, min: 1, max: 720 }); // журнал хранится 30 дней

/** Целое из аргумента в пределах; пусто — по умолчанию. @returns {number|null} */
function parseIntArg(arg, { default: def, min, max }) {
  const a = String(arg || '').trim();
  if (!a) return def;
  if (!/^\d+$/.test(a)) return null;
  const n = Number(a);
  return n >= min && n <= max ? n : null;
}
const parseFillChars = (arg) => parseIntArg(arg, FILL);
const parseDigestHours = (arg) => parseIntArg(arg, DIGEST_HOURS_ARG);

/** Тестовые записи одного слайма — по порядку, от каждой блок сводки растёт. */
function sampleEntries(slimeId) {
  const e = (type, params) => ({ slime_id: slimeId, type, params: { ...params, admin_fill: true } });
  return [
    e('fight.win', { monster: 'slug_beetle' }),
    e('hunt.miss', { reason: 'no_game_found' }),
    e('sleep.done', {}),
    e('move.arrived', {}),
    ...Object.keys(GATHERABLES).map((resource) => e('gather.success', { resource, quantity: 3 })),
    ...Object.keys(RECIPES).map((recipe) => e('craft.done', { recipe }))
  ];
}

/**
 * Подобрать записи: по слаймам рода, блок слайма — до FILL.blockChars знаков (чтобы резать было
 * между блоками), пока вся сводка не наберёт chars. Чистая функция (длина — по buildDigest).
 * @returns {{ entries: object[], length: number }}
 */
function planFill({ slimes, chars, t, variants, now }) {
  const build = (entries) => digestSim.buildDigest({
    t, variants, entries, slimes, skillsNow: {}, skillsBefore: {}, since: new Date(now.getTime() - 3600e3), now,
    offsetMin: 0, random: () => 0
  }).text || '';
  const entries = [];
  for (const s of slimes) {
    const mine = [];
    for (const entry of sampleEntries(s.id)) {
      mine.push(entry);
      if (build([...entries, ...mine]).length >= chars) return { entries: [...entries, ...mine], length: build([...entries, ...mine]).length };
      if (build(mine).length >= FILL.blockChars) break;
    }
    entries.push(...mine);
  }
  return { entries, length: build(entries).length };
}

/**
 * @returns {{ ok: true, entries: number, length: number, slimes: number, short: boolean }
 *   | { ok: false, reason: 'no_slime' }}  short — слаймов мало, до chars не добрали
 */
async function fillJournal(db, userId, chars, now) {
  const house = await players.getHouseByUser(db, userId);
  if (!house) return { ok: false, reason: 'no_slime' };
  const user = await players.getUser(db, userId);
  const lang = normalizeLanguage(user?.language);
  const slimes = await players.listSlimesOfHouse(db, house.id);
  if (!slimes.length) return { ok: false, reason: 'no_slime' };
  await db.query("DELETE FROM journal_entries WHERE house_id = $1 AND params->>'admin_fill' = 'true'", [house.id]);
  const plan = planFill({
    slimes, chars, now, t: (k, p) => translate(lang, k, p), variants: (k) => translate(lang, `journal.${k}`)
  });
  for (const e of plan.entries) {
    await db.query(
      'INSERT INTO journal_entries (house_id, slime_id, type, params, created_at) VALUES ($1, $2, $3, $4, $5)',
      [house.id, e.slime_id, e.type, JSON.stringify(e.params), now]
    );
  }
  return { ok: true, entries: plan.entries.length, length: plan.length, slimes: slimes.length, short: plan.length < chars };
}

/**
 * Сводка игрока за последние hours часов — в очередь воркера (как плановая).
 * @returns {{ ok: true, text: string|null }}  text null — за период ничего не было
 */
async function digestNow(db, digest, userId, hours) {
  const text = await digest.sendDigest(db, userId, { periodMs: hours * 3600e3 });
  return { ok: true, text };
}

module.exports = { parseFillChars, parseDigestHours, planFill, fillJournal, digestNow, FILL, DIGEST_HOURS_ARG };
