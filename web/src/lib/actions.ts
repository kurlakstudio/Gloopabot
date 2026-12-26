import type { Action, BuildGroup } from './api';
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
      if (a.shelter) return t(a.work ? 'action.sleep_work' : 'action.sleep_shelter', { kind: t(`building.${a.kind}`) });
      return t(a.hasShelter ? 'action.sleep_rough' : 'action.sleep');
    case 'bed': return t(`bed.btn_${a.where}`, { kind: t(`building.${a.kind}`), steps: a.steps, time: a.time });
    case 'hold': return t(a.on ? 'slime.btn_hold_on' : 'slime.btn_hold_off');
    case 'gather': {
      const mark = !a.inSeason ? ' 🍂' : a.depleted ? ' 🪫' : '';
      return `${t('action.gather', { resource: t(`item.${a.resource}`), minutes: a.minutes, chance: a.chance })}${mark}`;
    }
    case 'eat': return t('inventory.eat', { item: stackName(t, a.typeKey, a.quality) });
    case 'equip': return t('inventory.equip', { item: t(`item.${a.typeKey}`) });
    case 'equip_best': return t('gear.btn_best');
    case 'unequip_all': return t('gear.btn_off_all');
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
    case 'scenario_share': return t('afk.btn_share');
    case 'shared_apply': return t('afk.btn_shared_apply');
    case 'shared_delete': return t('afk.btn_delete');
    case 'bell_ring': return t('bell.btn_open');
    case 'step_add': return t('afk.btn_add_step');
    case 'step_delete': return t('afk.btn_del_step', { n: a.index + 1 });
    case 'house_rename': return t('slimes.btn_house_name');
    case 'slime_emoji': return t('slimes.btn_emoji');
    case 'slime_new': return t('slimes.btn_new');
    case 'site_new':
      if (a.kind === 'hut') return t('land.btn_new_hut');
      if (a.kind === 'manor') return t('land.btn_new_manor');
      return `🏗 ${t(`building.${a.kind}`)}`;
    case 'site_deliver': return a.kind ? t('work.btn_deliver', { kind: t(`building.${a.kind}`) }) + (a.list ? ` (${a.list.map((x) => `${t(`item.${x.type}`)} ×${x.n}`).join(', ')})` : '') : t('land.btn_deliver');
    case 'site_cancel': return t('land.btn_cancel');
    case 'build': return t('land.btn_build');
    case 'land_access': return t('land.btn_access');
    case 'land_pk': return t(a.forbidden ? 'pvp.btn_pk_allow' : 'pvp.btn_pk_forbid');
    case 'storage_take': return t('house.btn_take', { item: stackName(t, a.typeKey, a.quality), n: a.quantity ?? a.max });
    case 'storage_put': return `${stackName(t, a.typeKey, a.quality)} ×${a.quantity ?? a.max}`;
    case 'storage_discard': return t('holdings.btn_discard');
    case 'storage_accept': return `${a.accept ? '🚫' : '✅'} ${t(`item.${a.typeKey}`)}`;
    case 'storage_put_all': return t(a.mode === 'nofood' ? 'house.btn_put_all_but_food' : 'house.btn_put_all');
    case 'settle': return t('house.btn_settle');
    case 'evict': return `🚪 ${t('web.evict')}: ${a.residentName}`;
    case 'building_product': return t('building.btn_product', { item: t(`item.${a.output}`) });
    case 'yard_op': return t(`yard.btn_${a.op}`);
    case 'yard_animal': return t('yard.btn_animal', { animal: t(`yard.animal_${a.animal}`) });
    case 'yard_keep': return t('yard.btn_keep', { n: a.keep ?? '' });
    case 'building_name': return t('house.btn_name');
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
    case 'market_buy': return t('market.btn_buy', { item: stackName(t, a.typeKey, a.quality), n: a.quantity ?? a.max, total: a.price * (a.quantity ?? a.max) });
    case 'market_collect': return t('market.btn_collect');
    case 'market_take': return t(a.expired ? 'market.btn_take_expired' : 'market.btn_take', { item: stackName(t, a.typeKey, a.quality) });
    case 'market_list': return t('market.btn_sell');
    case 'market_commission': return t('market.btn_commission', { n: a.pct });
    case 'auction_bid': return a.days != null && a.days === a.buyoutDays ? t('auction.btn_buyout', { days: a.days }) : t('auction.btn_bid', { days: a.days ?? a.minBid });
    case 'auction_cancel': return t('auction.btn_cancel');
    case 'auction_list': return t('auction.btn_sell');
    case 'trade_open': return t('trade.btn_with', { name: a.targetName });
    case 'trade_open_remote': return t('trade.btn_remote');
    case 'trade_put': return `${stackName(t, a.typeKey, a.quality)} ×${a.quantity ?? a.max}`;
    case 'trade_put_inspiration': return t('trade.insp_item', { item: t(`item.${a.typeKey}`), n: a.quantity });
    case 'trade_put_coins': return t('trade.coin_amount', { item: t(`item.${a.typeKey}`), n: a.quantity });
    case 'trade_take_back': return t('trade.btn_remove', { item: stackName(t, a.typeKey, a.quality) });
    case 'trade_confirm': return t('trade.btn_confirm');
    case 'trade_cancel': return t('trade.btn_cancel');
    case 'quest_take': return t('quest.btn_take', { id: a.id });
    case 'quest_hand_in': return t('quest.btn_hand_in', { id: a.id });
    case 'quest_cancel': return t('quest.btn_cancel', { id: a.id });
    case 'quest_pickup': return t('quest.btn_pickup');
    case 'quest_post': return t('quest.btn_new');
    case 'quest_fee': return t('quest.btn_fee', { n: a.amount });
    case 'realm_propose': return t(a.kind === 'oath' ? 'realm.btn_oath' : a.kind === 'invite' ? 'realm.btn_invite' : 'realm.btn_alliance');
    case 'realm_respond': return t(a.accept === false ? 'realm.btn_decline' : 'realm.btn_accept');
    case 'realm_leave': return t('realm.btn_leave');
    case 'realm_break': return t('politics.btn_break');
    case 'realm_release': return t('realm.btn_release', { house: a.houseName ?? t('common.house_nameless') });
    case 'realm_tax': return t('realm.btn_tax', { house: a.houseName ?? t('common.house_nameless'), rate: a.rate });
    case 'realm_name': return t('realm.btn_country_name');
    case 'land_rename': return t('slime.btn_rename');
    case 'land_buy': return t('seat.btn_buyout');
    case 'seat_upgrade': return t('seat.btn_upgrade', { kind: t(`building.${a.kind}`) });
    case 'war_declare': return t('war.btn_declare');
    case 'war_call': return t(a.join === false ? 'war.btn_refuse' : 'war.btn_join');
    case 'war_peace': return t('war.btn_peace', { id: a.warId });
    case 'siege': return t('war.btn_siege');
    case 'road': {
      const cost = Object.entries(a.cost).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
      return t(`road.btn_${a.op}`, { dir: t(`dir.${a.dir}`) }) + (cost ? ` (${cost})` : '');
    }
    case 'party_invite': return t('party.btn_invite');
    case 'party_respond': return t(a.accept === false ? 'realm.btn_decline' : 'realm.btn_accept');
    case 'party_guard': return t(a.guard ? 'party.btn_guard_off' : 'party.btn_guard_on');
    case 'party_leave': return t('party.btn_leave');
    case 'party_attack': return t('party.btn_attack');
    case 'pvp_attack': return `${a.outlaw ? '☠️ ' : ''}⚔️ ${a.targetName}`;
    case 'pvp_turn': return `${PVP_EMOJI[a.action]} ${t(`fight.act_${a.action}`)}`;
    case 'banditry': return `${t('banditry.btn')}: ${t(`building.${a.kind}`)}`;
    case 'hunt': return t('action.hunt', { monsters: a.monsters.map((m) => t(`monster.${m}`)).join(', ') });
    case 'raid': return a.ruins ? t('ruins.btn_fight') : t('raid.btn_fight', { boss: t(`monster.${a.bossKey}`) });
    case 'fight_turn': return `${PVP_EMOJI[a.action]} ${t(`fight.act_${a.action}`)}`;
    case 'slime_rename': return t('slime.btn_rename');
    case 'tutorial_keep_name': return t('tutorial.btn_keep_name');
    case 'tutorial_skip': return t('tutorial.btn_skip');
    case 'book_literacy': return t('book.btn_literacy');
    case 'book_read': return t('book.btn_read', { skill: t(`skill.${a.skill}`), milestone: a.milestone });
    case 'book_copy': return t('book.btn_copy');
    case 'book_write': return `${t(`skill.${a.skill}`)} · ${t('book.btn_milestone', { milestone: a.milestone })}`;
    case 'inspiration_activate': return `${t('inspiration.btn_activate', { item: t(`item.${a.typeKey}`) })} ×${a.quantity}`;
    case 'inspiration_auto': return t(a.on ? 'inspiration.btn_auto_on' : 'inspiration.btn_auto_off');
    case 'inspiration_seen': return t('inspiration.btn_open');
    case 'digest_now': return t('notify.btn_digest');
    case 'notify_freq': return t(`notify.freq_${a.n}`);
    case 'notify_category': return `${a.on ? '▫️' : '✅'} ${t(`notify.cat_${a.category}`)}`;
    case 'notify_dnd': return t(a.enabled ? 'notify.btn_dnd_on' : 'notify.btn_dnd_off');
    case 'notify_dnd_hours': return `${t('notify.btn_dnd_start', { hour: a.start })} · ${t('notify.btn_dnd_end', { hour: a.end })}`;
    case 'notify_tz': return t(a.delta > 0 ? 'notify.btn_tz_plus' : 'notify.btn_tz_minus');
    case 'accessible': return t(a.on ? 'a11y.btn_enable' : 'a11y.btn_disable');
    case 'demolish': return t('house.btn_demolish');
    default: return (a as { name: string }).name;
  }
}

