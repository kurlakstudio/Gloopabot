'use strict';

// Как показывать стопку вещи: эмодзи предмета — в его названии (локали), качество — цветным
// кружком (GDD §3.13.3). В режиме для незрячих рядом с кружком — слово (GDD §8.4).

const { QUALITY_ICON } = require('../constants/items');
const { GATHER_RULES } = require('../constants/gathering');
const { sortItems, filterCategories } = require('../sim/itemOrder');
const { GEAR } = require('../constants/equipment');
const { effects, shownDurability, maxDurability } = require('../sim/equipment');
const { slowKeys } = require('../sim/gathering');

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
 * одежды в игре никому не видны (пожелание игрока 2026-12-12). Числа — с учётом качества; без него
 * (рецепт) — как у ⚪.
 */
function gearBonus(ctx, typeKey, quality = 1) {
  if (!GEAR[typeKey]) return '';
  const e = effects(typeKey, quality);
  const cut = (m) => Math.round((1 - m) * 100);
  const n = (x) => String(x).replace('.', ctx.t('common.decimal'));
  const parts = [];
  for (const [action, x] of Object.entries(e.damage)) if (x) parts.push(ctx.t('gear.bonus_damage', { skill: ctx.t(`skill.${action}`), n: n(x) }));
  if (e.armor) parts.push(ctx.t('gear.bonus_armor', { n: n(e.armor) }));
  if (e.tool) parts.push(ctx.t('gear.bonus_tool', { skill: ctx.t(`skill.${e.tool}`), n: GATHER_RULES.noToolSlowdown }));
  for (const [skill, m] of Object.entries(e.gatherSpeed)) {
    if (m < 1) parts.push(ctx.t('gear.bonus_speed', { skill: ctx.t(`skill.${skill}`), pct: cut(m) }));
  }
  if (e.moveSpeed < 1) parts.push(ctx.t('gear.bonus_move', { pct: cut(e.moveSpeed) }));
  for (const p of e.props) parts.push(ctx.t(`gear.prop_${p}`));
  return parts.join(', ');
}

/** Прочность словами: «36/40» или «💔 сломано, не действует» (GDD §3.13.1). */
function durText(t, durability, durMax) {
  return Number(durability) <= 0 ? t('gear.broken') : `${durability}/${durMax}`;
}

/** Вещи в едином порядке: категория, название на языке игрока, качество (GDD §3.13.2). */
function sortedItems(ctx, list) {
  return sortItems(list, (k) => ctx.t(`item.${k}`), ctx.lang);
}

/** Строка стопки склада; у снаряжения — прочность и что даёт (GDD §3.13.1). */
function stackLine(ctx, it) {
  const base = `• ${stackName(ctx, it)} ×${it.quantity}`;
  if (it.durability == null || !GEAR[it.type_key]) return base;
  return `${base} — ${durText(ctx.t, shownDurability(it.durability), maxDurability(it))} · ${gearBonus(ctx, it.type_key, it.quality)}`;
}

/** Ряд кнопок категорий; cb(категория|null) — callback-данные. Нечего делить — ряда нет. */
function filterRow(ctx, kb, list, current, cb) {
  const cats = filterCategories(list);
  if (!cats.length) return;
  for (const c of [null, ...cats]) kb.text(`${c === current ? '• ' : ''}${ctx.t(`inventory.cat_${c || 'all'}`)}`, cb(c));
  kb.row();
}

/** «нет кирки, запас скуден» — почему добыча дольше обычного (GDD §3.6.1). */
function slowText(t, resource, slow) {
  return slowKeys(resource, slow).map((k) => t(k)).join(', ');
}

/** Количество, написанное игроком текстом: целое больше нуля («12», « 5 ») или null. */
function parseQuantity(text) {
  const s = String(text ?? '').trim();
  if (!/^\d{1,9}$/.test(s)) return null;
  const n = Number(s);
  return n > 0 ? n : null;
}

module.exports = { qualityMark, stackName, stackButton, poisonEffect, gearBonus, durText, sortedItems, stackLine, filterRow, slowText, parseQuantity };
