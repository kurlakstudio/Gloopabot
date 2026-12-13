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
    case 'house_rename': return t('slimes.btn_house_name');
    case 'slime_emoji': return t('slimes.btn_emoji');
    case 'slime_new': return t('slimes.btn_new');
    case 'site_new':
      if (a.kind === 'hut') return t('land.btn_new_hut');
      if (a.kind === 'manor') return t('land.btn_new_manor');
      return `🏗 ${t(`building.${a.kind}`)}`;
    case 'site_deliver': return t('land.btn_deliver');
    case 'site_cancel': return t('land.btn_cancel');
    case 'build': return t('land.btn_build');
    case 'land_access': return t('land.btn_access');
    case 'land_pk': return t(a.forbidden ? 'pvp.btn_pk_allow' : 'pvp.btn_pk_forbid');
    case 'storage_take': return t('house.btn_take', { item: stackName(t, a.typeKey, a.quality), n: a.quantity ?? a.max });
    case 'storage_put': return `${stackName(t, a.typeKey, a.quality)} ×${a.quantity ?? a.max}`;
    case 'storage_put_all': return t(a.mode === 'nofood' ? 'house.btn_put_all_but_food' : 'house.btn_put_all');
    case 'settle': return t('house.btn_settle');
    case 'rent': return t('house.btn_rent', { price: a.price, coin: t(`item.${a.coin}`) });
    case 'room_price': return t('house.btn_price', { price: a.price ?? '' });
    case 'job_open': return t('job.btn_open');
    case 'job_terms': return t('web.house_job_terms');
    case 'job_order': return t('web.house_job_order');
    case 'job_close': return t('job.btn_close');
    case 'job_apply': return t('job.btn_apply');
    case 'job_decide': return a.accept === false ? `${t('job.btn_reject')}: ${a.slimeName}` : t('job.btn_accept_named', { name: a.slimeName });
    case 'job_hire_own': return t('job.btn_accept_named', { name: a.workerName });
    case 'job_fire': return t('job.btn_fire');
    case 'job_quit': return t('job.btn_quit');
    case 'shift': return t('job.btn_shift');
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
    case 'house_rename': body.name = a.newName ?? ''; break;
    case 'slime_emoji': body.slimeId = a.slimeId; body.emoji = a.emoji ?? null; break;
    case 'slime_new': body.lang = a.lang; break;
    case 'site_new': body.kind = a.kind; break;
    case 'site_deliver': body.id = a.id; if (a.type) { body.type = a.type; body.quantity = a.quantity ?? null; } break;
    case 'site_cancel': case 'build': case 'settle': case 'rent': body.id = a.id; break;
    case 'land_access': body.access = a.access; body.tollCoin = a.tollCoin; body.tollAmount = a.tollAmount; break;
    case 'land_pk': body.forbidden = a.forbidden; break;
    case 'storage_take': case 'storage_put': body.storageId = a.storageId; body.itemId = a.itemId; body.quantity = a.quantity ?? null; break;
    case 'storage_put_all': body.storageId = a.storageId; body.mode = a.mode; break;
    case 'room_price': body.id = a.id; body.coin = a.coin; body.price = a.price; break;
    case 'job_open': body.buildingId = a.buildingId; break;
    case 'job_terms': body.jobId = a.jobId; body.minPractice = a.minPractice ?? null; body.salaryAmount = a.salaryAmount ?? null; break;
    case 'job_order': body.jobId = a.jobId; body.recipe = a.recipe ?? null; body.count = a.count ?? null; break;
    case 'job_close': case 'job_apply': case 'job_fire': body.jobId = a.jobId; break;
    case 'job_decide': body.applicationId = a.applicationId; body.accept = a.accept !== false; break;
    case 'job_hire_own': body.jobId = a.jobId; body.workerId = a.workerId; break;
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
    case 'slime_emoji': return `slime_emoji:${a.slimeId}`;
    case 'site_new': return `site_new:${a.kind}`;
    case 'storage_take': case 'storage_put': return `${a.name}:${a.itemId}`;
    case 'storage_put_all': return `storage_put_all:${a.mode}`;
    case 'land_pk': return `land_pk:${a.forbidden}`;
    case 'job_open': return `job_open:${a.buildingId}`;
    case 'job_terms': case 'job_order': case 'job_close': case 'job_apply': case 'job_fire': return `${a.name}:${a.jobId}`;
    case 'job_decide': return `job_decide:${a.applicationId}:${a.accept !== false}`;
    case 'job_hire_own': return `job_hire_own:${a.workerId}`;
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
    return t(details.key, {
      max: details.max as number | undefined, min: details.min as number | undefined, missing, amount: details.amount as number | undefined,
      name: details.name as string | undefined, coin: details.coin ? t(`item.${String(details.coin)}`) : undefined
    });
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
