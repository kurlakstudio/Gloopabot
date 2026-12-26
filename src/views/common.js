'use strict';

// Общее для read-моделей экранов (GDD §13.8, docs/tech/web-client.md §3.1): выбор слайма рода,
// доступность возможностей по пути новичка, ядро слайма (числа и ключи без текста).

const players = require('../repositories/players');
const tutorialSim = require('../sim/tutorial');
const needs = require('../sim/needs');
const { minutesToMs } = require('../sim/time');
const { FOOD } = require('../constants/needs');
const { RECIPES } = require('../constants/recipes');
const { slowKeys } = require('../sim/gathering');
const coords = require('../sim/coords');
const bellSim = require('../sim/bell');
const { remainingSteps } = require('../sim/movement');

/**
 * Слайм рода для экрана: slimeId — выбранный на экране, иначе выбранный в боте, иначе первый.
 * Чужой или несуществующий id — свой слайм; рода без слаймов — null.
 */
async function resolveSlime(db, { user, house }, slimeId) {
  const slimes = await players.listSlimesOfHouse(db, house.id);
  const slime = slimes.find((s) => s.id === Number(slimeId)) || slimes.find((s) => s.id === user.selected_slime_id) || slimes[0] || null;
  return { slime, slimes };
}

/** Проверка возможности по пути новичка игрока (sim/tutorial.js). Бот подставляет свою — can(ctx, f). */
function unlockedFor(user) {
  const t = tutorialSim.normalize(user?.tutorial);
  return (feature) => tutorialSim.unlocked(t, feature);
}

/** Текущий шаг пути новичка для экрана: { step, n, total } или null, когда путь пройден. */
function tutorialOf(user) {
  const t = tutorialSim.normalize(user?.tutorial);
  if (tutorialSim.isDone(t)) return null;
  const step = tutorialSim.currentStep(t);
  return { step, n: tutorialSim.stepNumber(step), total: tutorialSim.STEPS.length };
}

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
/** Где спит: рабочее место (GDD §3.14.8), убежище или где придётся. */
const sleepKey = (a) => (a.work ? 'slime.sleeping_work' : a.shelter ? 'slime.sleeping_shelter' : 'slime.sleeping_rough');
const TEXT = {
  gather: (a) => ['slime.gathering', { resource: ref(`item.${a.resource}`) }],
  craft: (a) => [RECIPES[a.recipe]?.skill === 'cooking' ? 'slime.crafting' : 'slime.making', { item: ref(`item.${RECIPES[a.recipe]?.output || a.recipe}`) }],
  sleep: (a) => [sleepKey(a), {}],
  siege: () => ['slime.siege', {}],
  road: (a) => [`slime.road_${a.op}`, { dir: ref(`dir.${a.dir}`) }],
  city: (a) => [`slime.city_${a.role}`, {}],
  shift: (a) => ['slime.shift', { post: ref(`job.post_${a.post}`), round: a.round + 1, rounds: a.rounds }],
  research: (a) => ['slime.research', { knowledge: ref(`science.k_${a.target}`) }],
  pvp: (a) => ['slime.pvp', { them: a.opponent }],
  banditry: (a) => ['slime.banditry', { kind: ref(`building.${a.kind}`) }],
  book: (a) => [`slime.book_${a.op}`, { skill: ref(`skill.${a.skill}`) }],
  farm: (a) => ['slime.farming', { op: ref(`farm.op_${a.op}`), kind: ref(`building.${a.kind || 'farm'}`) }],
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
  const slow = act.type === 'gather' ? slowKeys(act.resource, act.slow) : [];
  const out = { ...(slow.length ? { slow } : {}), type: act.type, started_at: act.started_at || null, minutes: act.minutes ?? null, ends_at: null, target: null, textKey, params };
  if (act.started_at && act.minutes != null) {
    out.ends_at = new Date(new Date(act.started_at).getTime() + minutesToMs(act.minutes)).toISOString();
  }
  if (act.type === 'move') { out.target = act.target || null; out.next_at = act.next_at || null; }
  else if (act.type === 'dead') out.ends_at = act.revive_at || null;
  else if (act.type === 'shift') out.ends_at = new Date(new Date(act.started_at).getTime() + minutesToMs(act.minutes) * (act.rounds - act.round)).toISOString();
  else out.target = act.resource ?? act.recipe ?? act.kind ?? act.post ?? act.monster ?? act.skill ?? act.target ?? null;
  return out;
}

/** Зов колокола (GDD §3.5.11): куда идёт или до когда ждёт; не звали — null. */
function bellOf(slime, now) {
  const c = bellSim.callOf(slime, now);
  return c ? { xy: coords.display(c.q, c.r), waitUntil: c.waitUntil ? c.waitUntil.toISOString() : null } : null;
}

/** Ядро слайма на любом экране: кто, где, состояние числами, занятие. */
function slimeCore(slime, now) {
  return {
    id: slime.id, name: slime.name, emoji: slime.emoji || null, state: slime.state,
    q: slime.q, r: slime.r, xy: coords.display(slime.q, slime.r), afk: Boolean(slime.afk), autoplay: Boolean(slime.autoplay_since && !slime.hold), hold: Boolean(slime.hold), bell: bellOf(slime, now),
    temperament: slime.temperament || null,
    status: statusOf(slime, now),
    activity: activityOf(slime.activity)
  };
}

/** Можно ли остановить занятие кнопкой «Стоп» (бой, ПК и гибель — нельзя; путь — тоже «Стоп»). */
function stoppable(slime) {
  return Boolean(slime.activity) && !['fight', 'pvp', 'dead'].includes(slime.activity.type);
}

/** Свободен ли слайм для нового дела: жив, не занят (путь прерывается самим делом). */
function freeForWork(slime) {
  return slime.state !== 'dead' && (!slime.activity || slime.activity.type === 'move');
}

/** Блоки списка построек на сайте, по порядку: земля, добывающие, перерабатывающие, фермерские (GDD §3.9.4, §3.9.9, §3.9.11), прочие. */
const BUILDING_GROUPS = Object.freeze(['land', 'extract', 'process', 'farm', 'building']);

function buildingGroup(def) {
  if (def.claims || def.claimless) return 'land';
  return def.extract ? 'extract' : def.process ? 'process' : def.yard ? 'farm' : 'building';
}

module.exports = { BUILDING_GROUPS, buildingGroup, statusOf, activityOf, resolveSlime, unlockedFor, tutorialOf, slimeCore, stoppable, freeForWork };