/** «🏰 Усадьба «Тихий угол»» — вид и своё название постройки (GDD §3.9.8). */
/** Блоки списка построек по порядку; пустые не показываются, незнакомый (сервер новее страницы) — в «Прочие». */
export const BUILD_GROUPS: BuildGroup[] = ['land', 'extract', 'process', 'farm', 'building'];

export function byBuildGroup<T>(list: T[], groupOf: (x: T) => BuildGroup): { group: BuildGroup; items: T[] }[] {
  const known = (x: T) => (BUILD_GROUPS.includes(groupOf(x)) ? groupOf(x) : 'building');
  return BUILD_GROUPS.map((group) => ({ group, items: list.filter((x) => known(x) === group) })).filter((g) => g.items.length > 0);
}

export function buildingName(t: T, kind: string, name: string | null | undefined): string {
  return name ? t('house.named', { kind: t(`building.${kind}`), name }) : t(`building.${kind}`);
}

/** Значки ходов боя — как у кнопок бота (pvp-view). */
export const PVP_EMOJI: Record<string, string> = { melee: '💥', ranged: '💦', block: '🛡', flee: '🏃' };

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
    case 'bed': body.where = a.where; break;
    case 'hold': body.on = a.on; break;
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
    case 'scenario_share': body.id = a.id; body.replace = a.replace === true; break;
    case 'shared_apply': body.id = a.id; body.slimeIds = a.slimeIds; break;
    case 'shared_delete': body.id = a.id; break;
    case 'bell_ring': body.point = a.point; body.slimeIds = a.slimeIds; break;
    case 'step_add': body.id = a.id; body.steps = a.steps; break;
    case 'step_delete': body.id = a.id; body.index = a.index; break;
    case 'reaction': body.key = a.key; body.value = a.value; break;
    case 'evict': body.id = a.id; body.residentId = a.residentId; break;
    case 'building_product': body.id = a.id; body.product = a.product; break;
    case 'yard_op': body.id = a.id; body.op = a.op; break;
    case 'yard_animal': body.id = a.id; body.animal = a.animal; break;
    case 'yard_keep': body.id = a.id; body.keep = a.keep; break;
    case 'building_name': body.id = a.id; body.name = a.newName ?? ''; break;
    case 'house_rename': body.name = a.newName ?? ''; break;
    case 'slime_emoji': body.slimeId = a.slimeId; body.emoji = a.emoji ?? null; break;
    case 'slime_new': body.lang = a.lang; break;
    case 'site_new': body.kind = a.kind; break;
    case 'site_deliver': body.id = a.id; if (a.type) { body.type = a.type; body.quantity = a.quantity ?? null; } break;
    case 'site_cancel': case 'build': case 'settle': case 'rent': body.id = a.id; break;
    case 'land_access': body.access = a.access; body.tollCoin = a.tollCoin; body.tollAmount = a.tollAmount; break;
    case 'land_pk': body.forbidden = a.forbidden; break;
    case 'storage_accept': body.storageId = a.storageId; body.typeKey = a.typeKey; body.accept = a.accept; break;
    case 'storage_take': case 'storage_put': case 'storage_discard': body.storageId = a.storageId; body.itemId = a.itemId; body.quantity = a.quantity ?? null; break;
    case 'storage_put_all': body.storageId = a.storageId; body.mode = a.mode; break;
    case 'room_price': body.id = a.id; body.coin = a.coin; body.price = a.price; break;
    case 'job_open': body.buildingId = a.buildingId; break;
    case 'job_terms': body.jobId = a.jobId; body.minPractice = a.minPractice ?? null; body.salaryAmount = a.salaryAmount ?? null; break;
    case 'job_order': body.jobId = a.jobId; body.recipe = a.recipe ?? null; body.count = a.count ?? null; break;
    case 'job_close': case 'job_apply': case 'job_fire': body.jobId = a.jobId; break;
    case 'job_decide': body.applicationId = a.applicationId; body.accept = a.accept !== false; break;
    case 'job_hire_own': body.jobId = a.jobId; body.workerId = a.workerId; break;
    case 'market_buy': body.lotId = a.lotId; body.quantity = a.quantity ?? null; break;
    case 'market_take': case 'auction_cancel': body.lotId = a.lotId; break;
    case 'market_list': body.itemId = a.itemId; body.quantity = a.quantity; body.coin = a.coin; body.price = a.price; break;
    case 'market_commission': body.pct = a.pct; break;
    case 'auction_bid': body.lotId = a.lotId; body.days = a.days ?? a.minBid; break;
    case 'auction_list': body.kind = a.kind; body.id = a.id; body.startDays = a.startDays; body.buyoutMul = a.buyoutMul ?? 0; body.days = a.days; break;
    case 'trade_open': body.targetId = a.targetId; break;
    case 'trade_open_remote': body.name = a.targetName ?? ''; break;
    case 'trade_put': body.tradeId = a.tradeId; body.itemId = a.itemId; body.quantity = a.quantity ?? null; break;
    case 'trade_put_inspiration': body.tradeId = a.tradeId; body.typeKey = a.typeKey; break;
    case 'trade_put_coins': body.tradeId = a.tradeId; body.typeKey = a.typeKey; body.quantity = a.quantity; break;
    case 'trade_take_back': body.tradeId = a.tradeId; body.itemId = a.itemId; break;
    case 'trade_confirm': case 'trade_cancel': body.tradeId = a.tradeId; break;
    case 'quest_take': case 'quest_hand_in': case 'quest_cancel': body.id = a.id; break;
    case 'quest_post': body.template = a.template; body.target = a.target; body.n = a.n; body.quality = a.quality; body.coin = a.coin; body.amount = a.amount; body.days = a.days; body.repeats = a.repeats; break;
    case 'quest_fee': body.coin = a.coin; body.amount = a.amount; break;
    case 'realm_propose': body.kind = a.kind; if (a.houseId != null) body.houseId = a.houseId; else body.house = a.house ?? ''; break;
    case 'realm_break': body.houseId = a.houseId; break;
    case 'realm_respond': body.id = a.id; body.accept = a.accept !== false; break;
    case 'realm_release': body.houseId = a.houseId; break;
    case 'realm_tax': body.houseId = a.houseId; body.rate = a.rate; break;
    case 'realm_name': body.name = a.newName ?? ''; break;
    case 'land_buy': case 'seat_upgrade': body.id = a.id; break;
    case 'land_rename': body.kind = a.kind; body.id = a.id; body.newName = a.newName ?? ''; break;
    case 'war_declare': body.casus = a.casus; body.defenderId = a.defenderId; body.territoryId = a.territoryId; break;
    case 'war_call': body.id = a.id; body.join = a.join !== false; break;
    case 'war_peace': body.warId = a.warId; break;
    case 'party_invite': body.name = a.targetName ?? ''; break;
    case 'party_respond': body.id = a.id; body.accept = a.accept !== false; break;
    case 'pvp_attack': body.targetId = a.targetId; break;
    case 'pvp_turn': body.action = a.action; break;
    case 'banditry': body.buildingId = a.buildingId; break;
    case 'raid': body.bossId = a.bossId; break;
    case 'fight_turn': body.action = a.action; break;
    case 'slime_rename': body.name = a.newName ?? ''; break;
    case 'book_read': case 'book_copy': body.id = a.id; break;
    case 'book_write': body.skill = a.skill; body.milestone = a.milestone; break;
    case 'inspiration_activate': body.typeKey = a.typeKey; break;
    case 'inspiration_auto': case 'accessible': body.on = a.on; break;
    case 'demolish': body.id = a.id; break;
    case 'notify_freq': body.n = a.n; break;
    case 'notify_category': body.category = a.category; body.on = a.on; break;
    case 'notify_dnd': body.enabled = a.enabled; break;
    case 'notify_dnd_hours': body.start = a.start; body.end = a.end; break;
    case 'notify_tz': body.offset = a.offset; break;
    default: break;
  }
  return body;
}

