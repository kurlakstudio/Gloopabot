'use strict';

// «📖 Последние дела» слайма (GDD §8.3): запись журнала → короткая строка без шуток. Чистые функции:
// бот и сайт подставляют тексты сами. Запись = { key, params, keys, names, lists }:
// keys — параметры-ключи локали, names — имена от игроков (бот экранирует), lists — предметы.

const { RECIPES } = require('../constants/recipes');
const { MILESTONES } = require('../constants/skills');
const coords = require('./coords');

const itemKey = (type) => `item.${type === 'game' ? 'meat' : type}`;
const outputOf = (recipe) => itemKey(RECIPES[recipe]?.output || recipe);
/** Предметы записи — в разных записях по-разному: [{ item | typeKey | type_key, quantity }] или { вид: число }. */
function stacks(list) {
  if (!list) return [];
  if (!Array.isArray(list)) return Object.entries(list).map(([typeKey, n]) => ({ typeKey, quantity: Number(n) }));
  const sum = {};
  for (const x of list) {
    const type = x.typeKey || x.type_key || x.item || x.type;
    if (type) sum[type] = (sum[type] || 0) + (Number(x.quantity) || 1); // стопки разного качества — вместе
  }
  return stacks(sum);
}
const at = (p) => (p.q != null && p.r != null ? coords.params(p) : { x: '?', y: '?' });

