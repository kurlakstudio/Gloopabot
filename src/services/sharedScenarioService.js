'use strict';

// Общие сценарии рода (GDD §3.5.10): сохранить сценарий слайма для рода и раздать копии слаймам.

const players = require('../repositories/players');
const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const behaviorSim = require('../sim/behavior');
const knowledgeService = require('./knowledgeService');
const { AfkError, wakeThink } = require('./afkService');
const { SHARED_SCENARIOS_MAX, SHARE_COST } = require('../constants/afk');

async function list(db, houseId) {
  const { rows } = await db.query('SELECT id, name, steps, refine FROM house_scenarios WHERE house_id = $1 ORDER BY id', [houseId]);
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

async function get(db, houseId, id) {
  const sc = (await list(db, houseId)).find((x) => x.id === Number(id));
  if (!sc) throw new AfkError('shared_gone');
  return sc;
}

/** Сохранить сценарий слайма для рода (в транзакции). Имя занято — только с replace. @returns {{ id, replaced }} */
async function save(db, slime, scenarioId, { replace = false } = {}) {
  await db.query('SELECT 1 FROM houses WHERE id = $1 FOR UPDATE', [slime.house_id]); // предел и имя — без гонок
  const sc = behaviorSim.normalizeBehavior(slime.behavior).scenarios.find((s) => s.id === scenarioId);
  if (!sc) throw new AfkError('not_found');
  if (!sc.steps.length) throw new AfkError('shared_empty');
  const all = await list(db, slime.house_id);
  const same = all.find((x) => x.name === sc.name);
  const doc = [JSON.stringify(sc.steps), JSON.stringify(sc.refine || {})];
  if (same) {
    if (!replace) throw new AfkError('shared_name', { name: sc.name });
    await db.query('UPDATE house_scenarios SET steps = $2, refine = $3 WHERE id = $1', [same.id, ...doc]);
    return { id: same.id, replaced: true };
  }
  if (all.length >= SHARED_SCENARIOS_MAX) throw new AfkError('shared_limit', { max: SHARED_SCENARIOS_MAX });
  const { rows: [row] } = await db.query('INSERT INTO house_scenarios (house_id, name, steps, refine) VALUES ($1, $2, $3, $4) RETURNING id', [slime.house_id, sc.name, ...doc]);
  return { id: Number(row.id), replaced: false };
}

async function remove(db, houseId, id) {
  await db.query('DELETE FROM house_scenarios WHERE id = $1 AND house_id = $2', [Number(id), houseId]);
}

/** Что будет, если дать сценарий слайму: { status: add | replace | limit | steps, max, missing }. */
function fit(slime, skills, bonus, shared) {
  const { scenarios } = behaviorSim.normalizeBehavior(slime.behavior);
  const limits = behaviorSim.behaviorLimits(skills, bonus);
  const missing = behaviorSim.missingMastery(shared, new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill)));
  if (shared.steps.length > limits.steps) return { status: 'steps', max: limits.steps, missing };
  if (scenarios.some((s) => s.name === shared.name)) return { status: 'replace', missing };
  if (scenarios.length >= limits.scenarios) return { status: 'limit', max: limits.scenarios, missing };
  return { status: 'add', missing };
}

const fits = (f) => f.status === 'add' || f.status === 'replace';

/** Кому подойдут сценарии list: Map id сценария → [{ slime, status, max, missing }] по слаймам рода. */
async function previewAll(db, houseId, scenarios) {
  const bonus = await knowledgeService.behaviorBonus(db, houseId);
  const slimes = [];
  for (const slime of await players.listSlimesOfHouse(db, houseId)) slimes.push({ slime, skills: await items.listSkills(db, slime.id) });
  return new Map(scenarios.map((sc) => [sc.id, slimes.map(({ slime, skills }) => ({ slime, ...fit(slime, skills, bonus, sc) }))]));
}

const preview = async (db, houseId, shared) => (await previewAll(db, houseId, [shared])).get(shared.id);

/**
 * Раздать копии выбранным слаймам рода (только в транзакции: никому не подошёл — ошибка вернёт монету).
 * Плата SHARE_COST — за раздачу, а не за слайма (GDD §4.2). @returns {{ applied, locked, skipped }} — числа
 */
async function apply(db, houseId, id, slimeIds, now = new Date()) {
  const shared = await get(db, houseId, id);
  if (!(await treasury.take(db, houseId, SHARE_COST.coin, SHARE_COST.amount))) throw new AfkError('shared_no_money', { n: SHARE_COST.amount });
  const bonus = await knowledgeService.behaviorBonus(db, houseId);
  const wanted = new Set(slimeIds.map(Number));
  const res = { applied: 0, locked: 0, skipped: 0 };
  for (const listed of await players.listSlimesOfHouse(db, houseId)) {
    if (!wanted.has(Number(listed.id))) continue;
    const slime = await players.getSlime(db, listed.id, { forUpdate: true });
    const f = fit(slime, await items.listSkills(db, slime.id), bonus, shared);
    if (!fits(f)) { res.skipped += 1; continue; }
    const behavior = behaviorSim.normalizeBehavior(slime.behavior);
    const at = behavior.scenarios.findIndex((s) => s.name === shared.name);
    const used = (x) => behavior.scenarios.some((s) => s.id === x);
    const base = `s${now.getTime().toString(36)}`;
    let scId = base;
    for (let i = 1; used(scId); i++) scId = `${base}${i}`;
    const copy = { id: scId, name: shared.name, enabled: !f.missing.length, steps: shared.steps, refine: shared.refine };
    const old = at >= 0 ? behavior.scenarios[at] : null;
    if (old) behavior.scenarios[at] = copy;
    else behavior.scenarios.push(copy);
    await players.setBehavior(db, slime.id, behavior);
    if (old && slime.afk_state?.scenario_id === old.id) await players.setAfkState(db, slime.id, null); // шёл старый — начать заново
    await wakeThink(db, slime, now);
    res.applied += 1;
    if (f.missing.length) res.locked += 1;
  }
  if (!res.applied) throw new AfkError('shared_none');
  return res;
}

module.exports = { list, get, save, remove, preview, previewAll, apply, fits };
