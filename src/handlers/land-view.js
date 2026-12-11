'use strict';

// Строки о земле для 🗺 и экрана «🏰 Земля» (GDD §3.8.1; техдизайн слоя 7, §3).

const { escapeHtml } = require('../utils/html');
const realm = require('../repositories/realm');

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

/**
 * Чья постройка или стройка: «твой род» / «род «имя»» (баг 2026-12-11: в стартовой зоне рядом
 * стоят одинаковые шалаши разных родов). html — экранировать имя (текст), иначе как есть (кнопка).
 */
async function whose(db, ctx, b, houseId, { html = true } = {}) {
  if (b.house_id === houseId) return ctx.t('land.whose_mine');
  const label = b.house_name || b.first_slime || await realm.houseLabel(db, b.house_id);
  return ctx.t('land.whose', { house: html ? escapeHtml(label) : label });
}

module.exports = { houseName, ownerLine, accessText, whose };
