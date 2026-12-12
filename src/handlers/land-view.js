'use strict';

// Строки о земле для 🗺 и экрана «🏰 Земля» (GDD §3.8.1; техдизайн слоя 7, §3).

const { escapeHtml } = require('../utils/html');
const realm = require('../repositories/realm');

/** Имя рода-владельца; у рода без имени — «безфамильный» (GDD §3.7). */
function houseName(ctx, info) {
  return info.house_name ? escapeHtml(info.house_name) : ctx.t(realm.NAMELESS_KEY);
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
  const name = 'house_name' in b ? b.house_name : (await realm.getHouse(db, b.house_id))?.name;
  if (!name) return ctx.t('common.house_nameless_full'); // род без имени — «безфамильный» (GDD §3.7)
  return ctx.t('land.whose', { house: html ? escapeHtml(name) : name });
}

module.exports = { houseName, ownerLine, accessText, whose };
