import type { Action } from './api';
import type { Params } from './i18n';

// Подписи действий и тексты ошибок — те же ключи локали, что у кнопок и алертов бота
// (src/handlers/screens.js, life-handlers.js): клиенты не расходятся словами.

type T = (key: string, params?: Params) => string;

/** Кружок качества — зеркало QUALITY_ICON из src/constants/items.js (GDD §3.13.3). */
export const QUALITY_ICON: Record<number, string> = { 1: '⚪', 2: '🟢', 3: '🔵', 4: '🔴', 5: '🟠' };

/** Название стопки с качеством: «🫐 Ягоды 🔵» (stackName у бота). */
export function stackName(t: T, typeKey: string, quality: number | null | undefined): string {
  const mark = quality != null ? QUALITY_ICON[quality] : undefined;
  return mark ? `${t(`item.${typeKey}`)} ${mark}` : t(`item.${typeKey}`);
}

/** Подпись кнопки действия — как у инлайн-кнопки бота. */
export function actionLabel(t: T, a: Action): string {
  switch (a.name) {
    case 'stop': return t('menu.btn_stop');
    case 'sleep':
      if (a.shelter) return t('action.sleep_shelter', { kind: t(`building.${a.kind}`) });
      return t(a.hasShelter ? 'action.sleep_rough' : 'action.sleep');
    case 'gather': {
      const mark = !a.inSeason ? ' 🍂' : a.depleted ? ' 🪫' : '';
      return `${t('action.gather', { resource: t(`item.${a.resource}`), minutes: a.minutes })}${mark}`;
    }
    case 'eat': return t('inventory.eat', { item: stackName(t, a.typeKey, a.quality) });
    case 'equip': return t('inventory.equip', { item: t(`item.${a.typeKey}`) });
    case 'unequip': return t('gear.unequip', { item: t(`item.${a.typeKey}`) });
    case 'repair': return t('repair.btn', { item: t(`item.${a.typeKey}`), material: t(`item.${a.material}`), n: a.cost });
    case 'craft': return t('cook.make', { item: `${t(`item.${a.output}`)}${a.quantity > 1 ? ` ×${a.quantity}` : ''}` });
    default: return (a as { name: string }).name;
  }
}

/** Тело запроса для POST /api/action/<name>: параметры действия без подписи. */
export function actionBody(a: Action, slimeId: number | null): Record<string, unknown> {
  const body: Record<string, unknown> = slimeId ? { slimeId } : {};
  switch (a.name) {
    case 'gather': body.resource = a.resource; break;
    case 'eat': case 'equip': case 'repair': body.itemId = a.itemId; break;
    case 'unequip': body.slot = a.slot; break;
    case 'craft': body.recipe = a.recipe; break;
    default: break;
  }
  return body;
}

/** Ключ, по которому React помнит нажатую кнопку. */
export function actionKey(a: Action): string {
  switch (a.name) {
    case 'gather': return `gather:${a.resource}`;
    case 'eat': case 'equip': case 'repair': return `${a.name}:${a.itemId}`;
    case 'unequip': return `unequip:${a.slot}`;
    case 'craft': return `craft:${a.recipe}`;
    default: return a.name;
  }
}

/**
 * Текст ошибки действия по коду сервиса: activity.error_<код> (как алерт бота), путь новичка —
 * tutorial.too_early с номером шага, снаряжение — gear.cannot; прочее — web.error с кодом.
 */
export function actionErrorText(t: T, code: string, details: Record<string, unknown> = {}): string {
  if (code === 'too_early') return t('tutorial.too_early', { n: Number(details.n), total: Number(details.total), step: t(`tutorial.hint_${String(details.step)}`) });
  if (code === 'gear_cannot') return t('gear.cannot');
  const key = `activity.error_${code}`;
  const params: Params = {
    amount: details.amount as number | undefined, min: details.min as number | undefined,
    coin: details.coin ? t(`item.${String(details.coin)}`) : undefined,
    station: details.station ? t(`building.${String(details.station)}`) : undefined,
    knowledge: details.knowledge ? t(`science.k_${String(details.knowledge)}`) : undefined
  };
  const text = t(key, params);
  return text === key ? t('web.error', { code }) : text;
}
