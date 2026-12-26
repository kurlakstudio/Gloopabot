'use strict';

const { escapeHtml } = require('../utils/html');
const { shownKind } = require('../sim/building');

/**
 * «🏰 Усадьба «Тихий угол»» — вид постройки и её своё название (GDD §3.9.8). Название видит только
 * род-владелец: для чужой постройки передавайте own: false. html: false — подпись кнопки.
 */
function buildingLabel(ctx, b, { own = true, html = true } = {}) {
  const kind = ctx.t(`building.${b.look || shownKind(b)}`); // look — у моделей экранов: замок вместо усадьбы (GDD §3.9.3a)
  if (!own || !b.name) return kind;
  return ctx.t('house.named', { kind, name: html ? escapeHtml(b.name) : b.name });
}

module.exports = { buildingLabel };
