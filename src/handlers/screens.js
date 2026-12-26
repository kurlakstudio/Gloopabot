'use strict';

// Экраны пяти разделов главного меню (техдизайн слоя 3, §13): 🟢 Слайм, 🗺 Карта, 🔨 Дела,
// 🎒 Вещи, 🧠 АФК. Каждый — текст + своё инлайн-подменю. Чистая сборка: данные из репозиториев.

const coords = require('../sim/coords');
const realm = require('../repositories/realm');
const { RUINS } = require('../constants/ruins');
const { GAME } = require('../constants/world');
const { describeNeighbourhood, bearing, reserveText, reserveLow } = require('./map-describe');
const { lastDoneLines } = require('./diary-view');
const { InlineKeyboard } = require('grammy');
const { stackName, qualityMark, poisonEffect, gearBonus, durText, sortedItems, filterRow, slowText } = require('./item-view');
const { filterCategories } = require('../sim/itemOrder');
const players = require('../repositories/players');
const { withRelations } = require('../repositories/relations');
const { DOTS } = require('../sim/relation');
const pvpSim = require('../sim/pvp');
const world = require('../repositories/world');
const items = require('../repositories/items');
const needs = require('../sim/needs');
const { remainingSteps } = require('../sim/movement');
const { minutesToMs } = require('../sim/time');
const { escapeHtml } = require('../utils/html');
const { FOOD, FOOD_POISON, POISON_BY_KEY } = require('../constants/needs');
const { BUILDINGS } = require('../constants/buildings');
const buildingSim = require('../sim/building');
const { RECIPES, OVERLOAD } = require('../constants/recipes');
const { GATHERABLES } = require('../constants/gathering');
const { stepText, inspirationText, scenarioMark, leftText } = require('./afk-view');
const worldSim = require('../sim/world');
const reserves = require('../repositories/reserves');
const land = require('../repositories/land');
const { ownerLine, whose } = require('./land-view');
const { bookLine } = require('./book-view');
const houseService = require('../services/houseService');
const warService = require('../services/warService');
const jobService = require('../services/jobService');
const { JOBS } = require('../constants/jobs');
const tutorialSim = require('../sim/tutorial');
const { MASTERY_SUCCESSES } = require('../constants/skills');
const { SWITCHER_MAX } = require('../constants/slimes');
const { statusOf } = require('../views/common');
const { workModel, shelterOf } = require('../views/workView');
const { arrowsOf } = require('../views/mapView');
const { afkModel } = require('../views/afkView');
const decreeService = require('../services/decreeService');
const bellSim = require('../sim/bell');
const { decreeLine } = require('./decree-view');
const { itemsModel } = require('../views/itemsView');

/** Открыта ли возможность на пути новичка (GDD §9.4); без ctx.unlocked (тесты, воркер) — открыто. */
function can(ctx, feature) {
  return !ctx.unlocked || ctx.unlocked(feature);
}

/**
 * Строка пути новичка на 🟢 Слайм (GDD §9.2): «🪄 Шаг n из 8 · что сделать», на шаге освоения —
 * сколько удач уже есть. Путь пройден — null.
 */
function tutorialLine(ctx, skills) {
  if (!ctx.tutorial || tutorialSim.isDone(ctx.tutorial)) return null;
  const step = tutorialSim.currentStep(ctx.tutorial);
  let progress = '';
  if (step === 'master' && skills?.length) {
    const best = skills.reduce((a, s) => (Number(s.manual_successes) > Number(a?.manual_successes ?? -1) ? s : a), null);
    if (best) progress = ' ' + ctx.t('tutorial.progress', { n: best.manual_successes, total: MASTERY_SUCCESSES, skill: ctx.t(`skill.${best.skill}`) });
  }
  return { step, text: ctx.t('tutorial.line', { n: tutorialSim.stepNumber(step), total: tutorialSim.STEPS.length, step: ctx.t(`tutorial.hint_${step}`) }) + progress };
}

/** Кнопки строки пути: к экрану шага и «⏭ Пропустить». */
function tutorialButtons(kb, ctx, tl, section) {
  if (!tl) return;
  const data = require('../services/tutorialService').STEP_BUTTON[tl.step];
  if (data && data !== `m:${section}`) kb.text(ctx.t(`tutorial.btn_${tl.step}`), data);
  kb.text(ctx.t('tutorial.btn_skip'), 'tu:skip').row();
}

const ARROWS = { nw: '↖️', ne: '↗️', w: '⬅️', e: '➡️', sw: '↙️', se: '↘️' };

