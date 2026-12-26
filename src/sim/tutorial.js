'use strict';

// Путь новичка (GDD §9.2) и поэтапное открытие интерфейса (§9.4): чистые правила, без БД.
// Состояние — users.tutorial: { steps: { <шаг>: ISO }, skipped: ISO|null, hints: { autoplay: ISO } }.

/** Шаги пути по порядку (ключи — для локалей tutorial.*_<шаг> и журнала). */
const STEPS = Object.freeze(['name', 'gather', 'eat', 'master', 'scenario', 'inspiration', 'afk', 'digest']);

/** Путь пройден — всё открыто. */
const DONE = 'done';

/**
 * С какого шага пути видна возможность: шаг, на котором стоит игрок (первый незакрытый).
 * Нет в списке — видно всегда (безопасность слайма: «Стоп», бой, кнопки уведомлений).
 */
const UNLOCK = Object.freeze({
  // Нижнее меню: 🟢 🔨 🎒 — с рождения.
  'menu.map': 'eat', 'menu.afk': 'scenario',
  // 🟢 Слайм
  skills: 'eat', goto: 'eat', inspiration: 'inspiration', digest: 'digest', notify: 'digest',
  slimes: DONE, books: DONE, quests: DONE, realm: DONE, holdings: DONE, auction: DONE, party: DONE, waypoints: DONE,
  // 🗺 Карта
  map_move: 'eat', forecast: DONE, biome: DONE, trade: DONE, market: DONE, quest_board: DONE, siege: DONE,
  // 🔨 Дела
  // Ремесло — вместе с шагом «Съешь»: злаки, грибы и рыбу едят только приготовленными (2026-12-14).
  cook: 'eat', hunt: DONE, pvp: DONE, bosses: DONE, land: DONE, build_foreign: DONE, shift: DONE, hold: DONE,
  // 🎒 Вещи
  drop: 'master', equip: DONE, repair: DONE, gear: DONE, storage: DONE,
  // 🧠 АФК
  scenarios: 'scenario', afk_on: 'afk', reactions: DONE, scenario_extras: DONE
});

/**
 * Callback-данные → возможность (для защиты от кнопок в старых сообщениях). Порядок важен:
 * первое совпадение. Что не перечислено — открыто всегда.
 */
const CALLBACKS = Object.freeze([
  [/^m:map$/, 'menu.map'], [/^m:afk$/, 'menu.afk'],
  [/^a:skills$/, 'skills'], [/^s:goto/, 'goto'], [/^s:mv:/, 'map_move'],
  [/^i:/, 'inspiration'], [/^n:digest$/, 'digest'], [/^n:acc/, null], [/^n:/, 'notify'],
  [/^s:hold$/, 'hold'], [/^s:log/, 'digest'], [/^(bl|hc):/, 'slimes'], [/^h:(hs|nm|nmx|ev)\b/, 'holdings'], [/^s:(list|sel|new|sum)/, 'slimes'], [/^bk:/, 'books'], [/^qb:my/, 'quests'], [/^qb:/, 'quest_board'],
  [/^rl:/, 'realm'], [/^ho:/, 'holdings'], [/^au:/, 'auction'], [/^pt:/, 'party'], [/^s:wp/, 'waypoints'],
  [/^w:fc/, 'forecast'], [/^bm:/, 'biome'], [/^t:/, 'trade'], [/^mk:/, 'market'], [/^wr:/, 'siege'],
  [/^a:cook/, 'cook'], [/^a:hunt/, 'hunt'], [/^p:(list|a:)/, 'pvp'], [/^r:\d/, 'bosses'], [/^l:/, 'land'], [/^rd:/, 'land'], [/^j:/, 'shift'],
  [/^a:dr/, 'drop'], [/^a:(eq|uqa)/, 'equip'], [/^a:rp/, 'repair'], [/^a:gear/, 'gear'], [/^h:dm/, 'land'], [/^h:st/, 'storage'],
  [/^k:on$/, 'afk_on'], [/^k:r/, 'reactions'], [/^k:(sea|stk|hp):/, 'scenario_extras'], [/^k:/, 'menu.afk']
]);

function normalize(tutorial) {
  const t = tutorial && typeof tutorial === 'object' ? tutorial : {};
  return { steps: { ...(t.steps || {}) }, skipped: t.skipped || null, hints: { ...(t.hints || {}) }, legacy: Boolean(t.legacy) };
}

function isDone(tutorial) {
  const t = normalize(tutorial);
  return Boolean(t.skipped) || STEPS.every((s) => t.steps[s]);
}

/** Первый незакрытый шаг или DONE. Имя — необязательный шаг: закрывается любым следующим. */
function currentStep(tutorial) {
  if (isDone(tutorial)) return DONE;
  const t = normalize(tutorial);
  return STEPS.find((s) => !t.steps[s]) || DONE;
}

/** Номер текущего шага (1-based) для строки «Шаг n из N». */
function stepNumber(step) {
  return STEPS.indexOf(step) + 1;
}

function stepIndex(step) {
  return step === DONE ? STEPS.length : STEPS.indexOf(step);
}

/** Открыта ли возможность на этом пути. Неизвестная — открыта. */
function unlocked(tutorial, feature) {
  const from = UNLOCK[feature];
  if (from === undefined) return true;
  return stepIndex(currentStep(tutorial)) >= stepIndex(from);
}

/** Возможность, которую защищают callback-данные, или null. */
function featureOfCallback(data) {
  for (const [re, feature] of CALLBACKS) if (re.test(String(data || ''))) return feature;
  return null;
}

/** Разделы нижнего меню, видимые на этом пути. */
function visibleSections(tutorial, order) {
  return order.filter((s) => unlocked(tutorial, `menu.${s}`));
}

/**
 * Закрыть шаг. @returns { tutorial, changed, finished, next } — changed=false, если шаг уже закрыт
 * или путь пройден/пропущен.
 */
function complete(tutorial, step, now) {
  const t = normalize(tutorial);
  if (!STEPS.includes(step) || isDone(t) || t.steps[step]) return { tutorial: t, changed: false, finished: false, next: currentStep(t) };
  const iso = now.toISOString();
  t.steps[step] = iso;
  if (!t.steps.name) t.steps.name = iso; // имя — необязательно
  const finished = isDone(t);
  return { tutorial: t, changed: true, finished, next: currentStep(t) };
}

function skip(tutorial, now) {
  const t = normalize(tutorial);
  if (isDone(t)) return { tutorial: t, changed: false };
  t.skipped = now.toISOString();
  return { tutorial: t, changed: true };
}

/** Возможности, которые открывает переход на шаг `step` (для реплики «теперь появилось…»). */
function opensAt(step) {
  return Object.keys(UNLOCK).filter((f) => UNLOCK[f] === step);
}

module.exports = { STEPS, DONE, UNLOCK, normalize, isDone, currentStep, stepNumber, unlocked, featureOfCallback, visibleSections, complete, skip, opensAt };
