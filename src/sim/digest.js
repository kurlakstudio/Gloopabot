'use strict';

// Сводка рода (GDD §8.1; техдизайн слоя 4, §3–§4). Чистые функции: расписание, тихие часы,
// сборка текста из записей журнала. Без БД и Telegram.

const coords = require('./coords');
const { DIGEST_HOURS, DIGEST, HIGHLIGHT_WEIGHT, DEFAULT_SETTINGS, DEFAULT_TZ_BY_LANG } = require('../constants/digest');
const { escapeHtml } = require('../utils/html');
const { BUILDINGS } = require('../constants/buildings');
const { POISON_BY_KEY } = require('../constants/needs');
const { RECIPES } = require('../constants/recipes');
const { icons: DECREE_ICONS } = require('../constants/decrees').DECREES;

const MINUTE = 60 * 1000;

/** Настройки уведомлений игрока с умолчаниями. */
function normalizeSettings(s) {
  return {
    digestPerDay: s?.digestPerDay ?? DEFAULT_SETTINGS.digestPerDay,
    categories: { ...DEFAULT_SETTINGS.categories, ...(s?.categories || {}) },
    dnd: { ...DEFAULT_SETTINGS.dnd, ...(s?.dnd || {}) }
  };
}

/** Смещение часового пояса игрока в минутах (по умолчанию — по языку). */
function tzOffset(user) {
  if (user?.timezone_offset !== null && user?.timezone_offset !== undefined) return Number(user.timezone_offset);
  return DEFAULT_TZ_BY_LANG[user?.language] ?? 0;
}

