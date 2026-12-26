'use strict';

// Двор фермерских построек (GDD §3.9.11): хранение состояния (buildings.state.yard), выбор хозяина,
// начало после стройки и починки, бегство стада при запустении. Правила — sim/husbandry.js.

const land = require('../repositories/land');
const sim = require('../sim/husbandry');
const { ANIMALS, HERD, HUSBANDRY, OPS } = require('../constants/husbandry');

const HOUR = 60 * 60 * 1000;

const patch = (db, id, data) => db.query("UPDATE buildings SET state = COALESCE(state, '{}'::jsonb) || $2::jsonb WHERE id = $1", [id, JSON.stringify(data)]);

/** Сохранить двор. */
const save = (db, id, yard) => patch(db, id, { yard });

/** Постройка заработала (построена или запустение снято): пустое поле или первые животные. */
async function begin(db, b, now) {
  if (sim.yardDef(b.kind)) await save(db, b.id, sim.fresh(b, now));
}

/** Запустение: посев гибнет, стадо разбегается; выбор хозяина остаётся. @returns {string|null} ключ строки сообщения */
async function flee(db, b) {
  if (!sim.yardDef(b.kind)) return null;
  await db.query("UPDATE buildings SET state = COALESCE(state, '{}'::jsonb) - 'yard' WHERE id = $1", [b.id]);
  return sim.animalOf(b) ? 'yard.lost_herd' : 'yard.lost_crop';
}

async function ownHerd(db, slime, buildingId) {
  const { HouseError } = require('./houseService');
  const b = await land.getBuilding(db, buildingId, { forUpdate: true });
  if (!b || Number(b.house_id) !== Number(slime.house_id) || !sim.animalOf(b) || !['active', 'neglected'].includes(b.status)) throw new HouseError('no_access');
  return b;
}

/** Кого разводить на пастбище — издалека; прежнее стадо уходит, новое начинается с первых животных. */
async function setAnimal(db, slime, buildingId, animal, now) {
  const { HouseError } = require('./houseService');
  const b = await ownHerd(db, slime, buildingId);
  if (!sim.yardDef(b.kind).animals.includes(animal)) throw new HouseError('no_access');
  if (animal === sim.animalOf(b)) return animal;
  const state = { ...(b.state || {}), animal };
  await patch(db, b.id, { animal, keep: null, ...(b.status === 'active' ? { yard: sim.fresh({ ...b, state }, now) } : {}) });
  return animal;
}

/** Сколько голов оставлять (от пары до предела без одной). */
async function setKeep(db, slime, buildingId, keep) {
  const { HouseError } = require('./houseService');
  const b = await ownHerd(db, slime, buildingId);
  if (!Number.isInteger(keep) || keep < HERD.minHeads || keep > ANIMALS[sim.animalOf(b)].max - 1) throw new HouseError('no_access');
  await patch(db, b.id, { keep });
  return keep;
}

/** Грабили недавно — ещё нельзя (GDD §6.3.2). */
const robbedRecently = (b, now) => Boolean(sim.yardDef(b.kind) && b.state?.robbed_at)
  && now.getTime() - new Date(b.state.robbed_at).getTime() < HUSBANDRY.robCooldownHours * HOUR;

/** Двор для карточки в боте и на сайте; не фермерская или стройка — null. */
function model(b, now) {
  const def = sim.yardDef(b.kind);
  if (!def || b.status === 'site') return null;
  const animal = sim.animalOf(b);
  const yard = sim.yardOf(b, now);
  const ops = (animal ? OPS.herd : OPS.field).filter((op) => !sim.refusal(b, yard, op, now) && !(op === 'collect' && !ANIMALS[animal].goods));
  return {
    lines: sim.describe(b, now), ops, animal,
    choices: (def.animals || []).filter((a) => a !== animal),
    keep: animal ? { value: sim.keepOf(b), min: HERD.minHeads, max: ANIMALS[animal].max - 1 } : null
  };
}

module.exports = { save, begin, flee, setAnimal, setKeep, robbedRecently, model };
