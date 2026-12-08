'use strict';

// Название квеста для доски, «Моих квестов» и шага АФК (GDD §6.5; слой 8b).

const ICON = { deliver: '📦', gather: '⛏', hunt: '🏹', craft: '🔨' };
/** «🏹 Охота: Степной волк ×3» и т. п. */
function questTitle(t, q) {
  const p = q.params;
  const target = q.template === 'hunt' ? t(`monster.${p.monster}`) : t(`item.${p.item}`);
  const quality = q.template === 'craft' ? t('quest.quality_min', { q: t(`quality.${p.quality}`) }) : '';
  return `${ICON[q.template]} ${t(`quest.tpl_${q.template}`)}: ${target} ×${p.n}${quality}`;
}

module.exports = { questTitle, ICON };