/** Вид записи журнала → её строка. Вида нет в списке — в «Последних делах» не показывается. */
const ENTRIES = {
  'gather.success': (p) => ({ key: 'gather', params: { n: p.quantity ?? 1 }, keys: { item: itemKey(p.resource) } }),
  'gather.fail': (p) => ({ key: 'gather_fail', keys: { item: itemKey(p.resource) } }),
  'craft.done': (p) => ({ key: 'craft', params: { n: RECIPES[p.recipe]?.quantity || 1 }, keys: { item: outputOf(p.recipe) } }),
  'repair.done': (p) => ({ key: 'repair', keys: { item: itemKey(p.item) } }),
  'sleep.done': (p) => ({ key: p.work ? 'sleep_work' : p.shelter ? 'sleep_shelter' : 'sleep' }),
  'move.arrived': (p) => ({ key: 'move', params: at(p) }),
  'fight.win': (p) => ({ key: stacks(p.loot).length ? 'fight_win_loot' : 'fight_win', keys: { monster: `monster.${p.monster}` }, lists: { loot: stacks(p.loot) } }),
  'fight.fled': (p) => (stacks(p.loot).length
    ? { key: 'fight_held_out', keys: { monster: `monster.${p.monster}` }, lists: { loot: stacks(p.loot) } }
    : { key: 'fight_fled', keys: { monster: `monster.${p.monster}` } }),
  'hunt.miss': () => ({ key: 'hunt_miss' }),
  'hunt.boss_met': (p) => ({ key: 'boss_met', keys: { monster: `monster.${p.monster}` } }),
  death: (p) => (p.killer ? { key: 'death_pk', names: { killer: p.killer } } : p.monster ? { key: 'death', keys: { monster: `monster.${p.monster}` } } : { key: 'death_plain' }),
  revive: () => ({ key: 'revive' }),
  'raid.win': (p) => ({ key: 'raid_win', params: { n: p.quantity || 0 }, keys: { monster: `monster.${p.monster}`, item: itemKey(p.item || p.resource) } }),
  'raid.trophy': (p) => ({ key: 'raid_trophy', keys: { monster: `monster.${p.monster}`, item: itemKey(p.item) } }),
  'ruins.win': () => ({ key: 'ruins_win' }),
  'world.depleted': (p) => ({ key: 'depleted', keys: { item: `item.${p.resource}`, monster: `monster.${p.boss}` } }),
  'build.site': (p) => ({ key: 'build_site', keys: { kind: `building.${p.kind}` } }),
  'build.delivered': (p) => ({ key: 'build_delivered', keys: { kind: `building.${p.kind}` }, lists: { list: stacks(p.moved) } }),
  'build.step': (p) => ({ key: 'build_step', keys: { kind: `building.${p.kind}` } }),
  'build.complete': (p) => ({ key: 'build_complete', keys: { kind: `building.${p.kind}` } }),
  'build.demolished': (p) => ({ key: 'build_demolished', keys: { kind: `building.${p.kind}` } }),
  'farm.done': (p) => ({ key: 'farm', keys: { op: `farm.op_${p.op}` } }),
  'settlement.work': (p) => ({ key: `city_${p.role}` }),
  'job.worked': (p) => ({ key: 'job', params: { hours: Math.round((Number(p.minutes) || 0) / 6) / 10 }, keys: { post: `job.post_${p.post}` } }),
  'science.research': (p) => ({ key: 'research', keys: { knowledge: `science.k_${p.knowledge}` } }),
  'book.read': (p) => ({ key: 'book_read', params: { milestone: MILESTONES[p.milestone] ?? '' }, keys: { skill: `skill.${p.skill}` } }),
  'book.write': (p) => ({ key: 'book_write', params: { milestone: MILESTONES[p.milestone] ?? '' }, keys: { skill: `skill.${p.skill}` } }),
  'book.copy': (p) => ({ key: 'book_copy', params: { milestone: MILESTONES[p.milestone] ?? '' }, keys: { skill: `skill.${p.skill}` } }),
  'skill.mastered': (p) => ({ key: 'mastered', keys: { skill: `skill.${p.skill}` } }),
  'food.poisoned': (p) => ({ key: 'poisoned', keys: { item: itemKey(p.food), poison: `poison.${p.poison}` } }),
  'temperament.changed': (p) => ({ key: 'temperament', keys: { from: `temperament.${p.from}`, to: `temperament.${p.to}` } }),
  'item.dropped': (p) => ({ key: 'dropped', params: { n: p.quantity ?? 1 }, keys: { item: itemKey(p.item) } }),
  'pvp.kill': (p) => ({ key: 'pvp_kill', names: { victim: p.victim || '?' } }),
  'pvp.attacked': (p) => ({ key: 'pvp_attacked', names: { with: p.with || '?' } }),
  'pvp.was_attacked': (p) => ({ key: 'pvp_was_attacked', names: { with: p.with || '?' } }),
  'banditry.done': (p) => ({ key: stacks(p.taken).length ? 'banditry' : 'banditry_empty', keys: { kind: `building.${p.kind}` }, lists: { list: stacks(p.taken) } }),
  'road.build': (p) => ({ key: 'road_build', params: at(p) }),
  'road.repair': (p) => ({ key: 'road_repair', params: at(p) }),
  'road.break': (p) => ({ key: 'road_break', params: at(p) }),
  'war.siege': (p) => ({ key: 'siege', params: { damage: p.damage || 0 } }),
  'trade.done': (p) => ({ key: 'trade', names: { with: p.with || '?' } }),
  'market.listed': (p) => ({ key: 'market_listed', params: { n: p.quantity ?? 1 }, keys: { item: itemKey(p.item) } }),
  'quest.done': () => ({ key: 'quest' }),
  'afk.on': () => ({ key: 'afk_on' }),
  'autoplay.on': () => ({ key: 'autoplay_on' }),
  'autoplay.wander': (p) => ({ key: 'wander', params: at(p) }),
  'autoplay.snore': (p) => ({ key: 'snore', keys: { monster: `monster.${p.monster}` } }),
  'autoplay.stump': () => ({ key: 'stump' }),
  'autoplay.boom': (p) => ({ key: 'boom', keys: { item: outputOf(p.recipe) } }),
  'autoplay.invent': (p) => ({ key: 'invent', keys: { item: outputOf(p.recipe) } }),
  'autoplay.river': () => ({ key: 'river' }),
  'autoplay.junk': (p) => ({ key: 'junk', keys: { item: itemKey(p.item) } }),
  'autoplay.dropped': (p) => ({ key: 'lost_item', params: { n: p.quantity ?? 1 }, keys: { item: itemKey(p.item) } }),
  'autoplay.lost': () => ({ key: 'lost' }),
  'autoplay.souvenir': (p) => ({ key: 'souvenir', keys: { item: itemKey(p.item) } }),
  'autoplay.sang': (p) => ({ key: 'sang', names: { to: p.to_name || '?' } }),
  'autoplay.sang_stump': () => ({ key: 'sang_stump' }),
  'autoplay.fled': (p) => ({ key: 'coward', keys: { monster: `monster.${p.monster}` } }),
  'autoplay.raw': () => ({ key: 'raw' }),
  'autoplay.visions': () => ({ key: 'visions' }),
  'autoplay.strayed': (p) => ({ key: 'strayed', params: at(p) })
};

/** Виды записей, которые показываются (для выборки из журнала). */
const DIARY_TYPES = Object.freeze(Object.keys(ENTRIES));

/** Строка записи журнала { type, params } или null — такой вид не показывается. */
function diaryEntry(entry) {
  const make = ENTRIES[entry.type];
  if (!make) return null;
  const e = make(entry.params || {});
  return { key: `diary.${e.key}`, params: e.params || {}, keys: e.keys || {}, names: e.names || {}, lists: e.lists || {} };
}

/** Текст строки: t(ключ, параметры), escape — для имён от игроков. */
function diaryText(t, e, escape = (s) => s) {
  const params = { ...e.params };
  for (const [k, key] of Object.entries(e.keys)) params[k] = t(key);
  for (const [k, name] of Object.entries(e.names)) params[k] = escape(name);
  for (const [k, list] of Object.entries(e.lists)) params[k] = list.map((x) => `${t(`item.${x.typeKey}`)} ×${x.quantity}`).join(', ');
  return t(e.key, params);
}

module.exports = { stacks, diaryEntry, diaryText, DIARY_TYPES };