/** «м:сс» из миллисекунд. */
function msText(ms) {
  const sec = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/**
 * Подпись стрелки по данным read-модели карты (views/mapView.arrowsOf): куда ведёт (ландшафт
 * соседней клетки) и сколько идти — с учётом сезона (разлив), погоды и перегруза. Непроходимо
 * или край карты — 🚫.
 */
function arrowLabel(ctx, a) {
  const head = ctx.accessible ? `${ARROWS[a.dir]} ${ctx.t(`a11y.dirn_${a.dir}`)}:` : ARROWS[a.dir];
  if (!a.passable) {
    const what = a.terrain ? ` ${ctx.t(`terrain.${a.terrain}`)}` : '';
    return ctx.accessible ? `${head} 🚫 ${ctx.t('a11y.no_way')}${what}` : `${head} 🚫${what}`;
  }
  const flood = a.flooded ? (ctx.accessible ? ` 🌊 ${ctx.t('a11y.flooded')}` : '🌊') : '';
  return `${head} ${ctx.t(`terrain.${a.terrain}`)}${flood} ${msText(a.stepMs)}`;
}

function pick(lang, ru, en) {
  return lang === 'en' ? (en || ru) : (ru || en);
}

function fmt1(n) {
  return Math.round(n * 10) / 10;
}

/** «м:сс», с часа — «ч:мм:сс» (сон 5 ч — «4:59:49», а не «299:49»). */
function clockText(sec) {
  const s = Math.max(0, Math.round(sec));
  const ss = String(s % 60).padStart(2, '0');
  if (s < 3600) return `${Math.floor(s / 60)}:${ss}`;
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${ss}`;
}

/** «м:сс» (с часа — «ч:мм:сс») до момента iso. */
function untilText(iso, now = new Date()) {
  return clockText((new Date(iso).getTime() - now.getTime()) / 1000);
}

/** Сколько реального времени осталось до конца таймерного занятия, «м:сс» или «ч:мм:сс». */
function remainingText(activity, now = new Date()) {
  return untilText(new Date(new Date(activity.started_at).getTime() + minutesToMs(activity.minutes)), now);
}

/**
 * Постройки на клетке слайма и чьи они (кварталы ратуши, шалаш, стройки — тоже) — строкой
 * «🏠 Здесь: Усадьба (твой род), Шалаш — стройка (Чужаки)»; на пустой клетке — null.
 */
async function buildingsHereLine(db, ctx, slime) {
  const here = (await land.buildingsAt(db, slime.q, slime.r)).filter((b) => b.status !== 'abandoned');
  if (!here.length) return null;
  const labels = new Map();
  const parts = [];
  for (const b of here) {
    if (!labels.has(b.house_id)) {
      labels.set(b.house_id, b.house_id === slime.house_id ? ctx.t('slimes.house_own') : escapeHtml(await realm.houseLabel(db, b.house_id, ctx.lang)));
    }
    const site = b.status === 'site' ? ` ${ctx.t('slimes.building_site')}` : '';
    parts.push(`${ctx.t(`building.${b.kind}`)}${site} (${labels.get(b.house_id)})`);
  }
  return ctx.t('slimes.buildings_here', { list: parts.join(', ') }).trim();
}

/** Значок отметки состояния в переключателе (GDD §8.6 п. 4); слова для незрячих — slimes.switch_<состояние>. */
const SWITCHER_MARKS = { trouble: '⚠️', sleep: '💤', shift: '💼', decree: '📜', afk: '🧠', autoplay: '🌀', move: '🚶', idle: '😌', hold: '⚓' };

/**
 * Отметка в кнопке переключателя — через разделитель «·», чтобы значок слайма не сливался с его
 * состоянием (GDD §8.6 п. 4; пожелание игрока 2026-12-15): «🪵·🧠». Нет состояния — пусто: «🪵».
 */
function switcherMark(state) {
  return state ? `·${SWITCHER_MARKS[state]}` : '';
}

/**
 * Состояние слайма для переключателя (GDD §8.6 п. 4) — одна отметка по важности: в беде (гибель,
 * бой, здоровье < 30 %), иначе спит, иначе на смене (руками, в АФК или самоиграйке, 2026-12-16), иначе занят по указу (GDD §3.15.4), иначе в АФК (занят — afk, стоит без занятия — idle), иначе в
 * самоиграйке, иначе в пути (переход руками игрока, 2026-12-15), иначе без дела (нет занятия);
 * прочие дела руками игрока — null.
 */
function switcherState(s, now = new Date()) {
  const max = needs.maxStats(s.food_slots, now);
  const hp = s.state === 'dead' ? 0 : needs.currentHp({ hp: s.hp, hpAt: s.hp_at, max: max.hp, now, sickUntil: s.sick_until });
  if (s.state === 'dead' || ['fight', 'pvp'].includes(s.activity?.type) || hp / max.hp < 0.3) return 'trouble';
  if (s.activity?.type === 'sleep') return 'sleep';
  if (s.activity?.type === 'shift') return 'shift';
  if (s.hold) return 'hold'; // стоит здесь (GDD §3.5.9)
  if (s.activity && decreeService.busyByDecree(s)) return 'decree'; // занят по указу (GDD §3.15.4)
  if (s.afk) return s.activity ? 'afk' : 'idle';
  if (s.autoplay_since) return 'autoplay';
  if (s.activity?.type === 'move') return 'move';
  if (!s.activity) return 'idle';
  return null;
}

/**
 * Переключатель слаймов (GDD §8.6): верхний ряд — значки всех слаймов рода, текущий отмечен «▸»,
 * после значка через «·» — отметка состояния (⚠️ в беде, 💤 спит, 💼 на смене, ⚓ стоит здесь, 📜 по указу, 🧠 в АФК, 🌀 самоиграйка, 🚶 в пути, 😌 без дела). Нажатие — тот же раздел у
 * другого слайма (кнопка с меткой «@id»). Один слайм — ряда нет. section — раздел меню или
 * callback экрана внутри раздела («a:gear», «h:st:7»); only — id слаймов, которым экран доступен.
 */
async function slimeSwitcher(db, kb, ctx, slime, section, now = new Date(), only = null) {
  const target = section.includes(':') ? section : `m:${section}`;
  const all = (await players.listSlimesOfHouse(db, slime.house_id)).filter((s) => !only || only.includes(Number(s.id)));
  if (all.length < 2) return;
  // Все слаймы рода (предел 20, GDD §3.1, §8.3). Если предел поднимут выше SWITCHER_MAX — окно
  // вокруг выбранного, остальные через «🔁 ещё N»: у Telegram не больше 100 кнопок в сообщении.
  const idx = Math.max(0, all.findIndex((s) => s.id === slime.id));
  const start = Math.min(Math.max(0, idx - Math.floor(SWITCHER_MAX / 2)), Math.max(0, all.length - SWITCHER_MAX));
  const shown = all.slice(start, start + SWITCHER_MAX);
  shown.forEach((s, i) => {
    const state = switcherState(s, now);
    // Режим для незрячих (GDD §8.4): имя и слова вместо одних значков, по одному в ряд.
    const label = ctx.accessible
      ? `${s.emoji ? `${s.emoji} ` : ''}${s.name}${s.id === slime.id ? ` — ${ctx.t('slimes.switch_current')}` : ''}${state ? ` — ${ctx.t(`slimes.switch_${state}`)}` : ''}`
      : `${s.id === slime.id ? '▸' : ''}${s.emoji || [...s.name].slice(0, 3).join('')}${switcherMark(state)}`;
    // Выбранный — зелёной кнопкой (Bot API 9.4, style: success); старые клиенты покажут без цвета.
    if (s.id === slime.id) kb.add({ text: label, callback_data: `${target}@${s.id}`, style: 'success' });
    else kb.text(label, `${target}@${s.id}`);
    if (ctx.accessible || i % 5 === 4 || i === shown.length - 1) kb.row(); // ряд переключателя закрыт — дальше кнопки раздела
  });
  if (shown.length < all.length) kb.text(ctx.t('slimes.btn_more', { n: all.length - shown.length }), 's:list').row();
}

/** Характер слайма и самоиграйка (GDD §3.5.7): «🎭 Характер: 🍽 Обжора · 🌀 самоиграйка уже 2 ч». */
function temperamentLine(ctx, slime, now = new Date()) {
  const base = ctx.t('slime.temperament', { t: ctx.t(`temperament.${slime.temperament || 'glutton'}`) });
  const call = bellSim.callOf(slime, now); // зов колокола (GDD §3.5.11)
  if (call) return `${base}\n${call.waitUntil ? ctx.t('bell.line_wait', { left: untilText(call.waitUntil, now) }) : ctx.t('bell.line_go', coords.params(call))}`;
  if (slime.hold) return `${base}\n${ctx.t('slime.hold_line')}`; // «⚓ Стоять здесь» (GDD §3.5.9)
  return slime.autoplay_since ? `${base} · ${ctx.t('slime.autoplay_on', { left: leftText(ctx.t, now, new Date(slime.autoplay_since)) })}` : base;
}

/** Строка состояния: здоровье, выносливость, усталость, слоты еды — числа из read-модели (views/common). */
function statusLine(ctx, slime, now = new Date()) {
  const s = statusOf(slime, now);
  return ctx.t('slime.status', { hp: s.hp, hpMax: s.hpMax, stamina: s.stamina, staminaMax: s.staminaMax, fatigue: s.fatigue, food: s.food, foodMax: s.foodMax });
}

/** Строка пути: шаг стрелкой — направление; внутри своей территории — клетка; иначе — её имя. */
async function movingLine(db, ctx, slime, cell) {
  const act = slime.activity;
  const next = act.next_at ? untilText(act.next_at) : '—';
  if (act.dir) return ctx.t('slime.moving_step', { dir: ctx.t(`dir.${act.dir}`), next });
  const targetCell = await world.getCellInfo(db, act.target.q, act.target.r);
  const steps = remainingSteps(act);
  if (targetCell?.territory_id === cell.territory_id) {
    return ctx.t('slime.moving_cell', { ...coords.params(act.target), steps, next });
  }
  return ctx.t('slime.moving', {
    target: escapeHtml(pick(ctx.lang, targetCell?.territory_ru, targetCell?.territory_en)), steps, next
  });
}

/**
 * Что слайм делает сейчас. Занят (дело, переход, бой) — строка выделена рамкой и жирным, чтобы
 * её было видно сразу; стоит без дела — обычной строкой.
 */
async function activityLine(db, ctx, slime, cell) {
  const raw = await activityText(db, ctx, slime, cell);
  // АФК включён — метка перед занятием (GDD §8.2, пожелание игрока 2026-12-12).
  const text = slime.afk ? ctx.t('slime.afk_mark', { activity: raw }) : raw;
  if (!slime.activity) return text;
  const busy = `<blockquote><b>${text}</b></blockquote>`;
  // Самоиграйка (GDD §3.5.7): занятие выбрал характер — подсказка, как вернуть слайма себе.
  return slime.autoplay_since && !slime.afk && !slime.hold ? `${busy}\n${ctx.t('slime.autoplay_hint')}` : busy;
}

async function activityText(db, ctx, slime, cell) {
  const act = slime.activity;
  if (act?.type === 'move') return movingLine(db, ctx, slime, cell);
  if (act?.type === 'gather') {
    const why = slowText(ctx.t, act.resource, act.slow); // почему дольше обычного (GDD §3.6.1)
    return ctx.t('slime.gathering', { resource: ctx.t(`item.${act.resource}`), left: remainingText(act) }) + (why ? `\n${ctx.t('gather.slow_doing', { why })}` : '');
  }
  if (act?.type === 'craft') {
    const cooking = RECIPES[act.recipe]?.skill === 'cooking';
    return ctx.t(cooking ? 'slime.crafting' : 'slime.making', { item: ctx.t(`item.${RECIPES[act.recipe]?.output || act.recipe}`), left: remainingText(act) });
  }
  if (act?.type === 'sleep') return ctx.t(act.shelter ? 'slime.sleeping_shelter' : 'slime.sleeping_rough', { left: remainingText(act) });
  if (act?.type === 'road') return ctx.t(`slime.road_${act.op}`, { dir: ctx.t(`dir.${act.dir}`), left: remainingText(act) });
  if (act?.type === 'siege') return ctx.t('slime.siege', { left: remainingText(act) });
  if (act?.type === 'city') return ctx.t(`slime.city_${act.role}`, { left: remainingText(act) });
  if (act?.type === 'shift') {
    return ctx.t('slime.shift', { post: ctx.t(`job.post_${act.post}`), round: act.round + 1, rounds: act.rounds, left: shiftLeft(act) });
  }
  if (act?.type === 'research') return ctx.t('slime.research', { knowledge: ctx.t(`science.k_${act.target}`), left: remainingText(act) });
  if (act?.type === 'pvp') return ctx.t('slime.pvp', { them: escapeHtml(act.opponent) });
  if (act?.type === 'banditry') return ctx.t('slime.banditry', { kind: ctx.t(`building.${act.kind}`), left: remainingText(act) });
  if (act?.type === 'book') return ctx.t(`slime.book_${act.op}`, { skill: ctx.t(`skill.${act.skill}`), left: remainingText(act) });
  if (act?.type === 'farm') return ctx.t('slime.farming', { op: ctx.t(`farm.op_${act.op}`), kind: ctx.t(`building.${act.kind || 'farm'}`), left: remainingText(act) });
  if (act?.type === 'build') return ctx.t('slime.building', { kind: ctx.t(`building.${act.kind}`), left: remainingText(act) });
  if (act?.type === 'repair') return ctx.t('slime.repairing', { item: ctx.t(`item.${act.typeKey}`), left: remainingText(act) });
  if (act?.type === 'hunt_search') return ctx.t('slime.hunt_search', { left: remainingText(act) });
  if (act?.type === 'fight') return ctx.t('slime.fighting', { monster: ctx.t(`monster.${act.monster}`) });
  if (act?.type === 'dead') return ctx.t('slime.dead', { left: untilText(act.revive_at) });
  if (needs.isExhausted(slime.fatigue)) return ctx.t('slime.exhausted');
  return ctx.t('slime.idle');
}

/** Сколько осталось до конца смены: текущий круг и оставшиеся. */
function shiftLeft(act) {
  const end = new Date(new Date(act.started_at).getTime() + minutesToMs(act.minutes) * (act.rounds - act.round));
  return untilText(end);
}

/** «💼 Кузнец · Кузница (3, 4) · норма 4/12 ч · сутки ещё 9:20» (GDD §3.14.2). job — из read-модели (workModel). */
function jobLine(ctx, job, now = new Date()) {
  const dayEnd = new Date(new Date(job.dayStartedAt).getTime() + JOBS.dayHours * 3600 * 1000);
  return ctx.t('job.status_line', {
    post: ctx.t(`job.post_${job.post}`), building: ctx.t(`building.${job.kind}`), ...coords.params(job),
    day: Math.floor(job.dayMinutes / 60), quota: JOBS.quotaMinutes / 60, left: leftText(ctx.t, dayEnd, now)
  });
}

/** Должность слайма в форме read-модели (для 🟢 Слайм, где остальной модели не нужно). */
async function jobOfModel(db, slime) {
  const job = await jobService.jobOf(db, slime.id);
  return job ? { buildingId: job.building_id, post: job.post, kind: job.kind, q: job.q, r: job.r, dayStartedAt: new Date(job.day_started_at).toISOString(), dayMinutes: Number(job.day_minutes) } : null;
}

/** Строка указа рода (GDD §3.15.4) — или ничего, если указа нет. */
async function decreeLines(db, ctx, slime, now = new Date()) {
  const line = await decreeLine(db, ctx, slime, now);
  return line ? [line] : [];
}

/** Можно ли остановить занятие кнопкой «Стоп» (бой и гибель — нельзя). */
function stoppable(slime) {
  return Boolean(slime.activity) && !['fight', 'pvp', 'dead'].includes(slime.activity.type);
}

function addCommonRows(kb, ctx, slime, section) {
  if (slime.activity?.type === 'fight') kb.text(ctx.t('fight.btn_back'), 'f:view').row();
  if (slime.activity?.type === 'pvp') kb.text(ctx.t('fight.btn_back'), 'p:v').row();
  if (stoppable(slime)) kb.text(ctx.t('menu.btn_stop'), `s:stop:${section}`).row();
}

// ── 🟢 Слайм ──────────────────────────────────────────────────────────────────
/**
 * Что даёт съеденная еда (GDD §3.5.2): по слоту — прибавка к максимуму здоровья и выносливости
 * (с учётом угасания) и сколько ещё действует; итог — занятия быстрее на 5 % за слот.
 */
function foodLines(ctx, slime, now = new Date()) {
  const active = needs.activeSlots(slime.food_slots, now);
  if (!active.length) return [ctx.t('slime.food_none')];
  const parts = active.map((s) => {
    if (s.poison) {
      // Отравление (GDD §3.5.2): слот занят, бонуса нет, у каждой еды — свой эффект.
      const leftP = untilText(new Date(new Date(s.eaten_at).getTime() + FOOD_POISON.slotMinutes * 60000), now);
      return ctx.t('slime.poison_slot', {
        icon: POISON_BY_KEY[s.poison]?.icon || '🤢', poison: ctx.t(`poison.${s.poison}`),
        item: stackName(ctx, { type_key: s.food, quality: s.quality ?? 3 }), left: leftP, effect: poisonEffect(ctx.t, s.poison)
      });
    }
    const k = needs.foodStrength(s, now);
    const b = needs.foodBonus(s.food, s.quality, k); // качество умножает бонус (GDD §3.5.2)
    const bonus = [b.hp ? `+${Math.round(b.hp)} ❤️` : '', b.stamina ? `+${Math.round(b.stamina)} ⚡` : ''].filter(Boolean).join(' ');
    const left = untilText(new Date(new Date(s.eaten_at).getTime() + needs.foodMinutes(s.food) * 60000), now); // реальное время
    return ctx.t('slime.food_slot', { item: stackName(ctx, { type_key: s.food, quality: s.quality ?? 3 }), bonus, pct: Math.round(k * 100), left });
  });
  const speed = Math.round((1 - needs.durationMultiplier(slime.food_slots, now)) * 100);
  return [speed >= 0 ? ctx.t('slime.food_title', { speed }) : ctx.t('slime.food_title_slow', { speed: -speed }), ...parts];
}

/** Надетое одной строкой с прочностью: «🛡 Надето: 🏏 Дубина 36/40, ⛏️ Медная кирка 90/100». gear — из read-модели. */
function gearLine(ctx, gear) {
  if (!gear.length) return ctx.t('work.gear_none');
  const list = gear.map((it) => (it.durability == null ? ctx.t(`item.${it.typeKey}`) : `${ctx.t(`item.${it.typeKey}`)} ${durText(ctx.t, it.durability, it.durMax)}`)).join(', ');
  return ctx.t('work.gear', { list });
}

/** « · род «Имя»», у рода без имени — « · безфамильный» (GDD §3.7). */
async function houseSuffix(db, ctx, slime) {
  const { rows: [h] } = await db.query('SELECT name FROM houses WHERE id = $1', [slime.house_id]);
  if (!h) return '';
  return h.name ? ctx.t('slime.of_house', { house: escapeHtml(h.name) }) : ctx.t('slime.of_house_nameless');
}

/** Перегруз (GDD §3.13.2): строка «🐌 Перегруз …» или ничего — для Слайма, Дел, Карты и Вещей. */
async function overloadLines(db, ctx, slime) {
  const load = await items.overloadOf(db, slime.id);
  return load.over ? [ctx.t('inventory.overload', { weight: fmt1(load.weight), max: load.max, n: OVERLOAD.stepMultiplier })] : [];
}

/** То же из read-модели: overload — { weight, max } или null. */
function overloadLinesOf(ctx, overload) {
  return overload ? [ctx.t('inventory.overload', { weight: fmt1(overload.weight), max: overload.max, n: OVERLOAD.stepMultiplier })] : [];
}

/** Имя слайма в заголовке экрана — со значком (GDD §8.6 п. 1: «кто — видно сразу»). */
function titleName(slime) {
  return `${slime.emoji ? `${slime.emoji} ` : ''}${escapeHtml(slime.name)}`;
}

async function slimeSection(db, ctx, slime) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const job = await jobOfModel(db, slime);
  const lines = [
    ctx.t('slime.title', { name: titleName(slime) }) + (await houseSuffix(db, ctx, slime)),
    statusLine(ctx, slime),
    ...foodLines(ctx, slime),
    ...(await overloadLines(db, ctx, slime)),
    inspirationText(ctx.t, slime),
    await shelterLine(db, ctx, slime),
    ...(await outlawLine(db, ctx, slime)),
    ...fleeLines(ctx, slime),
    temperamentLine(ctx, slime),
    ...(job ? [jobLine(ctx, job)] : []),
    ...(await decreeLines(db, ctx, slime)),
    '',
    await activityLine(db, ctx, slime, cell),
    ...(can(ctx, 'digest') ? await lastDoneLines(db, ctx, slime) : []) // что закончил последним (GDD §8.3)
  ];
  // Путь новичка (GDD §9.2): следующий шаг — над кнопками; интерфейс открывается поэтапно (§9.4).
  const tl = tutorialLine(ctx, tl0skills(ctx) ? await items.listSkills(db, slime.id) : null);
  if (tl) lines.push('', tl.text);
  const kb = new InlineKeyboard();
  await slimeSwitcher(db, kb, ctx, slime, 'slime');
  addCommonRows(kb, ctx, slime, 'slime');
  tutorialButtons(kb, ctx, tl, 'slime');
  // Должность (GDD §3.14): к постройке и «Уволиться».
  if (job) kb.text(ctx.t('job.btn_my', { post: ctx.t(`job.post_${job.post}`) }), `j:o:${job.buildingId}`).text(ctx.t('job.btn_quit'), 'j:quit').row();
  // «🙉 Вне указов» (GDD §3.15.2) — у слаймов рода-правителя.
  if (await decreeService.isRuler(db, slime.house_id)) kb.text(ctx.t(slime.decree_exempt ? 'decree.btn_exempt_on' : 'decree.btn_exempt_off'), 'dc:ex').row();
  const row = rowBuilder(kb);
  row(can(ctx, 'skills') && [ctx.t('action.btn_skills'), 'a:skills'], [ctx.t('slime.btn_rename'), 's:rename']);
  row(can(ctx, 'digest') && [ctx.t('diary.btn_open'), 's:log'], can(ctx, 'holdings') && [ctx.t('house.btn_shelters'), 'h:hs']);
  row(can(ctx, 'hold') && [ctx.t(slime.hold ? 'slime.btn_hold_off' : 'slime.btn_hold_on'), 's:hold']);
  row(can(ctx, 'inspiration') && [ctx.t('inspiration.btn_open'), 'i:open'], can(ctx, 'slimes') && [ctx.t('slimes.btn_list'), 's:list']);
  row(can(ctx, 'books') && [ctx.t('book.btn_open'), 'bk:o'], can(ctx, 'quests') && [ctx.t('quest.btn_my'), 'qb:my']);
  row(can(ctx, 'realm') && [ctx.t('realm.btn_open'), 'rl:o'], can(ctx, 'holdings') && [ctx.t('holdings.btn_open'), 'ho:o']); // «Владения» (GDD §8.7)
  row(can(ctx, 'auction') && [ctx.t('auction.btn_open'), 'au:o'], can(ctx, 'party') && [ctx.t('party.btn_open'), 'pt:o']);
  row([ctx.t('guide.btn_open'), 'g:o'], can(ctx, 'digest') && [ctx.t('notify.btn_digest'), 'n:digest']);
  row(can(ctx, 'notify') && [ctx.t('notify.btn_settings'), 'n:open'], [ctx.t('slime.btn_refresh'), 'm:slime']);
  return { text: lines.join('\n'), keyboard: kb };
}

// ── 🗺 Карта ──────────────────────────────────────────────────────────────────
async function mapSection(db, ctx, slime) {
  const lang = ctx.lang;
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const nearby = await players.listSlimesAtCell(db, slime.q, slime.r, slime.id);
  const lines = [
    ctx.t('map.title', { name: titleName(slime) }),
    ctx.t('slime.address', {
      region: escapeHtml(pick(lang, cell.region_ru, cell.region_en)),
      district: escapeHtml(pick(lang, cell.district_ru, cell.district_en)),
      territory: escapeHtml(pick(lang, cell.territory_ru, cell.territory_en))
    }),
    ctx.t('slime.terrain', { terrain: ctx.t(`terrain.${cell.terrain}`), ...coords.params(slime) })
  ];
  const builtHere = await buildingsHereLine(db, ctx, slime); // постройки и стройки на клетке
  if (builtHere) lines.push(builtHere);
  if (cell.is_starter_zone) lines.push(ctx.t('slime.starter_zone'));
  else if (cell.territory_id) lines.push(ownerLine(ctx, cell, await land.ownerInfo(db, cell.territory_id)));
  lines.push(seasonLine(ctx, new Date()));
  lines.push('', await activityLine(db, ctx, slime, cell)); // что делает сейчас — во всех пяти разделах; занят — в рамке
  const nature = await natureLines(db, ctx, cell);
  if (nature.lines.length) lines.push('', ...nature.lines);
  lines.push('');
  if (nearby.length) {
    // Род без имени — «безфамильный» (GDD §3.7).
    // Кружок — цвет слайма на картинке (GDD §15.5).
    const list = (await withRelations(db, slime.house_id, nearby)).map((s) => DOTS[s.relation] + ' ' + ctx.t('slime.nearby_item', {
      name: escapeHtml(s.name), house: s.house_name ? escapeHtml(s.house_name) : ctx.t(realm.NAMELESS_KEY)
    })).join(', ');
    lines.push(ctx.t('slime.nearby', { list }));
  } else {
    lines.push(ctx.t('slime.nearby_none'));
  }
  const moving = slime.activity?.type === 'move';
  const kb = new InlineKeyboard();
  await slimeSwitcher(db, kb, ctx, slime, 'map');
  if (slime.activity?.type === 'fight') kb.text(ctx.t('fight.btn_back'), 'f:view').row();
  // Обмен со слаймами других родов на этой клетке (GDD §6.1).
  // «⚔️ Напасть» — в «🔨 Делах» (GDD §6.3.1).
  if (can(ctx, 'trade') && nearby.some((x) => x.house_id !== slime.house_id)) kb.text(ctx.t('trade.btn_list'), 't:list').row();
  // Осада: клетка — территория-цель войны, где род нападает (слой 9b).
  if (can(ctx, 'siege') && await warService.siegeWarAt(db, slime)) kb.text(ctx.t('war.btn_siege'), 'wr:s').row();
  // Рынок на этой клетке (слой 7c).
  const hereAll = (await land.buildingsAt(db, slime.q, slime.r)).filter((b) => b.status === 'active'); // и кварталы ратуши
  if (can(ctx, 'market') && hereAll.some((b) => b.kind === 'market')) kb.text(ctx.t('market.btn_open'), 'mk:o').row();
  if (can(ctx, 'quest_board') && hereAll.some((b) => b.kind === 'quest_board')) kb.text(ctx.t('quest.btn_board'), 'qb:o').row();
  // Режим для незрячих: окрестность текстом вместо картинки (GDD §8.4).
  if (ctx.accessible) {
    lines.push('', ...(await describeNeighbourhood(db, slime, { t: ctx.t, lang: ctx.lang, escape: escapeHtml })));
  }
  // Роза из 6 гексовых направлений (GDD §15.5): на стрелке — ландшафт клетки и время шага.
  const arrow = {};
  const { factor: slow, load } = await items.stepFactorOf(db, slime.id); // перегруз — дольше, обувь — быстрее (GDD §3.13)
  if (load.over) lines.push(ctx.t('inventory.overload', { weight: fmt1(load.weight), max: load.max, n: OVERLOAD.stepMultiplier }));
  // В пути стрелок нет — только «Стоп» (как в Делах: занят — кнопок других дел нет).
  if (moving) {
    kb.text(ctx.t(ctx.accessible ? 'a11y.btn_stop' : 'slime.btn_stop'), 's:stop:map').row();
  } else {
    for (const a of await arrowsOf(db, slime, new Date(), slow)) arrow[a.dir] = arrowLabel(ctx, a);
    kb.text(arrow.nw, 's:mv:nw').text(arrow.ne, 's:mv:ne').row()
      .text(arrow.w, 's:mv:w').text(arrow.e, 's:mv:e').row()
      .text(arrow.sw, 's:mv:sw').text(arrow.se, 's:mv:se').row();
  }
  const row = rowBuilder(kb);
  row(can(ctx, 'goto') && [ctx.t('slime.btn_goto'), 's:goto'], can(ctx, 'forecast') && [ctx.t('world.btn_forecast'), 'w:fc']);
  row(can(ctx, 'biome') && [ctx.t('map.btn_area'), 'bm:d'], can(ctx, 'biome') && [ctx.t('map.btn_biome'), 'bm:o']);
  row([ctx.t('slime.btn_refresh'), 'm:map']);
  return { text: lines.join('\n'), keyboard: kb };
}

/** Защита после бегства из ПК (GDD §6.3.1): сколько ещё секунд не нападать и не быть атакованным. */
function fleeLines(ctx, slime, now = new Date()) {
  const seconds = pvpSim.fleeProtectionLeft(slime.fled_until, now);
  return seconds ? [ctx.t('pvp.fled_line', { seconds })] : [];
}

/** Метка «преступник» (слой 8c). */
async function outlawLine(db, ctx, slime) {
  const { rows } = await db.query('SELECT until FROM outlaws WHERE slime_id = $1 AND until > now()', [slime.id]);
  return rows[0] ? [ctx.t('pvp.outlaw_line', { left: leftText(ctx.t, rows[0].until) })] : [];
}

/**
 * Отдых на экране «Дела» (GDD §3.5.1): +N % к приросту практики всех навыков, сколько ещё и
 * что это значит. Время — реальное (как у еды), без ускорения SIM_TIME_SCALE.
 */
function restLines(ctx, rest, now = new Date()) {
  return rest ? [ctx.t('work.rested', { pct: rest.pct, left: leftText(ctx.t, rest.until, now) })] : [];
}

/**
 * Убежище и отдых (GDD §3.5.1; слой 7b). Сон в убежище — только стоя на его клетке, поэтому
 * строка говорит, где оно: «ты здесь» или направление и шаги (2026-12-12, вопрос игрока).
 */
async function shelterLine(db, ctx, slime, model = null) {
  const now = model ? new Date(model.now) : new Date();
  const s = model ? model.shelter : await shelterOf(db, slime, now);
  const rested = houseService.restMultiplier(slime, now) > 1
    ? ` · ${ctx.t('house.rested', { left: leftText(ctx.t, slime.rested_until, now) })}` : '';
  const sick = slime.sick_until && new Date(slime.sick_until) > now ? ` · ${ctx.t('settlement.sick', { left: leftText(ctx.t, slime.sick_until, now) })}` : '';
  if (!s) return ctx.t('house.no_shelter') + rested + sick;
  const where = s.here ? ctx.t('house.shelter_here') : ctx.t('house.shelter_way', { way: bearing(ctx.t, slime, s) });
  return `${ctx.t('house.shelter_line', { kind: ctx.t(`building.${s.kind}`), ...coords.params(s) })} — ${where}${rested}${sick}`;
}

/** «🌸 Весна, 2-й день · 🌧 дождь» (GDD §3.11). */
function seasonLine(ctx, now) {
  const s = worldSim.seasonAt(now);
  const day = Math.floor((now - s.startsAt) / worldSim.DAY) + 1;
  return ctx.t('world.season_line', {
    season: ctx.t(`season.${s.key}`), day, weather: ctx.t(`weather.${worldSim.weatherAt(now).key}`)
  });
}

/** Запасы территории и живые рейд-боссы (GDD §3.6.1). */
async function natureLines(db, ctx, cell) {
  if (!cell.territory_id) return { lines: [], bosses: [] };
  const known = Object.fromEntries((await reserves.listReserves(db, cell.territory_id)).map((r) => [r.resource, r]));
  const counts = await reserves.terrainCounts(db, cell.territory_id);
  const fx = worldSim.effectsAt(new Date());
  const parts = [];
  const low = []; // на исходе — предупредить о рейд-боссе (GDD §3.6.1)
  for (const res of Object.keys(GATHERABLES)) {
    const max = worldSim.reserveMax(res, counts);
    if (!max) continue;
    const r = known[res] || { amount: max, max };
    parts.push(reserveText(ctx.t, res, r, fx.inSeason(res)));
    if (fx.inSeason(res) && worldSim.reserveRunsOut(r.amount, r.max)) low.push(reserveLow(ctx.t, res, r));
  }
  // Дичь — тоже запас (GDD §3.6.1).
  const gameMax = worldSim.reserveMax(GAME.resource, counts);
  if (gameMax) {
    const g = known[GAME.resource] || { amount: gameMax, max: gameMax };
    parts.push(reserveText(ctx.t, GAME.resource, g));
    if (worldSim.reserveRunsOut(g.amount, g.max)) low.push(reserveLow(ctx.t, GAME.resource, g));
  }
  const lines = parts.length ? [ctx.t('world.reserves', { list: parts.join(', ') }), ...low] : [];
  const bosses = await reserves.listAliveBosses(db, cell.territory_id);
  for (const b of bosses) {
    if (b.resource === RUINS.resource) {
      lines.push(ctx.t('ruins.boss_line', { hp: b.hp, max: b.max_hp }));
      continue;
    }
    lines.push(ctx.t('raid.boss_line', {
      boss: ctx.t(`monster.${b.boss_key}`), resource: ctx.t(`item.${b.resource}`), hp: b.hp, max: b.max_hp
    }));
  }
  return { lines, bosses };
}

/** Прогноз погоды на сутки и следующий сезон (GDD §3.11.5). */
function forecastScreen(ctx, now = new Date()) {
  const f = worldSim.forecast(now, 4);
  const hm = (d) => worldSim.localHm(d);
  const lines = [
    ctx.t('world.forecast_title'),
    seasonLine(ctx, now),
    ctx.t('world.forecast_now', { weather: ctx.t(`weather.${f.now.weather}`), until: hm(f.now.to) }),
    ...f.next.map((s) => ctx.t('world.forecast_item', { from: hm(s.from), to: hm(s.to), weather: ctx.t(`weather.${s.weather}`) })),
    '',
    ctx.t('world.forecast_season', { season: ctx.t(`season.${f.nextSeason.key}`), days: Math.max(1, Math.ceil((f.nextSeason.startsAt - now) / worldSim.DAY)) }),
    `<i>${ctx.t(`season.hint_${f.season.key}`)}</i>`
  ];
  const kb = new InlineKeyboard().text(ctx.t('common.back'), 'm:map');
  return { text: lines.join('\n'), keyboard: kb };
}

// ── 🔨 Дела ───────────────────────────────────────────────────────────────────
/**
 * Экран «Дела»: данные — read-модель workModel (src/views/workView.js, общая с сайтом), текст и
 * кнопки — здесь. Бой с боссом, стройка, смена и нападение пока собираются тут же (слои боя и земли).
 */
async function workSection(db, ctx, slime, { hunting = true } = {}) {
  const now = new Date();
  const m = await workModel(db, slime, { now, unlocked: (f) => can(ctx, f) });
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const lines = [
    ctx.t('work.title', { name: titleName(slime), terrain: ctx.t(`terrain.${m.cell.terrain}`) }),
    statusLine(ctx, slime, now),
    ...foodLines(ctx, slime, now),
    ...restLines(ctx, m.rest, now),
    ...overloadLinesOf(ctx, m.overload),
    ...fleeLines(ctx, slime, now),
    gearLine(ctx, m.gear),
    await shelterLine(db, ctx, slime, m), // где спать с отдыхом (GDD §3.5.1)
    ...(m.job ? [jobLine(ctx, m.job, now)] : []),
    ...(await decreeLines(db, ctx, slime, now)),
    '',
    await activityLine(db, ctx, slime, cell)
  ];
  if (!m.resources.length && !m.monsters.length) lines.push('', ctx.t('work.nothing_here'));
  const kb = new InlineKeyboard();
  await slimeSwitcher(db, kb, ctx, slime, 'work', now);
  addCommonRows(kb, ctx, slime, 'work');
  // Занят делом (или идёт, бьётся) — кнопок других дел нет: только «Стоп»/«К бою» и «Обновить».
  if (slime.activity) {
    if (can(ctx, 'land')) kb.text(ctx.t('land.btn_open'), 'l:open');
    kb.text(ctx.t('slime.btn_refresh'), 'm:work');
    return { text: lines.join('\n'), keyboard: kb };
  }
  // Стройка на этой клетке, где слайм может строить прямо сейчас (GDD §3.9) — кнопка сразу.
  for (const site of can(ctx, 'land') ? await buildableSites(db, slime) : []) {
    // Чья стройка — на кнопке: в стартовой зоне рядом стоят чужие шалаши (баг 2026-12-11).
    const owner = await whose(db, ctx, site, slime.house_id, { html: false });
    kb.text(`${ctx.t('work.btn_build_site', { kind: ctx.t(`building.${site.kind}`), pct: site.pct })} · ${owner}`, `l:b:${site.id}`).row();
  }
  // Сдать материалы из сумки, не заходя в «Землю» (GDD §3.9): дальше — экран сдачи, чужая спросит.
  for (const a of m.actions.filter((x) => x.name === 'site_deliver')) {
    const owner = await whose(db, ctx, { house_id: a.foreign ? a.houseId : slime.house_id, house_name: a.houseName }, slime.house_id, { html: false });
    kb.text(`${ctx.t('work.btn_deliver', { kind: ctx.t(`building.${a.kind}`) })} · ${owner}`, `l:dl:${a.id}`).row();
  }
  // Смена — первой кнопкой, если слайм нанят и стоит у своей постройки (GDD §3.14.6).
  if (can(ctx, 'shift') && m.job?.here) kb.text(ctx.t('job.btn_shift'), 'j:shift').row();
  // Сбор — по действиям read-модели: не сезон — 🍂, запас истощён — 🪫.
  for (const a of m.actions.filter((x) => x.name === 'gather')) {
    const label = ctx.t('action.gather', { resource: ctx.t(`item.${a.resource}`), minutes: a.minutes, chance: a.chance });
    const mark = !a.inSeason ? ' 🍂' : a.depleted ? ' 🪫' : '';
    kb.text(`${label}${mark}`, `a:g:${a.resource}`).row();
  }
  // Почему дольше обычного — строкой на ресурс (GDD §3.6.1): «🐢 Камень — дольше: нет кирки, запас скуден».
  const slow = m.resources.filter((r) => r.slow.length && r.inSeason && !r.depleted);
  if (slow.length) lines.push('', ...slow.map((r) => ctx.t('gather.slow_line', { resource: ctx.t(`item.${r.resource}`), why: r.slow.map((k) => ctx.t(k)).join(', ') })));
  // Запас на исходе — кто скоро проснётся (GDD §3.6.1).
  const low = m.resources.filter((r) => r.reserve?.boss && r.inSeason && !r.depleted);
  if (low.length) lines.push('', ...low.map((r) => reserveLow(ctx.t, r.resource, r.reserve)));
  if (m.monsters.length && hunting && can(ctx, 'hunt')) {
    kb.text(ctx.t('action.hunt', { monsters: m.monsters.map((x) => ctx.t(`monster.${x}`)).join(', ') }), 'a:hunt').row();
  }
  // Бой с рейд-боссом или стражем руин территории — здесь, в «Делах» (не на карте).
  for (const boss of m.bosses) {
    lines.push(boss.ruins
      ? ctx.t('ruins.boss_line', { hp: boss.hp, max: boss.hpMax })
      : ctx.t('raid.boss_line', { boss: ctx.t(`monster.${boss.bossKey}`), resource: ctx.t(`item.${boss.resource}`), hp: boss.hp, max: boss.hpMax }));
    kb.text(boss.ruins ? ctx.t('ruins.btn_fight') : ctx.t('raid.btn_fight', { boss: ctx.t(`monster.${boss.bossKey}`) }), `r:${boss.id}`).row();
  }
  // Напасть на слайма другого рода на этой клетке (GDD §6.3.1): вне стартовой зоны.
  if (!m.cell.starterZone && can(ctx, 'pvp')) {
    const nearby = await players.listSlimesAtCell(db, slime.q, slime.r, slime.id);
    if (nearby.some((x) => x.house_id !== slime.house_id)) kb.text(ctx.t('pvp.btn_attack'), 'p:list').row();
  }
  const row = rowBuilder(kb);
  // Сон: в убежище — только на его клетке; кнопка говорит, где слайм заснёт (GDD §3.5.1).
  const sleep = m.actions.find((x) => x.name === 'sleep');
  const sleepLabel = sleep.shelter ? ctx.t('action.sleep_shelter', { kind: ctx.t(`building.${sleep.kind}`) }) : ctx.t(sleep.hasShelter ? 'action.sleep_rough' : 'action.sleep');
  // Устал — «идти и спать» (GDD §3.5.8): домой или в ближайшее место у рода.
  const beds = m.actions.filter((x) => x.name === 'bed');
  for (const b of beds) row([ctx.t(`bed.btn_${b.where}`, { kind: ctx.t(`building.${b.kind}`), steps: b.steps, time: b.time }), `a:bed:${b.where}`]);
  row([sleepLabel, 'a:sleep'], can(ctx, 'cook') && [ctx.t('action.btn_cook'), 'a:cook']);
  if (m.shelter && !m.shelter.here && !beds.length && can(ctx, 'goto')) row([ctx.t('action.btn_goto_shelter', { kind: ctx.t(`building.${m.shelter.kind}`) }), `s:goto:b:${m.shelter.buildingId}`]);
  row(can(ctx, 'land') && [ctx.t('land.btn_open'), 'l:open'], [ctx.t('slime.btn_refresh'), 'm:work']);
  return { text: lines.join('\n'), keyboard: kb };
}

/**
 * Стройки на клетке слайма, где он может сделать шаг прямо сейчас: хватает навыка строителя
 * и на площадке есть сданные материалы (те же проверки, что у activity.startBuild).
 */
async function buildableSites(db, slime) {
  const sites = (await land.buildingsAt(db, slime.q, slime.r)).filter((b) => b.status === 'site');
  if (!sites.length) return [];
  const skill = await items.getSkill(db, slime.id, 'construction');
  const out = [];
  for (const b of sites) {
    if (skill.practice < BUILDINGS[b.kind].builder) continue;
    const step = buildingSim.buildStep(b.kind, b.used, await land.siteStock(db, b.id), skill.practice);
    if (!Object.keys(step.take).length) continue;
    out.push({ id: b.id, kind: b.kind, house_id: b.house_id, pct: Math.floor(buildingSim.progress(b.kind, b.used) * 100) });
  }
  return out;
}

/** «🔧 Починить: Медная кирка (Медная монета ×7)». */
function repairLabel(ctx, it, plan) {
  return ctx.t('repair.btn', { item: ctx.t(`item.${it.type_key}`), material: ctx.t(`item.${plan.material}`), n: plan.cost });
}

// ── 🎒 Вещи ───────────────────────────────────────────────────────────────────
/**
 * Экран «Вещи»: данные и доступные действия — read-модель itemsModel (src/views/itemsView.js,
 * общая с сайтом), текст и кнопки — здесь. Порядок кнопок — по сумке, как раньше.
 */
async function itemsSection(db, ctx, slime, { category = null } = {}) {
  const now = new Date(); // еда — в реальном времени
  const m = await itemsModel(db, slime, { now, unlocked: (f) => can(ctx, f) });
  const has = (name, itemId) => m.actions.some((a) => a.name === name && a.itemId === itemId);
  const lines = [ctx.t('inventory.title', { name: titleName(slime), weight: m.load.weight, weightMax: m.load.weightMax, slots: m.load.slots, slotsMax: m.load.slotsMax })];
  // Перегруз (GDD §3.13.2): тяжелее грузоподъёмности — шаг дольше, пока не разгрузится.
  if (m.load.over) lines.push(ctx.t('inventory.overload', { weight: m.load.weight, max: m.load.weightMax, n: OVERLOAD.stepMultiplier }));
  // Что делает сейчас — как в остальных разделах (занят — в рамке и жирным).
  lines.push('', await activityLine(db, ctx, slime, await world.getCellInfo(db, slime.q, slime.r)), '');
  if (can(ctx, 'gear')) lines.push(gearLine(ctx, m.equipped), ''); // надетого в сумке нет — видно здесь
  const kb = new InlineKeyboard();
  await slimeSwitcher(db, kb, ctx, slime, 'items', now);
  const cat = filterCategories(m.inventory).includes(category) ? category : null;
  filterRow(ctx, kb, m.inventory, cat, (c) => (c ? `a:if:${c}` : 'm:items'));
  const inventory = sortedItems(ctx, m.inventory).filter((it) => !cat || it.category === cat);
  if (!m.inventory.length) lines.push(ctx.t('inventory.empty'));
  // Еда: «Съесть» — у лучшей стопки вида, только если сытость позволяет (GDD §3.5.2); иначе — почему нет.
  const foodByItem = Object.fromEntries(m.food.map((f) => [f.itemId, f]));
  const cantEat = { same_food: new Set(), slots_full: new Set(), sleeping: new Set() };
  for (const it of inventory) {
    const maker = it.makerName ? ctx.t('inventory.maker', { maker: escapeHtml(it.makerName) }) : '';
    if (it.kind === 'gear') {
      lines.push(ctx.t('inventory.gear_item', {
        item: ctx.t(`item.${it.typeKey}`), quality: qualityMark(ctx, it.quality), maker,
        dur: durText(ctx.t, it.durability, it.durMax),
        bonus: gearBonus(ctx, it.typeKey, it.quality) // что даёт (GDD §3.13.1)
      }));
      if (has('equip', it.id)) kb.text(ctx.t('inventory.equip', { item: ctx.t(`item.${it.typeKey}`) }), `a:eq:${it.id}`).row();
      if (has('repair', it.id)) kb.text(repairLabel(ctx, { type_key: it.typeKey }, it.repair), `a:rp:${it.id}`).row();
      continue;
    }
    if (it.kind === 'book') {
      lines.push(`📖 ${bookLine(ctx.t, it.book)}`);
      continue;
    }
    lines.push(ctx.t('inventory.item', {
      item: ctx.t(`item.${it.typeKey}`), quantity: it.quantity, quality: qualityMark(ctx, it.quality), maker
    }));
    const food = foodByItem[it.id];
    if (food) {
      if (has('eat', it.id)) kb.text(ctx.t('inventory.eat', { item: stackName(ctx, { type_key: it.typeKey, quality: it.quality }) }), `a:eat:${it.id}`).row();
      else if (cantEat[food.refusal]) cantEat[food.refusal].add(ctx.t(`item.${it.typeKey}`));
    }
  }
  if (cantEat.same_food.size) {
    lines.push('', ctx.t('inventory.cant_eat_same', { items: [...cantEat.same_food].join(', '), pct: Math.round(FOOD.canEatBelowStrength * 100) }));
  }
  if (cantEat.slots_full.size) lines.push('', ctx.t('inventory.cant_eat_full', { slots: FOOD.slots }));
  if (cantEat.sleeping.size) lines.push('', ctx.t('inventory.cant_eat_sleeping'));
  // Склады здесь (слой 7b): шалаш может стоять на клетке усадьбы — кнопка у каждого склада.
  for (const st of m.storages) kb.text(ctx.t(houseService.storageButtonKey(st)), `h:st:${st.id}`).row();
  if (can(ctx, 'gear')) kb.text(ctx.t('action.btn_gear'), 'a:gear');
  kb.text(ctx.t('slime.btn_refresh'), 'm:items');
  if (can(ctx, 'drop') && m.inventory.length) kb.row().text(ctx.t('inventory.btn_drop'), 'a:dr');
  return { text: lines.join('\n'), keyboard: kb };
}

// ── 🧠 АФК ────────────────────────────────────────────────────────────────────
/**
 * Экран «АФК»: данные — read-модель afkModel (src/views/afkView.js, общая с сайтом; без справочников
 * мастера), текст и кнопки — здесь.
 */
async function afkSection(db, ctx, slime) {
  const m = await afkModel(db, slime, { unlocked: (f) => can(ctx, f), editor: false });
  const mastered = new Set(m.mastered);
  const lines = [
    ctx.t('afk.title', { name: escapeHtml(slime.name) }),
    ctx.t(m.afk ? 'afk.status_on' : 'afk.status_off'),
    inspirationText(ctx.t, slime),
    '',
    // Что делает сейчас — как в Делах: занят — в рамке и жирным.
    await activityLine(db, ctx, slime, await world.getCellInfo(db, slime.q, slime.r)),
    ''
  ];
  const active = m.scenarios.find((sc) => sc.current);
  if (m.afk && active) {
    const step = active.steps[active.current.step];
    lines.push(ctx.t('afk.now', { scenario: escapeHtml(active.name), step: step ? stepText(ctx.t, step) : '—' }), '');
  }
  lines.push(ctx.t('afk.scenarios_title', { n: m.scenarios.length, max: m.limits.scenarios }));
  if (!m.scenarios.length) lines.push(ctx.t('afk.scenarios_empty'));
  m.scenarios.forEach((sc, i) => {
    lines.push(ctx.t('afk.scenario_line', {
      n: i + 1, mark: scenarioMark(ctx.t, sc, mastered), name: escapeHtml(sc.name), steps: sc.steps.length
    }));
  });
  lines.push('', ctx.t('afk.hint'));

  const kb = new InlineKeyboard();
  await slimeSwitcher(db, kb, ctx, slime, 'afk');
  // Путь новичка (GDD §9.4): «Включить АФК» — с шага 7, ✨ — с шага 6, реакции — после пути.
  const has = (name) => m.actions.some((a) => a.name === name);
  const row = rowBuilder(kb);
  row((has('afk_off') || has('afk_on')) && [ctx.t(m.afk ? 'afk.btn_off' : 'afk.btn_on'), m.afk ? 'k:off' : 'k:on'],
    can(ctx, 'inspiration') && [ctx.t('inspiration.btn_open'), 'i:open']);
  m.scenarios.forEach((sc, i) => row([ctx.t('afk.btn_edit', { n: i + 1, name: sc.name }), `k:s:${sc.id}`]));
  if (has('scenario_add')) row([ctx.t('afk.btn_add'), 'k:add']);
  row(can(ctx, 'slimes') && [ctx.t('afk.btn_shared'), 'hc:o']); // общие сценарии рода (GDD §3.5.10)
  row(has('reaction') && [ctx.t('afk.btn_reactions'), 'k:r'], [ctx.t('slime.btn_refresh'), 'm:afk']);
  return { text: lines.join('\n'), keyboard: kb };
}

const SECTION_BUILDERS = { slime: slimeSection, map: mapSection, work: workSection, items: itemsSection, afk: afkSection };

/**
 * Ряд кнопок из [подпись, data] | false: скрытые пропускаются, пустой ряд не добавляется.
 * Новый ряд открывается перед кнопками (а не закрывается после): так в клавиатуре не остаётся
 * пустого ряда в конце. После row(...) добавлять кнопки только через row(...).
 */
function rowBuilder(kb) {
  return (...cells) => {
    const shown = cells.filter(Boolean);
    if (!shown.length) return;
    if (kb.inline_keyboard.at(-1)?.length) kb.row();
    for (const [label, data] of shown) kb.text(label, data);
  };
}

/** Нужны ли навыки для строки пути (только на шаге освоения). */
function tl0skills(ctx) {
  return Boolean(ctx.tutorial) && !tutorialSim.isDone(ctx.tutorial) && tutorialSim.currentStep(ctx.tutorial) === 'master';
}

module.exports = {
  SECTION_BUILDERS, slimeSwitcher, statusLine, activityLine, activityText, buildingsHereLine, movingLine, remainingText, untilText, clockText, fmt1, pick, forecastScreen, seasonLine, repairLabel, can, switcherState, switcherMark, SWITCHER_MARKS
};
