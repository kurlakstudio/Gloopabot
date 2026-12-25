'use strict';

const { escapeHtml } = require('../utils/html');

/**
 * «🏰 Усадьба «Тихий угол»» — вид постройки и её своё название (GDD §3.9.8). Название видит только
 * род-владелец: для чужой постройки передавайте own: false. html: false — подпись кнопки.
 */
function buildingLabel(ctx, b, { own = true, html = true } = {}) {
  const kind = ctx.t(`building.${b.kind}`);
  if (!own || !b.name) return kind;
  return ctx.t('house.named', { kind, name: html ? escapeHtml(b.name) : b.name });
}

module.exports = { buildingLabel };
