'use strict';

const needs = require('../sim/needs');
const { minutesToMs } = require('../sim/time');
const { FOOD } = require('../constants/needs');
const players = require('../repositories/players');
const { RECIPES } = require('../constants/recipes');
const coords = require('../sim/coords');
const { remainingSteps } = require('../sim/movement');

// Read-модель экрана «🟢 Слайм» (GDD §13.8, docs/tech/web-client.md §3.1): числа и ключи,
// без текста и кнопок. Из неё сайт рисует панель; бот перейдёт на неё на этапе 2.

/** Числа состояния — та же формула, что statusLine в src/handlers/screens.js. */
function statusOf(slime, now) {
  const sleeping = slime.activity?.type === 'sleep';
  const max = needs.maxStats(slime.food_slots, now);
  const stamina = needs.currentStamina({ stamina: slime.stamina, staminaAt: slime.stamina_at, max: max.stamina, now, sleeping });
  const hp = slime.state === 'dead' ? 0 : needs.currentHp({ hp: slime.hp, hpAt: slime.hp_at, max: max.hp, now, sickUntil: slime.sick_until, sleeping });
  return {
    hp: Math.round(hp), hpMax: Math.round(max.hp),
    stamina: Math.floor(stamina), staminaMax: Math.round(max.stamina),
    fatigue: Math.round(Number(slime.fatigue)), fatigueMax: 100,
    food: needs.activeSlots(slime.food_slots, now).length, foodMax: FOOD.slots,
    exhausted: needs.isExhausted(slime.fatigue)
  };
}

// Ключ локали строки занятия и её параметры — те же, что в activityText бота
// (src/handlers/screens.js). Параметр { key } клиент переводит сам; {{left}} / {{next}} — таймер клиента.
const ref = (key) => ({ key });
const TEXT = {
  gather: (a) => ['slime.gathering', { resource: ref(`item.${a.resource}`) }],
  craft: (a) => [RECIPES[a.recipe]?.skill === 'cooking' ? 'slime.crafting' : 'slime.making', { item: ref(`item.${RECIPES[a.recipe]?.output || a.recipe}`) }],
  sleep: (a) => [a.shelter ? 'slime.sleeping_shelter' : 'slime.sleeping_rough', {}],
  siege: () => ['slime.siege', {}],
  city: (a) => [`slime.city_${a.role}`, {}],
  shift: (a) => ['slime.shift', { post: ref(`job.post_${a.post}`), round: a.round + 1, rounds: a.rounds }],
  research: (a) => ['slime.research', { knowledge: ref(`science.k_${a.target}`) }],
  pvp: (a) => ['slime.pvp', { them: a.opponent }],
  banditry: (a) => ['slime.banditry', { kind: ref(`building.${a.kind}`) }],
  book: (a) => [`slime.book_${a.op}`, { skill: ref(`skill.${a.skill}`) }],
  farm: (a) => ['slime.farming', { op: ref(`farm.op_${a.op}`) }],
  build: (a) => ['slime.building', { kind: ref(`building.${a.kind}`) }],
  repair: (a) => ['slime.repairing', { item: ref(`item.${a.typeKey}`) }],
  hunt_search: () => ['slime.hunt_search', {}],
  fight: (a) => ['slime.fighting', { monster: ref(`monster.${a.monster}`) }],
  dead: () => ['slime.dead', {}],
  move: (a) => (a.dir ? ['slime.moving_step', { dir: ref(`dir.${a.dir}`) }] : ['slime.moving_cell', { ...coords.params(a.target), steps: Array.isArray(a.path) ? remainingSteps(a) : null }])
};

/**
 * Текущее занятие: вид, начало, длительность, конец таймера (ends_at), цель, ключ строки и её
 * параметры. null — стоит без дела.
 */
function activityOf(act) {
  if (!act) return null;
  const [textKey, params] = (TEXT[act.type] || (() => [`slime.${act.type}`, {}]))(act);
  const out = { type: act.type, started_at: act.started_at || null, minutes: act.minutes ?? null, ends_at: null, target: null, textKey, params };
  if (act.started_at && act.minutes != null) {
    out.ends_at = new Date(new Date(act.started_at).getTime() + minutesToMs(act.minutes)).toISOString();
  }
  if (act.type === 'move') { out.target = act.target || null; out.next_at = act.next_at || null; }
  else if (act.type === 'dead') out.ends_at = act.revive_at || null;
  else if (act.type === 'shift') out.ends_at = new Date(new Date(act.started_at).getTime() + minutesToMs(act.minutes) * (act.rounds - act.round)).toISOString();
  else out.target = act.resource ?? act.recipe ?? act.kind ?? act.post ?? act.monster ?? act.skill ?? act.target ?? null;
  return out;
}

function brief(slime, now) {
  return { id: slime.id, name: slime.name, emoji: slime.emoji || null, state: slime.state, afk: Boolean(slime.afk), activityType: slime.activity?.type || null, ...pickStatus(slime, now) };
}

function pickStatus(slime, now) {
  const s = statusOf(slime, now);
  return { hp: s.hp, hpMax: s.hpMax };
}

/**
 * Экран слайма для игрока user. slimeId — выбранный слайм рода; чужой или несуществующий → null.
 * @returns {Promise<null | { slime, slimes, selectedSlimeId, now }>}
 */
async function slimeView(db, { user, house }, slimeId, now = new Date()) {
  const slimes = await players.listSlimesOfHouse(db, house.id);
  const slime = slimes.find((s) => s.id === Number(slimeId)) || slimes.find((s) => s.id === user.selected_slime_id) || slimes[0];
  if (!slime) return null;
  return {
    now: now.toISOString(),
    selectedSlimeId: user.selected_slime_id,
    slime: {
      id: slime.id, name: slime.name, emoji: slime.emoji || null, state: slime.state,
      q: slime.q, r: slime.r, afk: Boolean(slime.afk), autoplay: Boolean(slime.autoplay_since),
      temperament: slime.temperament || null,
      status: statusOf(slime, now),
      activity: activityOf(slime.activity)
    },
    slimes: slimes.map((s) => brief(s, now))
  };
}

module.exports = { slimeView, statusOf, activityOf };
