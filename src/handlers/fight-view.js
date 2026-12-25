'use strict';

// Сообщение боя: текст раунда и кнопки. Общее для бота (ход игрока) и worker'а (таймаут хода).

const { InlineKeyboard } = require('grammy');
const { MONSTERS, COMBAT } = require('../constants/monsters');
const { escapeHtml } = require('../utils/html');
const { isTired } = require('../sim/combat');
const { monsterJokeKind, fill } = require('../sim/digest');

const ACTION_EMOJI = { melee: '💥', ranged: '💦', block: '🛡', flee: '🏃' };

function fightKeyboard(t) {
  return new InlineKeyboard()
    .text(`${ACTION_EMOJI.melee} ${t('fight.act_melee')}`, 'f:melee')
    .text(`${ACTION_EMOJI.ranged} ${t('fight.act_ranged')}`, 'f:ranged')
    .text(`${ACTION_EMOJI.block} ${t('fight.act_block')}`, 'f:block').row()
    .text(`${ACTION_EMOJI.flee} ${t('fight.act_flee')}`, 'f:flee');
}

function roundLine(t, round) {
  if (!round) return null;
  const line = t('fight.round_line', {
    me: `${ACTION_EMOJI[round.slimeAction]} ${t(`fight.act_${round.slimeAction}`)}`,
    it: `${ACTION_EMOJI[round.monsterAction]} ${t(`fight.act_${round.monsterAction}`)}`,
    dealt: round.damageToMonster,
    taken: round.damageToSlime
  });
  // Выбранный ход заменён блоком — не хватило выносливости (GDD §3.12.2): говорим об этом прямо.
  return round.wanted ? `${line}\n${t('fight.no_stamina', { action: t(`fight.act_${round.wanted}`) })}` : line;
}

/** Выносливости хватает только на блок (дешевле любой атаки). */
function onlyBlock(stamina) {
  return stamina != null && isTired(stamina);
}

/**
 * Шутка исхода боя — те же, что в сводке: победа — своя у каждого монстра (нет своих — общие),
 * бегство и гибель — общие. Строка «<i>…</i>» или null.
 */
function outcomeJoke(t, keys, params, random = Math.random) {
  for (const key of keys) {
    const pool = t(key);
    if (Array.isArray(pool) && pool.length) return `<i>${fill(pool[Math.floor(random() * pool.length)], params)}</i>`;
  }
  return null;
}

/**
 * @param {function} t перевод на языке игрока
 * @param {object} p { name, monster, outcome, activity, round, hp, hpMax, stamina?, staminaMax?, loot, mastered }
 * @returns {{ text: string, keyboard: InlineKeyboard|undefined }}
 */
function renderFight(t, p, random = Math.random) {
  const monsterName = t(`monster.${p.monster}`);
  const lines = [];
  const jokeParams = { name: escapeHtml(p.name), monster: monsterName };
  const joke = (...keys) => { const j = outcomeJoke(t, keys, jokeParams, random); if (j) lines.push(j); };
  const rl = roundLine(t, p.round);
  if (p.outcome === 'continue' || p.outcome === 'start') {
    const act = p.activity;
    lines.push(t('fight.title', { name: escapeHtml(p.name), monster: monsterName, round: act.round }));
    const bars = {
      hp: Math.round(p.hp), hpMax: Math.round(p.hpMax), mhp: Math.max(0, act.monster_hp), mhpMax: act.monster_max || MONSTERS[p.monster].hp
    };
    // Старые сообщения ленты — без выносливости: тогда прежняя строка.
    lines.push(p.stamina == null ? t('fight.bars', bars)
      : t('fight.bars_stamina', { ...bars, stamina: Math.floor(p.stamina), staminaMax: Math.round(p.staminaMax) }));
    if (rl) lines.push(rl);
    if (onlyBlock(p.stamina)) lines.push(t('fight.low_stamina', { attack: COMBAT.staminaCost.melee, restore: COMBAT.tiredBlockRestore }));
    lines.push(t('fight.habit_hint'));
    lines.push(t('fight.choose', { seconds: COMBAT.manualTurnSeconds }));
    return { text: lines.join('\n'), keyboard: fightKeyboard(t) };
  }
  if (rl) lines.push(rl);
  if (p.outcome === 'win') {
    const loot = (p.loot || []).map((l) => `${t(`item.${l.typeKey}`)} ×${l.quantity}`).join(', ') || '—';
    lines.push(t('fight.win', { name: escapeHtml(p.name), monster: monsterName, loot }));
    joke(`journal.fight_win_${monsterJokeKind(p.monster)}`, 'journal.fight_win');
  } else if (p.outcome === 'raid_over') {
    lines.push(t('raid.over', { name: escapeHtml(p.name), monster: monsterName }));
  } else if (p.outcome === 'fled') {
    // Продержался против пня до конца — ушёл с добычей (GDD §3.5.7).
    if (p.loot?.length) {
      const loot = p.loot.map((l) => `${t(`item.${l.typeKey}`)} ×${l.quantity}`).join(', ');
      lines.push(t('fight.held_out', { name: escapeHtml(p.name), monster: monsterName, loot }));
    } else {
      lines.push(t('fight.fled', { name: escapeHtml(p.name), monster: monsterName }));
      joke('journal.fight_fled');
    }
  } else if (p.outcome === 'dead') {
    lines.push(t('fight.dead', { name: escapeHtml(p.name), monster: monsterName }));
    joke('journal.death');
    // Что именно потеряно (20 % стопок ресурсов) и как износилось надетое (−10 % прочности).
    const lost = (p.lost || []).map((l) => `${t(`item.${l.typeKey}`)} ×${l.quantity}`).join(', ');
    const worn = (p.worn || []).map((w) => `${t(`item.${w.typeKey}`)} ${w.from} → ${w.to}`).join(', ');
    lines.push(lost ? t('fight.dead_lost', { list: lost }) : t('fight.dead_nothing_lost'));
    if (worn) lines.push(t('fight.dead_worn', { list: worn }));
  }
  for (const skill of p.mastered || []) lines.push(t('skill.mastered', { name: escapeHtml(p.name), skill: t(`skill.${skill}`) }));
  // Итог охоты — сразу «Охотиться ещё». После гибели охотиться нельзя до воскрешения (GDD §3.6),
  // поэтому там — «Открыть экран» (как в итоге PvP): на нём срок воскрешения.
  const keyboard = p.outcome === 'dead'
    ? new InlineKeyboard().text(t('slime.btn_open'), 's:open')
    : new InlineKeyboard().text(t('fight.btn_hunt_again'), 'a:hunt');
  return { text: lines.join('\n'), keyboard };
}

module.exports = { renderFight, fightKeyboard, outcomeJoke, onlyBlock };
