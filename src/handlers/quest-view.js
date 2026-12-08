'use strict';

// Название квеста для доски, «Моих квестов» и шага АФК (GDD §6.5; слой 8b).

const ICON = { deliver: '📦', gather: '⛏', hunt: '🏹', craft: '🔨', bounty: '🎯' };
/** «🏹 Охота: Степной волк ×3» и т. п. */
function questTitle(t, q) {
  const p = q.params;
  if (q.template === 'bounty') return `${ICON.bounty} ${t('quest.tpl_bounty')}: ${p.name}`;
  const target = q.template === 'hunt' ? t(`monster.${p.monster}`) : t(`item.${p.item}`);
  const quality = q.template === 'craft' ? t('quest.quality_min', { q: t(`quality.${p.quality}`) }) : '';
  return `${ICON[q.template]} ${t(`quest.tpl_${q.template}`)}: ${target} ×${p.n}${quality}`;
}

module.exports = { questTitle, ICON };
