'use strict';

// Строки о земле для 🗺 и экрана «🏰 Земля» (GDD §3.8.1; техдизайн слоя 7, §3).

const { escapeHtml } = require('../utils/html');

/** «род Липкого Буля 4821» — у рода пока нет своего имени. */
function houseName(ctx, info) {
  return info.house_name ? escapeHtml(info.house_name) : ctx.t('land.house_of', { name: escapeHtml(info.first_slime || '?') });
}

/** Строка владельца для 🗺 и экрана земли. */
function ownerLine(ctx, cell, info) {
  if (cell.is_starter_zone) return ctx.t('land.starter');
  if (!info?.owner_house_id) return ctx.t('land.free');
  const owned = ctx.t('land.owned', { house: houseName(ctx, info), access: accessText(ctx, info) });
  return info.realm_name ? `${owned}\n${ctx.t('land.of_realm', { realm: escapeHtml(info.realm_name) })}` : owned;
}

function accessText(ctx, info) {
  if (info.access === 'toll') return ctx.t('land.access_toll', { amount: info.toll_amount, coin: ctx.t(`item.${info.toll_coin}`) });
  return ctx.t(`land.access_${info.access}`);
}

module.exports = { houseName, ownerLine, accessText };
