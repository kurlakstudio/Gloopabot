'use strict';

// Как показывать стопку вещи: эмодзи предмета — в его названии (локали), качество — цветным
// кружком (GDD §3.13.3). В режиме для незрячих рядом с кружком — слово (GDD §8.4).

const { QUALITY_ICON } = require('../constants/items');

/** Кружок качества; в режиме для незрячих — кружок и слово. Без качества — пусто. */
function qualityMark(ctx, quality) {
  const q = Number(quality);
  if (!QUALITY_ICON[q]) return '';
  return ctx.accessible ? `${QUALITY_ICON[q]} ${ctx.t(`quality.${q}`)}` : QUALITY_ICON[q];
}

/** Название стопки с качеством: «🫐 Ягоды 🔵». */
function stackName(ctx, it) {
  const mark = qualityMark(ctx, it.quality);
  return mark ? `${ctx.t(`item.${it.type_key}`)} ${mark}` : ctx.t(`item.${it.type_key}`);
}

/** Эффект отравления вида poisonKey (diarrhea, vomit…) словами, с числами из констант (GDD §3.5.2). */
function poisonEffect(t, poisonKey) {
  const { POISON_BY_KEY } = require('../constants/needs');
  const k = POISON_BY_KEY[poisonKey];
  if (!k) return '';
  return t(`poison.effect_${k.key}`, {
    n: k.fatigue ?? (k.hp != null ? -k.hp : k.slow != null ? Math.round(k.slow * 100) : k.maxStamina != null ? -k.maxStamina : '')
  });
}

module.exports = { qualityMark, stackName, poisonEffect };
