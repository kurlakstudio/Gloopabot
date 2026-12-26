import type { GearBonus, ItemCategory } from './api';
import type { Params } from './i18n';

// Порядок, фильтр и подписи вещей — зеркало src/sim/itemOrder.js и item-view.js бота (GDD §3.13).

type T = (key: string, params?: Params) => string;
interface Sortable { id: number; typeKey: string; quality: number | null; category: ItemCategory }

export const CATEGORIES: ItemCategory[] = ['food', 'gear', 'raw', 'other'];
export const FILTER_MIN = 8;

const bare = (name: string) => name.replace(/^[^\p{L}\p{N}]+/u, '');

/** Единый порядок: категория → название на языке игрока → качество (лучшее выше). */
export function sortItems<I extends Sortable>(t: T, lang: string, list: I[]): I[] {
  return [...list].sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category)
    || bare(t(`item.${a.typeKey}`)).localeCompare(bare(t(`item.${b.typeKey}`)), lang)
    || (b.quality ?? 0) - (a.quality ?? 0)
    || a.id - b.id);
}

/** Категории для фильтра; короткий список или одна категория — пусто. */
export function filterCategories(list: Sortable[]): ItemCategory[] {
  if (list.length <= FILTER_MIN) return [];
  const has = CATEGORIES.filter((c) => list.some((it) => it.category === c));
  return has.length < 2 ? [] : has;
}

/** «Ягоды — мало, ≈40 из 120»; кончился или не сезон — без числа (GDD §3.6.1). */
export function reserveText(t: T, resource: string, level: string | null, r?: { amount: number; max: number } | null): string {
  const params = { resource: t(`item.${resource}`), level: t(`world.level_${level}`), n: r?.amount, max: r?.max };
  if (!level) return params.resource;
  return t(r && level !== 'depleted' && level !== 'out_of_season' ? 'world.reserve_item_n' : 'world.reserve_item', params);
}

/** «36/40» или «💔 сломано, не действует». */
export function durText(t: T, durability: number | null | undefined, durMax: number | null | undefined): string {
  return (durability ?? 0) <= 0 ? t('gear.broken') : `${durability}/${durMax}`;
}

/** Что даёт снаряжение словами — те же ключи gear.bonus_*, что у gearBonus бота. */
export function bonusText(t: T, b: GearBonus | null | undefined): string {
  if (!b) return '';
  const num = (n: number) => String(n).replace('.', t('common.decimal'));
  const parts: string[] = [];
  for (const [action, n] of Object.entries(b.damage)) if (n) parts.push(t('gear.bonus_damage', { skill: t(`skill.${action}`), n: num(n) }));
  if (b.armor) parts.push(t('gear.bonus_armor', { n: num(b.armor) }));
  if (b.tool) parts.push(t('gear.bonus_tool', { skill: t(`skill.${b.tool}`), n: b.toolSlow ?? 2 }));
  for (const [skill, pct] of Object.entries(b.gatherSpeed)) parts.push(t('gear.bonus_speed', { skill: t(`skill.${skill}`), pct }));
  if (b.moveSpeed) parts.push(t('gear.bonus_move', { pct: b.moveSpeed }));
  for (const p of b.props ?? []) parts.push(t(`gear.prop_${p}`));
  return parts.join(', ');
}