/** Местное время игрока: { hour, minute } и «чч:мм». */
function localTime(date, offsetMin) {
  const d = new Date(new Date(date).getTime() + offsetMin * MINUTE);
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  return { hour, minute, text: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` };
}

/**
 * Следующее время сводки после now (с разбросом jitter минут). null — только по запросу.
 * @param {function} random () → [0, 1)
 */
function nextDigestAt(now, offsetMin, perDay, random = Math.random) {
  const hours = DIGEST_HOURS[perDay] || [];
  if (!hours.length) return null;
  const localNow = new Date(new Date(now).getTime() + offsetMin * MINUTE);
  const dayStart = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate());
  for (let day = 0; day < 2; day++) {
    for (const h of hours) {
      const localSlot = dayStart + day * 24 * 60 * MINUTE + h * 60 * MINUTE;
      if (localSlot > localNow.getTime()) {
        const jitter = Math.floor(random() * (DIGEST.jitterMinutes + 1)) * MINUTE;
        return new Date(localSlot - offsetMin * MINUTE + jitter);
      }
    }
  }
  return null;
}

/** Идут ли тихие часы (start..end по местному времени, через полночь — тоже). */
function inQuietHours(now, offsetMin, dnd) {
  if (!dnd?.enabled) return false;
  const { hour } = localTime(now, offsetMin);
  return dnd.start <= dnd.end ? hour >= dnd.start && hour < dnd.end : hour >= dnd.start || hour < dnd.end;
}

/** Категория мгновенного уведомления по ключу сообщения (техдизайн слоя 4, §5). */
function alertCategory(key, kind) {
  if (kind === 'digest' || kind === 'feed') return null; // сводка и лента не фильтруются
  if (key === 'skill.mastered') return 'mastery';
  if (key.startsWith('afk.') || key.startsWith('inspiration.')) return 'afk';
  if (['fight.dead_afk', 'fight.revived'].includes(key)) return 'death';
  return 'results';
}

const TEMPLATE_KEY = {
  'gather.success': 'gather_success',
  'gather.fail': 'gather_fail',
  'craft.done': 'craft',
  'sleep.done': 'sleep',
  'fight.win': 'fight_win',
  'fight.fled': 'fight_fled',
  death: 'death',
  'skill.mastered': 'mastered',
  'move.arrived': 'move',
  'hunt.miss': 'hunt_miss',
  'hunt.boss_met': 'boss_met',
  'build.site': 'build_site',
  'build.delivered': 'build_delivered',
  'build.step': 'build_step',
  'build.complete': 'build_complete',
  'repair.done': 'repair',
  'science.research': 'research',
  'raid.win': 'raid_win',
  'raid.trophy': 'raid_trophy',
  'ruins.win': 'ruins_win',
  'world.depleted': 'depleted',
  revive: 'revive',
  'pvp.kill': 'pvp_kill',
  'banditry.done': 'banditry',
  'war.siege': 'siege',
  'market.sold': 'market_sold',
  'trade.done': 'trade',
  'quest.done': 'quest_done',
  'item.dropped': 'dropped',
  'autoplay.on': 'autoplay_on',
  'autoplay.wander': 'autoplay_wander',
  'autoplay.snore': 'autoplay_snore',
  'autoplay.stump': 'autoplay_stump',
  'autoplay.boom': 'autoplay_boom',
  'autoplay.invent': 'autoplay_invent',
  'autoplay.river': 'autoplay_river',
  'autoplay.junk': 'autoplay_junk',
  'autoplay.dropped': 'autoplay_dropped',
  'autoplay.lost': 'autoplay_lost',
  'autoplay.souvenir': 'autoplay_souvenir',
  'autoplay.sang': 'autoplay_sang',
  'autoplay.sang_stump': 'autoplay_sang_stump',
  'autoplay.fled': 'autoplay_fled',
  'autoplay.raw': 'autoplay_raw',
  'autoplay.visions': 'autoplay_visions',
  'autoplay.strayed': 'autoplay_strayed',
  'autoplay.work': 'autoplay_work'
};

/** Ключ шаблонов записи: готовка еды — свои шаблоны («приготовил», а не «смастерил»). */
/** Здание для шуток: улучшение (ратуша → городок…) шутит как исходное. */
function buildJokeKind(kind) {
  return BUILDINGS[kind]?.upgradeOf || kind;
}

/** Монстр для шуток: детёныш босса шутит как взрослый. */
function monsterJokeKind(monster) {
  return String(monster || '').replace(/_young$/, '');
}

function templateKey(e) {
  if (e.type === 'fight.win' && e.params?.monster) return `fight_win_${monsterJokeKind(e.params.monster)}`; // у каждого монстра свои
  if (e.type === 'craft.done' && RECIPES[e.params?.recipe]?.skill === 'cooking') return 'cook';
  if (e.type === 'food.poisoned' && e.params?.poison) return `poison_${e.params.poison}`; // у каждого отравления свои шутки
  if (e.type === 'farm.done' && e.params?.op) return `farm_${e.params.op}`;                // сев, полив, жатва — свои
  if (e.type === 'settlement.work' && e.params?.role) return `city_${e.params.role}`;      // дворник, лекарь, стражник
  if (e.type === 'autoplay.work') return `autoplay_work_${e.params?.temperament || 'glutton'}`; // характер на смене
  // Сбор: у каждого ресурса свои шутки (нет своих — общие, см. buildDigest).
  if ((e.type === 'gather.success' || e.type === 'gather.fail') && e.params?.resource) return `${TEMPLATE_KEY[e.type]}_${e.params.resource}`;
  // Стройка: у каждого здания свои шутки (улучшения ратуши — как ратуша).
  if ((e.type === 'build.step' || e.type === 'build.complete') && e.params?.kind) return `${TEMPLATE_KEY[e.type]}_${buildJokeKind(e.params.kind)}`;
  return TEMPLATE_KEY[e.type];
}

function fill(template, params) {
  return String(template).replace(/\{\{(\w+)\}\}/g, (whole, name) => (params[name] === undefined ? whole : String(params[name])));
}

/** Параметры шаблона из записи журнала. */
function entryParams(t, entry, slimeName) {
  const p = entry.params || {};
  return {
    name: escapeHtml(slimeName),
    item: p.food ? t(`item.${p.food}`) : p.item ? t(`item.${p.item}`) : p.resource ? t(`item.${p.resource === 'game' ? 'meat' : p.resource}`)
      : p.recipe ? t(`item.${RECIPES[p.recipe]?.output || p.recipe}`) : '',
    kind: p.kind ? t(`building.${p.kind}`) : '',
    boss: p.boss ? t(`monster.${p.boss}`) : '',
    victim: p.victim ? escapeHtml(p.victim) : p.to_name ? escapeHtml(p.to_name) : '',
    with: p.with ? escapeHtml(p.with) : '',
    knowledge: p.knowledge ? t(`science.k_${p.knowledge}`) : '',
    ...(p.q != null && p.r != null ? coords.params(p) : { x: '', y: '' }),
    quantity: p.quantity ?? 1,
    monster: p.monster ? t(`monster.${p.monster}`) : p.killer ? escapeHtml(p.killer) : '', // в ПК — имя убийцы
    skill: p.skill ? t(`skill.${p.skill}`) : ''
  };
}

/** Вариант шаблона: случайный, но не из недавних (recent пополняется). */
function pickVariant(variants, recent, random) {
  const fresh = variants.map((_, i) => i).filter((i) => !recent.includes(i));
  const pool = fresh.length ? fresh : variants.map((_, i) => i);
  const idx = pool[Math.floor(random() * pool.length)];
  recent.push(idx);
  while (recent.length > DIGEST.recentTemplates) recent.shift();
  return idx;
}

/**
 * Собрать сводку рода.
 * @param {object} p
 * @param {function} p.t перевод на языке игрока (ключ, параметры)
 * @param {function} p.variants (templateKey) → массив шаблонов на языке игрока
 * @param {object[]} p.entries записи журнала за период {slime_id, type, params}
 * @param {{id, name}[]} p.slimes слаймы рода
 * @param {Object<number, {skill, practice}[]>} p.skillsNow навыки сейчас
 * @param {Object<number, Object<string, number>>} p.skillsBefore снимок навыков на прошлой сводке
 * @param {Date} p.since начало периода; p.now — конец; p.offsetMin — часовой пояс
 * @param {Object<string, number[]>} p.recent недавние варианты шаблонов (изменяется)
 * @returns {{ text: string|null, recent: object }}
 */
/**
 * Работники рода (GDD §3.14.7): «💼 работники: Кузнец Буль — 12 ч, выковано: …; оплачено 🪙 ×24».
 * Записи `job.worked` пишутся в журнал хозяина постройки — и свои, и чужие работники.
 */
function workersLine(t, entries) {
  const by = new Map();
  for (const e of entries) {
    if (e.type !== 'job.worked') continue;
    const p = e.params || {};
    const w = by.get(e.slime_id) || { name: p.name, post: p.post, minutes: 0, paid: {}, debt: 0, crafted: {}, extracted: {}, collapsed: 0 };
    w.minutes += Number(p.minutes) || 0;
    if (p.paid) w.paid[p.coin] = (w.paid[p.coin] || 0) + Number(p.paid);
    w.debt = Number(p.debt) || 0; // долг — на конец последней смены
    for (const [k, n] of Object.entries(p.crafted || {})) w.crafted[k] = (w.crafted[k] || 0) + n;
    for (const [k, n] of Object.entries(p.extracted || {})) w.extracted[k] = (w.extracted[k] || 0) + n;
    if (p.collapsed) w.collapsed++;
    by.set(e.slime_id, w);
  }
  if (!by.size) return null;
  const list = (o) => Object.entries(o).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
  const parts = [...by.values()].map((w) => {
    const bits = [t('digest.worker', { post: t(`job.post_${w.post}`), name: escapeHtml(w.name || ''), hours: Math.round(w.minutes / 6) / 10 })];
    if (Object.keys(w.crafted).length) bits.push(t('digest.worker_crafted', { list: list(w.crafted) }));
    if (Object.keys(w.extracted).length) bits.push(t('digest.worker_extracted', { list: list(w.extracted) }));
    if (Object.keys(w.paid).length) bits.push(t('digest.worker_paid', { list: list(w.paid) }));
    if (w.debt) bits.push(t('digest.worker_debt', { n: w.debt }));
    if (w.collapsed) bits.push(t('digest.worker_collapsed'));
    return bits.join('; ');
  });
  return t('digest.workers', { list: parts.join('\n') });
}

/**
 * Указ рода (GDD §3.15.4): «📜 по указу «🏗 Стройка»: слаймов — 4; сдано: дерево ×120». Записи
 * `decree.acted` пишет движок АФК на каждое действие по указу (сдача — со списком сданного).
 */
function decreeLine(t, entries) {
  const by = new Map();
  for (const e of entries) {
    if (e.type !== 'decree.acted') continue;
    const kind = e.params?.kind;
    const d = by.get(kind) || { slimes: new Set(), moved: {} };
    d.slimes.add(e.slime_id);
    for (const [k, n] of Object.entries(e.params?.moved || {})) d.moved[k] = (d.moved[k] || 0) + Number(n);
    by.set(kind, d);
  }
  if (!by.size) return null;
  const list = (o) => Object.entries(o).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
  return [...by].map(([kind, d]) => {
    const parts = [t('digest.decree', { name: `${DECREE_ICONS[kind] || '📜'} ${t(`decree.kind_${kind}`)}`, n: d.slimes.size })];
    if (Object.keys(d.moved).length) parts.push(t('digest.decree_moved', { list: list(d.moved) }));
    return parts.join('; ');
  }).join('\n');
}

function buildDigest({ t, variants, entries, slimes, skillsNow, skillsBefore, since, now, offsetMin, recent = {}, random = Math.random, houseName = null }) {
  const blocks = [];
  const workers = workersLine(t, entries);
  if (workers) blocks.push(workers);
  const decree = decreeLine(t, entries);
  if (decree) blocks.push(decree);
  for (const slime of slimes) {
    const mine = entries.filter((e) => e.slime_id === slime.id && e.type !== 'job.worked' && e.type !== 'decree.acted');
    const growth = (skillsNow[slime.id] || [])
      .map((s) => ({ skill: s.skill, from: Math.floor(skillsBefore[slime.id]?.[s.skill] ?? 0), to: Math.floor(s.practice) }))
      .filter((g) => g.to > g.from);
    if (!mine.length && !growth.length) continue;

    // Заголовок слайма — с характером (GDD §3.5.7): по нему понятно, откуда странности самоиграйки.
    const lines = [t('digest.slime', { name: escapeHtml(slime.name), temperament: t(`temperament.${slime.temperament || 'glutton'}`) })];
    const gathered = {};
    const crafted = {};
    const cooked = {};
    const count = { win: 0, fled: 0, death: 0, walk: 0, sleep: 0, buildSteps: 0, miss: 0, poison: 0, autoplay: 0 };
    const poisons = {};
    // Стройка: заложено, сдано на стройки, действия строителя, достроено.
    const laid = {};
    const delivered = {};
    const built = {};
    const razed = {}; // снесено (GDD §3.9.7)
    for (const e of mine) {
      if (e.type === 'gather.success') gathered[e.params.resource] = (gathered[e.params.resource] || 0) + (e.params.quantity || 1);
      if (e.type === 'craft.done') {
        const r = RECIPES[e.params.recipe];
        const bucket = r?.skill === 'cooking' ? cooked : crafted;
        const out = r?.output || e.params.recipe;
        bucket[out] = (bucket[out] || 0) + (r?.quantity || 1);
      }
      if (e.type === 'fight.win') count.win++;
      if (e.type === 'fight.fled') count.fled++;
      if (e.type === 'hunt.miss') count.miss++;
      if (e.type === 'food.poisoned' || e.type === 'autoplay.visions') { // видения Плуталы — тоже отравление
        count.poison++;
        const kind = e.params?.poison || 'other';
        poisons[kind] = (poisons[kind] || 0) + 1; // по видам: диарея, рвота…
      }
      if (e.type.startsWith('autoplay.')) count.autoplay++;
      if (e.type === 'death') count.death++;
      if (e.type === 'move.arrived') count.walk++;
      if (e.type === 'sleep.done') count.sleep++;
      if (e.type === 'build.site') laid[e.params.kind] = (laid[e.params.kind] || 0) + 1;
      if (e.type === 'build.delivered') {
        for (const [k, n] of Object.entries(e.params.moved || {})) delivered[k] = (delivered[k] || 0) + n;
      }
      if (e.type === 'build.step' || e.type === 'build.complete') count.buildSteps++;
      if (e.type === 'build.complete') built[e.params.kind] = (built[e.params.kind] || 0) + 1;
      if (e.type === 'build.demolished') razed[e.params.kind] = (razed[e.params.kind] || 0) + 1;
    }
    const totals = [];
    const list = (o) => Object.entries(o).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
    if (Object.keys(gathered).length) totals.push(t('digest.gathered', { list: list(gathered) }));
    if (Object.keys(cooked).length) totals.push(t('digest.cooked', { list: list(cooked) }));
    if (Object.keys(crafted).length) totals.push(t('digest.crafted', { list: list(crafted) }));
    if (count.win) totals.push(t('digest.wins', { n: count.win }));
    if (count.fled) totals.push(t('digest.fled', { n: count.fled }));
    if (count.miss) totals.push(t('digest.hunt_miss', { n: count.miss }));
    if (count.poison) {
      const kinds = Object.entries(poisons).map(([k, n]) => {
        const name = k === 'other' ? t('digest.poison_other') : `${POISON_BY_KEY[k]?.icon || '🤢'} ${t(`poison.${k}`)}`;
        return n > 1 ? `${name} ×${n}` : name;
      });
      totals.push(t('digest.poisoned', { list: kinds.join(', ') }));
    }
    if (count.autoplay) totals.push(t(`digest.autoplay_${slime.temperament || 'glutton'}`)); // самоиграйка по характеру (GDD §3.5.7)
    if (count.death) totals.push(t('digest.deaths', { n: count.death }));
    if (count.walk) totals.push(t('digest.walks', { n: count.walk }));
    if (count.sleep) totals.push(t('digest.sleeps', { n: count.sleep }));
    if (totals.length) lines.push(totals.join(' · '));
    const kinds = (o) => Object.entries(o).map(([k, n]) => `${t(`building.${k}`)}${n > 1 ? ` ×${n}` : ''}`).join(', ');
    // Мир: истощил запас (проснулся рейд-босс), победы в рейде и над стражем руин.
    const worldLines = [];
    for (const e of mine) {
      if (e.type === 'world.depleted') {
        worldLines.push(t('digest.depleted', { resource: t(`item.${e.params.resource}`), boss: t(`monster.${e.params.boss}`) }));
      }
      if (e.type === 'raid.win') {
        worldLines.push(t('digest.raid_win', { boss: t(`monster.${e.params.monster}`), item: t(`item.${e.params.item || (e.params.resource === 'game' ? 'meat' : e.params.resource)}`), n: e.params.quantity || 0 }));
      }
      if (e.type === 'raid.trophy') worldLines.push(t('digest.raid_trophy', { boss: t(`monster.${e.params.monster}`), item: t(`item.${e.params.item}`) }));
      if (e.type === 'ruins.win') worldLines.push(t('digest.ruins_win'));
    }
    lines.push(...worldLines);
    const building = [];
    if (Object.keys(laid).length) building.push(t('digest.laid', { list: kinds(laid) }));
    if (Object.keys(delivered).length) building.push(t('digest.delivered', { list: list(delivered) }));
    if (count.buildSteps) building.push(t('digest.build_steps', { n: count.buildSteps }));
    if (Object.keys(built).length) building.push(t('digest.built', { list: kinds(built) }));
    if (Object.keys(razed).length) building.push(t('digest.demolished', { list: kinds(razed) }));
    if (building.length) lines.push(building.join(' · '));

    // Самые «интересные» события — сначала по одному каждого вида, по важности.
    const seen = new Set();
    const candidates = mine
      .filter((e) => templateKey(e))
      .sort((a, b) => (HIGHLIGHT_WEIGHT[b.type] || 0) - (HIGHLIGHT_WEIGHT[a.type] || 0) || random() - 0.5)
      .filter((e) => (seen.has(e.type) ? false : seen.add(e.type)))
      .slice(0, DIGEST.highlights);
    for (const e of candidates) {
      let key = templateKey(e);
      let pool = variants(key);
      if ((!Array.isArray(pool) || !pool.length) && TEMPLATE_KEY[e.type]) { key = TEMPLATE_KEY[e.type]; pool = variants(key); } // нет своих — общие
      if (!Array.isArray(pool) || !pool.length) continue;
      recent[key] = recent[key] || [];
      const idx = pickVariant(pool, recent[key], random);
      lines.push(`<i>${fill(pool[idx], entryParams(t, e, slime.name))}</i>`);
    }
    for (const g of growth) lines.push(t('digest.skill_growth', { skill: t(`skill.${g.skill}`), from: g.from, to: g.to }));
    blocks.push(lines.join('\n'));
  }
  if (!blocks.length) return { text: null, recent };

  const { hour } = localTime(now, offsetMin);
  const titleKey = hour < 12 ? 'digest.title_morning' : hour < 18 ? 'digest.title_day' : 'digest.title_evening';
  const header = t(titleKey, { since: localTime(since, offsetMin).text, house: houseName ? t('digest.of_house', { house: escapeHtml(houseName) }) : '' });
  return { text: [header, ...blocks].join('\n\n'), recent };
}

module.exports = {
  buildJokeKind, monsterJokeKind, workersLine, decreeLine, normalizeSettings, tzOffset, localTime, nextDigestAt, inQuietHours, alertCategory, buildDigest, fill, TEMPLATE_KEY, templateKey, entryParams
};
