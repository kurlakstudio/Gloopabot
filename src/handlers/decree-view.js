'use strict';

// Указ глазами слайма (GDD §3.15.4): строка на «🟢 Слайме» и «🔨 Делах».

const decreeService = require('../services/decreeService');
const coords = require('../sim/coords');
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
    : ctx.t(`decree.status_${st.status}`);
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
    cells: DECREES.maxCells, food: DECREES.foodGoal, materials: DECREES.materialsGoal,
    recheck: DECREES.rallyRecheckMinutes, skip: DECREES.skipMinutes
  };
  const lines = [ctx.t(`decree.about_${kind}`, params)];
  if (progress?.goal && 'food' in progress) {
    lines.push('', ctx.t('decree.progress_food', { n: progress.food, goal: progress.goal }));
  } else if (progress?.stock) {
    const list = Object.entries(progress.stock).map(([k, n]) => `${ctx.t(`item.${k}`)} ${n}/${progress.goal}`).join(' · ');
    lines.push('', ctx.t('decree.progress_materials', { list }));
  } else if (progress && 'sites' in progress) {
    lines.push('', ctx.t('decree.progress_build', { n: progress.sites }));
  }
  if (kind !== 'rally') lines.push('', ctx.t('decree.about_skip', params));
  return lines.join('\n');
}

module.exports = { decreeLine, decreeLineOf, decreeName, decreeAbout };
