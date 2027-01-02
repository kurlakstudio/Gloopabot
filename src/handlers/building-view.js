'use strict';

const { escapeHtml } = require('../utils/html');
const { shownKind } = require('../sim/building');
const coords = require('../sim/coords');

/**
 * «🏰 Усадьба «Тихий угол»» — вид постройки и её своё название (GDD §3.9.8). Название видит только
 * род-владелец: для чужой постройки передавайте own: false. html: false — подпись кнопки.
 */
function buildingLabel(ctx, b, { own = true, html = true } = {}) {
  const kind = ctx.t(`building.${b.look || shownKind(b)}`); // look — у моделей экранов: замок вместо усадьбы (GDD §3.9.3a)
  if (!own || !b.name) return kind;
  return ctx.t('house.named', { kind, name: html ? escapeHtml(b.name) : b.name });
}

/**
 * Подпись усадьбы в списке мест сбора (указ «Сбор», колокол; GDD §3.15.3): вид по ступени — усадьба,
 * замок, цитадель, дворец — и своё название; нет названия — имя территории. p: { look, name, name_ru, name_en, q, r }.
 */
function rallyManorLabel(ctx, p, territory) {
  return ctx.t('decree.btn_point_manor', { kind: ctx.t(`building.${p.look || 'manor'}`), name: p.name || territory || '—', ...coords.params(p) });
}

module.exports = { buildingLabel, rallyManorLabel };
