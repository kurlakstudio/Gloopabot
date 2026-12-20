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

/**
 * Подпись кнопки стопки на складе: качество и число — в начале, название — в конце
 * («🟢 ×58 🍄 Печёные грибы»). Telegram обрезает длинную подпись с конца, и раньше пропадали
 * как раз качество и число (пожелание игрока 2026-12-20).
 */
function stackButton(ctx, it, n) {
  const mark = qualityMark(ctx, it.quality);
  return ctx.t('house.btn_stack', { mark: mark ? `${mark} ` : '', n, item: ctx.t(`item.${it.type_key}`) });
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

/**
 * Что даёт снаряжение (GDD §3.13.1): «Натиск +3», «броня 3», «инструмент: Лесозаготовка»,
 * «Горное дело −25 % времени», «шаг по карте −10 % времени». Показывается в сумке и на экране снаряжения — иначе бонусы
 * одежды в игре никому не видны (пожелание игрока 2026-12-12).
 */
function gearBonus(ctx, typeKey) {
  const g = require('../constants/equipment').GEAR[typeKey];
  if (!g) return '';
  const parts = [];
  for (const [action, n] of Object.entries(g.damage || {})) if (n) parts.push(ctx.t('gear.bonus_damage', { skill: ctx.t(`skill.${action}`), n }));
  if (g.armor) parts.push(ctx.t('gear.bonus_armor', { n: g.armor }));
  if (g.tool?.skill) parts.push(ctx.t('gear.bonus_tool', { skill: ctx.t(`skill.${g.tool.skill}`) }));
  for (const [skill, m] of Object.entries(g.gatherSpeed || {})) {
    if (m < 1) parts.push(ctx.t('gear.bonus_speed', { skill: ctx.t(`skill.${skill}`), pct: Math.round((1 - m) * 100) }));
  }
  if (g.moveSpeed && g.moveSpeed < 1) parts.push(ctx.t('gear.bonus_move', { pct: Math.round((1 - g.moveSpeed) * 100) }));
  return parts.join(', ');
}

/** Количество, написанное игроком текстом: целое больше нуля («12», « 5 ») или null. */
function parseQuantity(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

module.exports = { qualityMark, stackName, stackButton, poisonEffect, gearBonus, parseQuantity };