/** Ключ, по которому React помнит нажатую кнопку. */
/** Цена имени под полем ввода: «бесплатно» или «цена … (в казне …)» (GDD §4.2). */
export function renamePriceText(t: T, r: { price: number; have: number }): string {
  if (!r.price) return t('rename.free');
  return r.have < r.price ? t('rename.error_no_money', { n: r.price }) : t('rename.confirm', { n: r.price, have: r.have });
}

export function actionKey(a: Action): string {
  switch (a.name) {
    case 'bed': return `bed:${a.where}`;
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
    case 'land_buy': return `land_buy:${a.id}`;
    case 'land_rename': return `land_rename:${a.kind}:${a.id}`;
    case 'site_deliver': return a.kind ? `site_deliver:${a.id}` : 'site_deliver';
    case 'storage_take': case 'storage_put': case 'storage_discard': return `${a.name}:${a.itemId}`;
    case 'storage_accept': return `storage_accept:${a.typeKey}`;
    case 'storage_put_all': return `storage_put_all:${a.mode}`;
    case 'land_pk': return `land_pk:${a.forbidden}`;
    case 'job_open': return `job_open:${a.buildingId}`;
    case 'job_terms': case 'job_order': case 'job_close': case 'job_apply': case 'job_fire': return `${a.name}:${a.jobId}`;
    case 'job_decide': return `job_decide:${a.applicationId}:${a.accept !== false}`;
    case 'job_hire_own': return `job_hire_own:${a.workerId}`;
    case 'market_buy': case 'market_take': case 'auction_bid': case 'auction_cancel': return `${a.name}:${a.lotId}`;
    case 'trade_open': case 'pvp_attack': return `${a.name}:${a.targetId}`;
    case 'trade_put': case 'trade_take_back': return `${a.name}:${a.itemId}`;
    case 'trade_put_inspiration': return `trade_put_inspiration:${a.typeKey}`;
    case 'trade_put_coins': return `trade_put_coins:${a.typeKey}:${a.quantity}`;
    case 'realm_propose': return `realm_propose:${a.kind}`;
    case 'realm_respond': case 'party_respond': return `${a.name}:${a.id}:${a.accept !== false}`;
    case 'realm_release': case 'realm_tax': case 'realm_break': return `${a.name}:${a.houseId}`;
    case 'war_call': return `war_call:${a.id}:${a.join !== false}`;
    case 'war_peace': return `war_peace:${a.warId}`;
    case 'pvp_turn': return `pvp_turn:${a.action}`;
    case 'banditry': return `banditry:${a.buildingId}`;
    case 'raid': return `raid:${a.bossId}`;
    case 'fight_turn': return `fight_turn:${a.action}`;
    case 'book_write': return `book_write:${a.skill}:${a.milestone}`;
    case 'inspiration_activate': return `inspiration_activate:${a.typeKey}`;
    case 'notify_freq': return `notify_freq:${a.n}`;
    case 'notify_category': return `notify_category:${a.category}`;
    case 'notify_tz': return `notify_tz:${a.offset}`;
    case 'building_product': return `building_product:${a.id}:${a.product}`;
    case 'yard_op': return `yard_op:${a.id}:${a.op}`;
    case 'yard_animal': return `yard_animal:${a.id}:${a.animal}`;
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
      left: details.left as string | undefined, name: details.name as string | undefined, coin: details.coin ? t(`item.${String(details.coin)}`) : undefined,
      days: details.days as number | undefined, done: details.done as number | undefined, n: details.n as number | undefined,
      fee: details.fee as number | undefined, feeCoin: details.feeCoin ? t(`item.${String(details.feeCoin)}`) : undefined, seconds: details.seconds as number | undefined,
      milestone: details.milestone as number | undefined,
      title: details.key.startsWith('seat.') && details.title ? t(`seat.title_${String(details.title)}`) : undefined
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
    knowledge: details.knowledge ? t(`science.k_${String(details.knowledge)}`) : undefined,
    theory: details.theory as number | string | undefined,
    missing: Array.isArray(details.missing) ? (details.missing as string[]).map((k) => t(`item.${k}`)).join(', ') : undefined
  };
  const text = t(key, params);
  return text === key ? t('web.error', { code }) : text;
}
