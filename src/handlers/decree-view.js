'use strict';

// Указ глазами слайма (GDD §3.15.4): строка на «🟢 Слайме» и «🔨 Делах».

const decreeService = require('../services/decreeService');
const coords = require('../sim/coords');
const { slimeLabel } = require('../sim/slime-tag');
const { escapeHtml } = require('../utils/html');
const { DECREES } = require('../constants/decrees');

/** «🏗 Стройка» — название указа со значком. */
function decreeName(ctx, kind) {
  return `${DECREES.icons[kind]} ${ctx.t(`decree.kind_${kind}`)}`;
}

/** «📜 Указ: 🏗 Стройка — выполняет» / «— пропускает: …» / «— 🙉 вне указов»; указа нет — null. */
function decreeLineOf(ctx, st) {
  if (!st) return null;
  const params = { name: decreeName(ctx, st.kind), ...(st.point ? coords.params(st.point) : {}) };
  const base = ctx.t(st.kind === 'rally' && st.point ? 'decree.line_rally' : 'decree.line', params);
  const tail = st.status === 'skip'
    ? ctx.t('decree.status_skip', { reason: ctx.t(`decree.reason_${st.reason}`) })
    // «Сбор»: слайм просто стоит — подсказка, как вернуть сценарии (обращение игрока 2027-01-02).
    : ctx.t(st.kind === 'rally' && st.status === 'busy' ? 'decree.status_busy_rally' : `decree.status_${st.status}`);
  return `${base} — ${tail}`;
}

async function decreeLine(db, ctx, slime, now = new Date()) {
  return decreeLineOf(ctx, await decreeService.statusFor(db, slime, now));
}

/**
 * Описание действующего указа для экрана «📜 Указ» (GDD §3.15.4): что делают слаймы, по шагам,
 * когда пропускают, и насколько род близок к цели (progress — decreeService.progressFor).
 */
function decreeAbout(ctx, kind, progress = null) {
  const params = {
    border: DECREES.borderCells, food: DECREES.foodGoal, materials: DECREES.materialsGoal,
    recheck: DECREES.rallyRecheckMinutes, skip: DECREES.skipMinutes,
    weapon: ctx.t(`item.${DECREES.bossGear.weapon}`), armor: ctx.t(`item.${DECREES.bossGear.armor}`)
  };
  const lines = [ctx.t(`decree.about_${kind}`, params)];
  const now = decreeProgress(ctx, progress);
  if (now) lines.push('', now);
  if (kind !== 'rally') lines.push('', ctx.t('decree.about_skip', params));
  return lines.join('\n');
}

/**
 * Кто пойдёт по указу и кто нет (GDD §3.15.4); list — decreeService.previewFor. Указ уже действует
 * (active) — свободные подключатся, как обычно, через час простоя.
 */
function decreeWho(ctx, list, active = false) {
  const label = ({ slime }) => escapeHtml(slimeLabel(slime));
  const lines = [ctx.t('decree.who_title')];
  const statusOf = (x) => (active && x.status === 'join' ? 'later' : x.status);
  for (const status of ['go', 'join', 'later']) {
    const who = list.filter((x) => statusOf(x) === status);
    if (who.length) lines.push(ctx.t(`decree.who_${status}`, { n: who.length, list: who.map(label).join(', ') }));
  }
  const skip = new Map();
  for (const x of list.filter((y) => y.status === 'skip')) skip.set(x.reason, [...(skip.get(x.reason) || []), label(x)]);
  if (skip.size) lines.push(ctx.t('decree.who_skip', { n: list.filter((x) => x.status === 'skip').length }));
  for (const [reason, names] of skip) lines.push(ctx.t('decree.who_skip_line', { reason: ctx.t(`decree.reason_${reason}`), list: names.join(', ') }));
  return lines;
}

/** «Сейчас: еды на складах — 40/100» и т. п. (progress — decreeService.progressFor); нечего — null. */
function decreeProgress(ctx, progress) {
  if (progress?.goal && 'food' in progress) return ctx.t('decree.progress_food', { n: progress.food, goal: progress.goal });
  if (progress?.stock) {
    const list = Object.entries(progress.stock).map(([k, n]) => `${ctx.t(`item.${k}`)} ${n}/${progress.goal}`).join(' · ');
    return ctx.t('decree.progress_materials', { list });
  }
  if (progress && 'sites' in progress) return ctx.t('decree.progress_build', { n: progress.sites, broken: progress.broken || 0 });
  if (progress && 'bosses' in progress) return ctx.t('decree.progress_boss', { n: progress.bosses });
  return null;
}

module.exports = { decreeLine, decreeLineOf, decreeName, decreeAbout, decreeProgress, decreeWho };
