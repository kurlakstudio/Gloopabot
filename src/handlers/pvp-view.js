'use strict';

// Сообщение боя слайма со слаймом (слой 8c): общее для бота и worker'а.

const { InlineKeyboard } = require('grammy');
const { COMBAT } = require('../constants/monsters');
const { escapeHtml } = require('../utils/html');
const { outcomeJoke } = require('./fight-view');

const EMOJI = { melee: '💥', ranged: '💦', block: '🛡', flee: '🏃' };

function keyboard(t) {
  return new InlineKeyboard()
    .text(`${EMOJI.melee} ${t('fight.act_melee')}`, 'p:melee')
    .text(`${EMOJI.ranged} ${t('fight.act_ranged')}`, 'p:ranged')
    .text(`${EMOJI.block} ${t('fight.act_block')}`, 'p:block').row()
    .text(`${EMOJI.flee} ${t('fight.act_flee')}`, 'p:flee');
}

/**
 * « (род «Имя»)» / « (безфамильный)» за именем соперника (GDD §6.3.1). Старые снимки без
 * themHouse — без подписи.
 */
function houseSuffix(t, s) {
  if (s.themHouse === undefined) return '';
  return ` ${houseTag(t, s.themHouse)}`;
}

/** «(род «Имя»)» или «(безфамильный)»; html — экранировать имя (текст), иначе как есть (кнопка). */
function houseTag(t, name, { html = true } = {}) {
  if (!name) return t('pvp.house_nameless');
  return t('pvp.house', { house: html ? escapeHtml(name) : name });
}

/** Итог победы: с добычей, без неё или (старый снимок) — без перечня. */
function wonKey(loot) {
  if (!loot) return 'pvp.outcome_won';
  return loot.length ? 'pvp.outcome_won_loot' : 'pvp.outcome_won_empty';
}

/**
 * @param {function} t перевод
 * @param {object} s снимок боя (pvpService.snapshot): me, them, myHp, myMax, theirHp, theirMax, round, last, side, outcome,
 *   loot — [{ item, quantity }], что забрал победитель (в старых снимках нет)
 */
function renderPvp(t, s, random = Math.random) {
  const lines = [t('pvp.title', { me: escapeHtml(s.me), them: escapeHtml(s.them) }) + houseSuffix(t, s)];
  lines.push(t('pvp.bars', { hp: s.myHp, hpMax: s.myMax, thp: s.theirHp, thpMax: s.theirMax }));
  if (s.last) {
    const mine = s.side === 'a' ? s.last.aAction : s.last.bAction;
    const theirs = s.side === 'a' ? s.last.bAction : s.last.aAction;
    lines.push(t('pvp.round_line', {
      me: `${EMOJI[mine]} ${t(`fight.act_${mine}`)}`, it: `${EMOJI[theirs]} ${t(`fight.act_${theirs}`)}`,
      dealt: s.side === 'a' ? s.last.toB : s.last.toA, taken: s.side === 'a' ? s.last.toA : s.last.toB
    }));
  }
  if (s.crime && s.side === 'a' && s.round <= 2 && !s.outcome) lines.push(t('pvp.crime'));
  if (s.outcome) {
    const won = (s.outcome === 'a_won' && s.side === 'a') || (s.outcome === 'b_won' && s.side === 'b');
    const key = ['fled', 'draw'].includes(s.outcome) ? `pvp.outcome_${s.outcome}` : won ? wonKey(s.loot) : 'pvp.outcome_lost';
    const loot = (s.loot || []).map((l) => `${t(`item.${l.item}`)} ×${l.quantity}`).join(', ');
    lines.push(t(key, { them: escapeHtml(s.them), loot }));
    if (key === 'pvp.outcome_lost' && loot) lines.push(t('pvp.lost_loot', { them: escapeHtml(s.them), loot }));
    // Шутка исхода — из тех же, что в сводке: победа — «ПК», поражение — гибель, бегство — бегство.
    const pool = s.outcome === 'fled' ? 'journal.fight_fled' : s.outcome === 'draw' ? null : won ? 'journal.pvp_kill' : 'journal.death';
    const joke = pool && outcomeJoke(t, [pool], { name: escapeHtml(s.me), victim: escapeHtml(s.them), monster: escapeHtml(s.them) }, random);
    if (joke) lines.push(joke);
    return { text: lines.join('\n'), keyboard: new InlineKeyboard().text(t('slime.btn_open'), 's:open') };
  }
  // Ход уже выбран — кнопок хода нет: ждём соперника, остаток срока и «Обновить».
  if (s.myAction) {
    lines.push(t('pvp.waiting_line', { round: s.round, action: `${EMOJI[s.myAction]} ${t(`fight.act_${s.myAction}`)}` }));
    if (s.secondsLeft != null) lines.push(t('pvp.seconds_left', { seconds: s.secondsLeft }));
    return { text: lines.join('\n'), keyboard: new InlineKeyboard().text(t('pvp.btn_refresh'), 'p:r') };
  }
  lines.push(t('pvp.choose', { round: s.round, seconds: COMBAT.manualTurnSeconds }));
  return { text: lines.join('\n'), keyboard: keyboard(t) };
}

module.exports = { renderPvp, houseTag };
