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
    case 'step': return `${ARROWS[a.dir]} ${t(`terrain.${a.terrain}`)}${a.flooded ? '🌊' : ''} ${msText(a.stepMs)}`;
    case 'move': return t('web.map_click_hint');
    case 'goto': return t('web.goto_steps', { n: a.steps });
    case 'waypoint_add': return a.here ? `➕ ${t('slime.wp_here')}` : '➕';
    case 'waypoint_rename': return t('slime.wp_btn_rename');
    case 'waypoint_remove': return t('slime.wp_btn_remove');
    case 'afk_on': return t('afk.btn_on');
    case 'afk_off': return t('afk.btn_off');
    case 'scenario_add': return a.preset === null ? t('web.afk_scenario_new') : a.resource ? t('afk.preset_forage_res', { resource: t(`item.${a.resource}`) }) : t(`afk.preset_${a.preset}`);
    case 'scenario_toggle': return t(a.enabled ? 'afk.btn_disable' : 'afk.btn_enable');
    case 'scenario_up': return t('afk.btn_up');
    case 'scenario_delete': return t('afk.btn_delete');
    case 'scenario_rename': return t('web.afk_rename');
    case 'scenario_repeat': return t(a.repeat ? 'afk.btn_repeat_on' : 'afk.btn_repeat_off');
    case 'step_add': return t('afk.btn_add_step');
    case 'step_delete': return t('afk.btn_del_step', { n: a.index + 1 });
    default: return (a as { name: string }).name;
  }
}

/** Стрелки шага — как у кнопок бота. */
export const ARROWS: Record<string, string> = { nw: '↖️', ne: '↗️', w: '⬅️', e: '➡️', sw: '↙️', se: '↘️' };

/** «м:сс» из миллисекунд (msText у бота). */
export function msText(ms: number | null): string {
  const sec = Math.max(0, Math.round((ms ?? 0) / 1000));
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

/** Имя клетки: «территория · ландшафт (x, y)» или «имя метки (x, y)» (placeName у бота). */
export function placeName(t: T, lang: 'ru' | 'en', c: { xy: { x: number; y: number }; name?: string | null; terrain?: string | null; territory?: { ru: string | null; en: string | null } }): string {
  const xy = `(${c.xy.x}, ${c.xy.y})`;
  if (c.name) return `${c.name} ${xy}`;
  const tr = c.territory ? (lang === 'en' ? c.territory.en || c.territory.ru : c.territory.ru || c.territory.en) : null;
  return `${tr || '—'} · ${t(`terrain.${c.terrain || 'field'}`)} ${xy}`;
}

/** Тело запроса для POST /api/action/<name>: параметры действия без подписи. */
export function actionBody(a: Action, slimeId: number | null): Record<string, unknown> {
  const body: Record<string, unknown> = slimeId ? { slimeId } : {};
  switch (a.name) {
    case 'gather': body.resource = a.resource; break;
    case 'eat': case 'equip': case 'repair': body.itemId = a.itemId; break;
    case 'unequip': body.slot = a.slot; break;
    case 'craft': body.recipe = a.recipe; break;
    case 'step': body.dir = a.dir; break;
    case 'move': body.q = a.q; body.r = a.r; break;
    case 'goto': body.target = a.target; break;
    case 'waypoint_add': body.q = a.q; body.r = a.r; break;
    case 'waypoint_remove': body.id = a.id; break;
    case 'waypoint_rename': body.id = a.id; body.name = a.newName ?? ''; break;
    case 'scenario_add': body.preset = a.preset; body.resource = a.resource ?? null; body.lang = a.lang; break;
    case 'scenario_toggle': case 'scenario_up': case 'scenario_delete': case 'scenario_repeat': body.id = a.id; break;
    case 'scenario_rename': body.id = a.id; body.name = a.newName ?? ''; break;
    case 'scenario_stop_hp': body.id = a.id; body.n = a.n; break;
    case 'scenario_seasons': body.id = a.id; body.seasons = a.seasons; break;
    case 'scenario_stock': body.id = a.id; body.item = a.item ?? null; body.op = a.op; body.n = a.n; break;
    case 'step_add': body.id = a.id; body.steps = a.steps; break;
    case 'step_delete': body.id = a.id; body.index = a.index; break;
    case 'reaction': body.key = a.key; body.value = a.value; break;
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
    case 'step': return `step:${a.dir}`;
    case 'move': return a.q != null ? `move:${a.q},${a.r}` : 'move';
    case 'goto': return `goto:${a.target}`;
    case 'waypoint_add': return `waypoint_add:${a.q},${a.r}`;
    case 'waypoint_rename': case 'waypoint_remove': return `${a.name}:${a.id}`;
    case 'scenario_add': return `scenario_add:${a.preset ?? 'own'}`;
    case 'step_delete': return `step_delete:${a.id}:${a.index}`;
    case 'reaction': return `reaction:${a.key}`;
    default: return 'id' in a ? `${a.name}:${a.id}` : a.name;
  }
}

/**
 * Текст ошибки действия по коду сервиса: activity.error_<код> (как алерт бота), путь новичка —
 * tutorial.too_early с номером шага, снаряжение — gear.cannot; прочее — web.error с кодом.
 */
export function actionErrorText(t: T, code: string, details: Record<string, unknown> = {}): string {
  // Сервер назвал ключ текста (move.error_*, slime.wp_error_*) — он главнее.
  if (typeof details.key === 'string') {
    const missing = Array.isArray(details.missing) ? (details.missing as string[]).map((s) => t(`skill.${s}`)).join(', ') : undefined;
    return t(details.key, { max: details.max as number | undefined, missing });
  }
  if (code === 'bad_step') return t('afk.error_bad_step');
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
