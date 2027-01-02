// Запросы к /api. Куки — те же, что у сайта (httpOnly сессия).

export class ApiError extends Error {
  status: number;
  code: string;
  /** Подробности ошибки сервиса (шаг пути новичка, монета пошлины…) — параметры для локали. */
  details: Record<string, unknown>;
  constructor(status: number, code: string, details: Record<string, unknown> = {}) {
    super(code);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...init });
  if (!res.ok) {
    let code = 'http_error';
    let details: Record<string, unknown> = {};
    try {
      const body = await res.json();
      ({ error: code = code, ...details } = body);
    } catch { /* тело не JSON */ }
    throw new ApiError(res.status, code, details);
  }
  return res.json() as Promise<T>;
}

/** Действие игрока (GDD §13.8): POST /api/action/<name>; ошибка сервиса — ApiError с кодом. */
export function postAction(name: string, body: Record<string, unknown> = {}): Promise<ActionResult> {
  return api<ActionResult>(`/action/${name}`, { method: 'POST', body: JSON.stringify(body) });
}

export interface ActionResult { ok: true; result: Record<string, unknown> | null }

export interface Me {
  user: { id: number; firstName: string | null; username: string | null };
  lang: 'ru' | 'en';
  house: { id: number; name: string | null };
  slime: { id: number; name: string; emoji: string | null } | null;
  /** Режим для незрячих (GDD §8.4): карта текстом. */
  accessible: boolean;
}

export interface Status {
  hp: number; hpMax: number; stamina: number; staminaMax: number;
  fatigue: number; fatigueMax: number; food: number; foodMax: number; exhausted: boolean;
}

export type ParamRef = { key: string };
export interface Activity {
  type: string;
  started_at: string | null;
  minutes: number | null;
  ends_at: string | null;
  next_at?: string | null;
  target: unknown;
  /** Ключи причин, почему добыча дольше обычного. */
  slow?: string[];
  textKey: string;
  params: Record<string, ParamRef | string | number | null>;
}

export interface SlimeCore {
  id: number; name: string; emoji: string | null; state: string; q: number; r: number; xy: XY;
  afk: boolean; autoplay: boolean; hold?: boolean; bell?: { xy: XY; waitUntil: string | null } | null; temperament: string | null; status: Status; activity: Activity | null;
}

export interface SlimeBrief { id: number; name: string; emoji: string | null; temperament?: string | null; state: string; afk: boolean; activityType: string | null; mark: string; marks: string[]; hp: number; hpMax: number }

/** Действия read-моделей: имя и параметры для вызова и подписи (см. src/views/*). */
export type Action =
  | { name: 'stop' }
  | { name: 'sleep'; shelter: boolean; work?: boolean; kind: string | null; hasShelter: boolean }
  | { name: 'bed'; where: 'home' | 'near' | 'work'; kind: string; steps: number; time: string }
  | { name: 'hold'; on: boolean }
  | { name: 'gather'; resource: string; minutes: number; chance: number; inSeason: boolean; depleted: boolean }
  | { name: 'equip_best' } | { name: 'unequip_all' }
  | { name: 'eat'; itemId: number; typeKey: string; quality: number | null }
  | { name: 'equip'; itemId: number; typeKey: string; slot: string }
  | { name: 'unequip'; slot: string; itemId: number; typeKey: string }
  | { name: 'repair'; itemId: number; typeKey: string; material: string; cost: number }
  | { name: 'craft'; recipe: string; output: string; quantity: number; minutes: number }
  | { name: 'step'; dir: Dir; q: number; r: number; terrain: string; flooded: boolean; stepMs: number }
  | { name: 'move'; q?: number; r?: number }
  | { name: 'goto'; target: string; kind: GotoKind; q: number; r: number; steps: number }
  | { name: 'waypoint_add'; q: number; r: number; here: boolean }
  | { name: 'waypoint_rename'; id: number; newName?: string }
  | { name: 'waypoint_remove'; id: number }
  | { name: 'afk_on' } | { name: 'afk_off' }
  | { name: 'scenario_add'; preset: string | null; resource?: string | null; lang?: string }
  | { name: 'scenario_toggle'; id: string; enabled?: boolean } | { name: 'scenario_up'; id: string } | { name: 'scenario_delete'; id: string }
  | { name: 'scenario_rename'; id: string; newName?: string } | { name: 'scenario_repeat'; id: string; repeat?: boolean }
  | { name: 'scenario_stop_hp'; id: string; n?: number } | { name: 'scenario_seasons'; id: string; seasons?: string[] }
  | { name: 'scenario_stock'; id: string; item?: string | null; op?: '>=' | '<'; n?: number }
  | { name: 'scenario_share'; id: string; replace?: boolean } | { name: 'shared_apply'; id: number; slimeIds?: number[] } | { name: 'shared_delete'; id: number }
  | { name: 'bell_ring'; point?: string; slimeIds?: number[] }
  | { name: 'step_add'; id: string; steps?: AfkStep[] } | { name: 'step_delete'; id: string; index: number }
  | { name: 'reaction'; key?: 'hpLow' | 'toolBroken' | 'attacked' | 'badFood' | 'sleepPlace'; value?: string | number }
  // 👪 Род (этап 5)
  | { name: 'house_rename'; newName?: string }
  | { name: 'slime_emoji'; slimeId: number; emoji?: string | null }
  | { name: 'slime_new'; ready?: boolean; lang?: string }
  | { name: 'site_new'; kind: string; cost?: Record<string, number>; ask?: boolean; quarter?: boolean }
  | { name: 'site_deliver'; id: number; foreign?: boolean; kind?: string; houseName?: string | null; pct?: number; xy?: { x: number; y: number }; list?: { type: string; n: number }[]; type?: string; quantity?: number | null }
  | { name: 'site_cancel'; id: number }
  | { name: 'build'; id: number; kind?: string; foreign?: boolean }
  | { name: 'land_access'; territoryId: number; access?: string; tollCoin?: string; tollAmount?: number }
  | { name: 'land_pk'; territoryId: number; forbidden: boolean }
  | { name: 'storage_take'; storageId: number; itemId: number; typeKey: string; quality: number | null; max: number; quantity?: number | null }
  | { name: 'storage_put'; storageId: number; itemId: number; typeKey: string; quality: number | null; max: number; quantity?: number | null }
  | { name: 'storage_discard'; storageId: number; itemId: number; typeKey: string; quality: number | null; max: number; quantity?: number | null }
  | { name: 'storage_accept'; storageId: number; typeKey: string; accept: boolean }
  | { name: 'storage_put_all'; storageId: number; mode: 'all' | 'nofood' }
  | { name: 'settle'; id: number } | { name: 'evict'; id: number; residentId: number; residentName: string } | { name: 'building_name'; id: number; newName?: string } | { name: 'building_product'; id: number; product: string; output: string } | { name: 'yard_op'; id: number; op: string } | { name: 'yard_animal'; id: number; animal: string } | { name: 'yard_keep'; id: number; keep?: number } | { name: 'rent'; id: number; coin: string; price: number }
  | { name: 'room_price'; id: number; coin?: string; price?: number }
  | { name: 'job_open'; buildingId: number; post: string }
  | { name: 'job_terms'; jobId: number; minPractice?: number | null; salaryAmount?: number | null }
  | { name: 'job_order'; jobId: number; recipe?: string | null; count?: number | null }
  | { name: 'job_close'; jobId: number } | { name: 'job_apply'; jobId: number; post: string }
  | { name: 'job_decide'; applicationId: number; slimeName: string; accept?: boolean }
  | { name: 'job_hire_own'; jobId: number; workerId: number; workerName: string }
  | { name: 'job_fire'; jobId: number; workerName: string | null }
  | { name: 'job_quit' } | { name: 'shift'; post: string }
  // 💰 Торг (этап 6)
  | { name: 'market_buy'; lotId: number; typeKey: string; quality: number | null; price: number; coin: string; max: number; quantity?: number | null }
  | { name: 'market_collect' } | { name: 'market_take'; lotId: number; typeKey: string; quality: number | null; expired: boolean }
  | { name: 'market_list'; itemId?: number; quantity?: number; coin?: string; price?: number } | { name: 'market_commission'; pct: number }
  | { name: 'auction_bid'; lotId: number; minBid: number; buyoutDays: number | null; days?: number } | { name: 'auction_cancel'; lotId: number }
  | { name: 'auction_list'; kind?: 'territory' | 'slime'; id?: number; startDays?: number; buyoutMul?: number; days?: number }
  | { name: 'trade_open'; targetId: number; targetName: string } | { name: 'trade_open_remote'; targetName?: string }
  | { name: 'trade_put'; tradeId: number; itemId: number; typeKey: string; quality: number | null; max: number; quantity?: number | null }
  | { name: 'trade_put_inspiration'; tradeId: number; typeKey: string; quantity: number }
  | { name: 'trade_put_coins'; tradeId: number; typeKey: string; quantity: number } | { name: 'trade_take_back'; tradeId: number; itemId: number; typeKey: string; quality: number | null }
  | { name: 'trade_confirm'; tradeId: number } | { name: 'trade_cancel'; tradeId: number }
  | { name: 'quest_take'; id: number } | { name: 'quest_hand_in'; id: number } | { name: 'quest_cancel'; id: number } | { name: 'quest_pickup' }
  | { name: 'quest_post'; template?: string; target?: string | number; n?: number; quality?: number; coin?: string; amount?: number; days?: number; repeats?: number }
  | { name: 'quest_fee'; coin: string; amount: number }
  // 🏳 Страна (этап 6)
  | { name: 'realm_propose'; kind: 'oath' | 'invite' | 'alliance'; house?: string; houseId?: number } | { name: 'realm_break'; houseId: number; houseName: string | null } | { name: 'realm_respond'; id: number; kind: string; accept?: boolean }
  | { name: 'realm_leave' } | { name: 'realm_release'; houseId: number; houseName: string | null } | { name: 'realm_tax'; houseId: number; houseName: string | null; rate: number } | { name: 'realm_name'; newName?: string } | { name: 'land_rename'; kind: string; id: number; price: number; newName?: string }
  | { name: 'war_declare'; casus?: string; defenderId?: number; territoryId?: number } | { name: 'war_call'; id: number; join?: boolean } | { name: 'war_peace'; warId: number } | { name: 'siege' }
  | { name: 'road'; op: 'build' | 'repair' | 'break'; dir: string; cost: Record<string, number> }
  | { name: 'party_invite'; targetName?: string } | { name: 'party_respond'; id: number; accept?: boolean } | { name: 'party_guard'; guard: boolean } | { name: 'party_leave'; leader: boolean } | { name: 'party_attack' }
  | { name: 'pvp_attack'; targetId: number; targetName: string; outlaw: boolean } | { name: 'pvp_turn'; action: 'melee' | 'ranged' | 'block' | 'flee' } | { name: 'banditry'; buildingId: number; kind: string }
  // 🔨 Охота и бой, 🟢 остальное (этап 7)
  | { name: 'hunt'; monsters: string[] } | { name: 'raid'; bossId: number; bossKey: string; ruins: boolean } | { name: 'fight_turn'; action: FightAction }
  | { name: 'slime_rename'; newName?: string } | { name: 'tutorial_keep_name' } | { name: 'tutorial_skip' }
  | { name: 'book_literacy' } | { name: 'book_read'; id: number; skill: string; milestone: number } | { name: 'book_copy'; id: number; skill: string; milestone: number }
  | { name: 'book_write'; skill: string; milestone: number }
  | { name: 'inspiration_activate'; typeKey: string; quantity: number; days: number } | { name: 'inspiration_auto'; on: boolean } | { name: 'inspiration_seen' }
  | { name: 'digest_now' } | { name: 'notify_freq'; n: number } | { name: 'notify_category'; category: string; on: boolean }
  | { name: 'notify_dnd'; enabled: boolean } | { name: 'notify_dnd_hours'; start: number; end: number } | { name: 'notify_tz'; offset: number; delta: number }
  | { name: 'accessible'; on: boolean }
  | { name: 'seat_upgrade'; id: number; kind: string } | { name: 'land_buy'; id: number }
  | { name: 'demolish'; id: number; kind: string; refund: Record<string, number> };

export type FightAction = 'melee' | 'ranged' | 'block' | 'flee';

/** Бой с монстром (занятие fight) — из read-модели 🔨 Дела. */
export interface FightBlock {
  monster: string; round: number; monsterHp: number; monsterMax: number; boss: number | null; afk: boolean; tactic: string | null;
  last: { me: FightAction; it: FightAction; dealt: number; taken: number; wanted: FightAction | null } | null; turnUntil: string | null; turnSeconds: number;
  /** Цена ходов в ⚡: не хватает — слайм ставит блок (GDD §3.12.2). */
  staminaCost: { melee: number; ranged: number; block: number };
  tiredRestore: number;
}

/** Ответ действий hunt / raid / fight_turn: как сообщение боя у бота. */
export interface FightResult {
  found: boolean; outcome: 'start' | 'continue' | 'win' | 'fled' | 'dead' | 'raid_over'; monster: string | null; round: { slimeAction: FightAction; monsterAction: FightAction; damageToMonster: number; damageToSlime: number; wanted?: FightAction } | null;
  activity: { round: number; monsterHp: number; monsterMax: number | null; turnUntil: string | null } | null; hp: number | null; hpMax: number | null;
  loot: { typeKey: string; quantity: number }[]; lost: { typeKey: string; quantity: number }[]; worn: { typeKey: string; from: number; to: number }[]; mastered: string[];
  bossMet: boolean; sneaked: string | null; minutes: number | null;
}

/** Read-модель /api/profile: путь новичка, книги, вдохновение, уведомления, режим для незрячих. */
export interface ProfileView {
  now: string; slime: SlimeCore; nameRules: NameRules;
  tutorial: { step: string; n: number; total: number; steps: { key: string; done: boolean }[]; progress: { n: number; total: number; skill: string } | null; section: string | null } | null;
  books: {
    literate: boolean; literacyReady: boolean; books: { id: number; skill: string; milestone: number; author: string | null; copyist: string | null }[];
    writable: { skill: string; milestone: number }[]; milestones: number[]; cost: { write: Record<string, number>; copy: Record<string, number> };
    minutes: { write: number; copy: number; readPerMilestone: number };
  } | null;
  inspiration: {
    testMode: boolean; active: boolean; until: string | null; source: string | null; autoRenew: boolean;
    stock: { typeKey: string; quantity: number; days: number }[]; items: { typeKey: string; days: number; price: number }[];
  } | null;
  notify: {
    digestPerDay: number; options: number[]; categories: { key: string; on: boolean }[]; dnd: { enabled: boolean; start: number; end: number };
    tzOffset: number; tzLimit: { min: number; max: number }; localTime: string;
  } | null;
  accessible: boolean;
  actions: Action[];
}

export interface GuideView { lang: 'ru' | 'en'; sections: { key: string; title: string; text: string }[] }
export interface FeedView { lang: 'ru' | 'en'; messages: { id: number; kind: string; status: string; at: string; slimeId: number | null; text: string }[] }

/** Шаг сценария АФК (behavior.scenarios[].steps, GDD §3.5.3). */
export type AfkStep =
  | { type: 'go'; target: { kind: 'starter' | 'origin' | 'shelter' | 'storage' } | { kind: 'building' | 'waypoint' | 'territory'; id: number } }
  | { type: 'gather'; resource: string; until: { kind: 'count' | 'times'; n: number } | { kind: 'full' } }
  | { type: 'craft'; recipe: string; until: { kind: 'materials' } | { kind: 'times'; n: number } }
  | { type: 'hunt'; until: { kind: 'wins'; n: number } | { kind: 'hp_above'; pct: number }; tactic: string }
  | { type: 'eat' } | { type: 'collect' } | { type: 'deliver' } | { type: 'build' } | { type: 'siege' }
  | { type: 'eat_store'; food: string; minQuality: number; slots: number }
  | { type: 'store'; resource: 'all' } | { type: 'fetch'; resource: string; n: number }
  | { type: 'sell'; resource: string; n: number; coin: string; price: number }
  | { type: 'quest'; questId: number } | { type: 'research'; until?: { kind: 'times'; n: number } }
  | { type: 'city'; role: string; until?: { kind: 'times'; n: number } };

export type Dir = 'nw' | 'ne' | 'w' | 'e' | 'sw' | 'se';
export type GotoKind = 'exit' | 'start' | 'building' | 'waypoint' | 'territory';
export type Named = { ru: string | null; en: string | null };
/** Координаты для игрока («x, y», sim/coords) — не осевые q, r. */
export type XY = { x: number; y: number };

export interface Tutorial { step: string; n: number; total: number }

/** Запись «Последних дел» (src/sim/diary.js). */
export interface DiaryEntry { at: string; key: string; params: Record<string, string | number>; keys: Record<string, string>; names: Record<string, string>; lists: Record<string, { typeKey: string; quantity: number }[]> }
/** Кто живёт в убежище: until — снял за монеты до срока, guest — гость, пока спит. */
export interface Resident { id: number; name: string; emoji: string | null; houseId: number; houseName: string | null; until: string | null; guest: boolean }
export interface ShelterBrief { id: number; kind: string; name: string | null; q: number; r: number; xy: XY; steps: number; capacity: number; occupants: number; mine: boolean; residents: Resident[] }
/** Запас территории: примерное число; boss — кто скоро проснётся. */
export interface Reserve { amount: number; max: number; boss?: string | null }

export interface SlimeView {
  now: string;
  selectedSlimeId: number | null;
  slime: SlimeCore;
  slimes: SlimeBrief[];
  tutorial: Tutorial | null;
  diary: DiaryEntry[];
  shelters: ShelterBrief[];
  actions: Action[];
}

export interface Gear { id: number; typeKey: string; slot: string; durability: number | null; durMax: number | null }

export interface WorkView {
  now: string;
  slime: SlimeCore;
  cell: { q: number; r: number; terrain: string; territoryId: number | null; starterZone: boolean; town: boolean };
  resources: { resource: string; minutes: number; chance: number; slow: string[]; skill: string; inSeason: boolean; depleted: boolean; reserve: Reserve | null }[];
  monsters: string[];
  bosses: { id: number; bossKey: string; resource: string; hp: number; hpMax: number; ruins: boolean }[];
  fight: FightBlock | null;
  shelter: { buildingId: number; kind: string; q: number; r: number; here: boolean; steps: number; work?: boolean } | null;
  rest: { pct: number; until: string } | null;
  sickUntil: string | null;
  gear: Gear[];
  overload: { weight: number; max: number; multiplier: number } | null;
  fleeSeconds: number;
  job: { buildingId: number; post: string; kind: string; q: number; r: number; dayStartedAt: string; dayMinutes: number; here: boolean | null } | null;
  actions: Action[];
}

/** Категория вещи для порядка и фильтра (src/sim/itemOrder.js). */
export type ItemCategory = 'food' | 'gear' | 'raw' | 'other';
export interface GearBonus { damage: Record<string, number>; armor: number; tool: string | null; toolSlow?: number | null; gatherSpeed: Record<string, number>; moveSpeed?: number; props?: string[] }

export interface Item {
  id: number; typeKey: string; kind: 'gear' | 'book' | 'food' | 'other'; category: ItemCategory; quantity: number; quality: number | null; makerName: string | null; equippedSlot: string | null;
  slot?: string; durability?: number; durMax?: number; bonus?: GearBonus | null; repair?: { material: string; cost: number; skill: string } | null;
  book?: { skill: string; milestone: number; author: string | null; copyist: string | null };
}

export interface Recipe {
  key: string; skill: string; output: string; quantity: number; minutes: number; inputs: Record<string, number>;
  station: string | null; knowledge: string | null; missing: { typeKey: string; need: number; have: number }[];
  bonus?: GearBonus | null; needsStation: string | null; needsKnowledge: string | null; available: boolean;
}

export interface ItemsView {
  now: string;
  slime: SlimeCore;
  load: { weight: number; weightMax: number; slots: number; slotsMax: number; over: boolean };
  rules: { canEatBelowPct: number; overloadMultiplier: number };
  inventory: Item[];
  equipped: Item[];
  food: { itemId: number; typeKey: string; quality: number | null; refusal: string | null }[];
  storages: { id: number; kind: string }[];
  recipes: Recipe[];
  skills: Record<string, { practice: number; cap: number; manualSuccesses: number; masteryMax: number; mastered: boolean }>;
  actions: Action[];
}

export interface Config {
  spritesVersion?: string; botUsername: string | null; devLogin: boolean; localeVersion: string }

export interface MapTile {
  q: number; r: number; xy: XY; x: number; y: number; terrain: string; territoryId: number | null; distance: number;
  flooded: boolean; passable: boolean; slimes: number; buildings: string[]; monsters: string[];
  /** Туман войны (GDD §15.6): вне поля зрения рода — только ландшафт. */
  fog?: boolean;
  boss: { key: string; hp: number; hpMax: number } | null; icons: { resource: string; level: string }[];
  realm: { rulerId: number; own: boolean } | null;
}
export interface MapContextTile { q: number; r: number; xy: XY; x: number; y: number; terrain: string; distance: number; passable: boolean; flooded?: boolean }
export interface MapScene {
  signature: string; width: number; height: number; hex: { size: number; squash: number };
  /** Вид сцены: bot — как картинка бота; wide — широкая под камеру (без плашки и рамки на картинке). */
  view?: 'bot' | 'wide'; chrome?: boolean;
  tiles: MapTile[]; context: MapContextTile[];
  labels: { territoryId: number; text: string; x: number; y: number }[];
  realmLabels: { text: string; own: boolean; color: string; x: number; y: number }[];
  /** Объекты для живой карты — в порядке рисования: точка опоры (ноги), спрайты фигуры и тени. */
  objects: MapObject[];
  /** Цвет умножения объектов: сезон и непогода (#rrggbb, белый — без окраски). */
  tint: string;
  /** Погода для живой карты (сайт рисует её частицами; слой top — без неё). */
  weather?: MapWeather | null;
}
export interface MapWeather {
  season: string; kind: string; seed: number; centerY: number; top: number;
  /** Строки плашки сезона и погоды (в широком виде её рисует сайт). */
  lines?: string[];
  images: { cloud: string; fog: string };
}
export interface MapObject {
  type: 'slime' | 'building' | 'decor' | 'monster' | 'boss'; x: number; y: number; h: number; self: boolean;
  sprite: string; shadow: string;
}
/** Текущий шаг слайма в пути: из какой клетки, в какую, начало и приход (время сервера). */
export interface MapMotion { from: { q: number; r: number }; to: { q: number; r: number }; startsAt: string; arrivesAt: string }
export interface GotoTarget {
  key: string; kind: GotoKind; q: number; r: number; xy: XY; steps: number; name?: string | null; terrain?: string | null;
  territory?: Named; buildingKind?: string; status?: string; starterZone?: boolean;
}
export interface Waypoint { id: number; q: number; r: number; xy: XY; name: string | null; terrain: string | null; territory: Named }
export interface MapView {
  now: string;
  locked: Tutorial | null;
  slime: SlimeCore;
  /** Режим для незрячих: окрестность текстом (строки с HTML-разметкой бота). */
  description?: string[] | null;
  cell?: {
    q: number; r: number; xy: XY; terrain: string; territoryId: number | null; starterZone: boolean;
    region: Named; district: Named; territory: Named;
    owner: { houseId: number; own: boolean; houseName: string | null; firstSlime: string | null; realmName: string | null; access: string; toll: { coin: string; amount: number } | null } | null;
    buildings: { id: number; kind: string; look?: string; status: string; houseId: number; own: boolean }[];
  };
  climate?: { season: string; day: number; weather: string };
  nearby?: { relation: Relation; id: number; name: string; houseId: number; houseName: string | null; own: boolean }[];
  arrows?: { dir: Dir; q: number; r: number; xy: XY; terrain: string | null; passable: boolean; flooded: boolean; stepMs: number | null }[];
  overload?: boolean;
  route?: { q: number; r: number }[];
  motion?: MapMotion | null;
  scene?: MapScene | null;
  targets?: GotoTarget[];
  waypoints?: { list: Waypoint[]; max: number; mastered: boolean; editable: boolean; candidates: { q: number; r: number; xy: XY; terrain: string | null; territory: Named; here: boolean }[] };
  actions: Action[];
}
export interface BiomeView {
  now: string; slime: SlimeCore; biome: Named;
  where: { region: Named; district: Named; territory: Named };
  route: { q: number; r: number; territory: Named; steps: number } | null;
  house: { slimes: number; buildings: number; sites: number };
  realms: { rulerId: number; name: string; house: string | null; own: boolean; color: string; cells: number }[];
  titles: { kind: string; name: string; held: number; total: number }[];
  otherTitles: { kind: string; title: string; house: string }[];
  afkRoutes: { slimeId: number; name: string; color: string; loop: boolean; stops: number }[];
}
export interface GuestBiome { biome: Named; realms: BiomeView['realms'] }

export type AfkStepView = AfkStep & {
  skill: string | null; locked: boolean;
  targetInfo?: { buildingKind?: string; status?: string; territory?: Named; name?: string | null; terrain?: string | null; xy: XY | null } | null;
};
export interface AfkScenario {
  id: string; index: number; name: string; enabled: boolean; steps: AfkStepView[]; repeat: boolean; stopHp: number;
  seasons: string[] | null; stock: { item: string; op: '>=' | '<'; n: number } | null; missing: string[]; current: { step: number | null } | null;
}
/** Цель шага «Идти» в мастере АФК: цели карты плюс «откуда начал», убежище, склад, рынки соседей. */
export type AfkGoTarget = Omit<GotoTarget, 'kind'> & { kind: GotoKind | 'starter' | 'origin' | 'shelter' | 'storage'; foreign?: boolean };
export interface AfkEditor {
  goTargets: AfkGoTarget[];
  gatherables: { resource: string; skill: string; mastered: boolean }[];
  recipes: { key: string; output: string; quantity: number; skill: string; cooking: boolean; mastered: boolean }[];
  tradeGoods: string[]; storeFoods: string[]; stockItems: string[];
  sites: { id: number; kind: string; q: number; r: number; xy: XY }[];
  quests: { id: number; template: string; title: Named }[];
  types: Record<string, boolean>;
  choices: {
    gatherCount: number[]; gatherTimes: number[]; craftTimes: number[]; huntWins: number[]; huntHpAbove: number[]; sellQty: number[]; eatQuality: number[]; eatSlots: number[];
    stock: { ge: number[]; lt: number[] }; tactics: string[]; stopHp: number[]; hpThresholds: number[]; badFood: string[]; sleepPlace: string[];
    seasons: string[]; coins: string[]; prices: number[]; cityRoles: string[];
  };
}
/** Общие сценарии рода (GDD §3.5.10): кому подойдут. */
export interface SharedScenario {
  id: number; name: string; repeat: boolean; steps: AfkStepView[];
  slimes: { id: number; name: string; emoji: string | null; status: 'add' | 'replace' | 'limit' | 'steps'; max: number | null; missing: string[] }[];
}
/** Колокол рода (GDD §3.5.11). */
export interface Bell {
  cost: number; coin: string; have: number; hours: number; wait: number; readyAt: string | null;
  points: { key: string; kind: 'manor' | 'waypoint'; look: string | null; name: string | null; territory: Named; xy: XY }[];
  slimes: { id: number; name: string; emoji: string | null; reason: 'dead' | 'hold' | 'busy' | null }[];
}
export interface AfkView {
  now: string; locked: Tutorial | null; slime: SlimeCore;
  afk?: boolean; inspiration?: { mode: 'test' | 'trial' | 'active' | 'none'; until: string | null };
  limits?: { scenarios: number; steps: number }; mastered?: string[];
  scenarios?: AfkScenario[];
  reactions?: { hpLow: number; toolBroken: 'skip' | 'continue'; attacked: 'fight' | 'flee'; badFood: 'eat' | 'no_poor' | 'no_bad'; sleepPlace: 'near' | 'home' | 'here' };
  presets?: { key: string; resource: string | null; missing: string[] }[];
  shared?: { max: number; cost: number; coin: string; have: number; list: SharedScenario[] } | null;
  editor?: AfkEditor | null;
  actions: Action[];
}

// ── 👪 Род (этап 5) ────────────────────────────────────────────────────────────
export interface HouseSlime {
  id: number; name: string; emoji: string | null; state: string; afk: boolean; activityType: string | null; mark: string; marks: string[];
  q: number; r: number; xy: XY; terrain: string | null; territory: Named; region: Named; status: Status; inspired: boolean;
  hold: boolean; autoplay: boolean; activity: Activity | null; gear: Gear[];
  bag: { weight: number; weightMax: number; slots: number; slotsMax: number; items: { typeKey: string; quantity: number }[] };
  job: { post: string; kind: string; q: number; r: number; xy: XY } | null;
}
export interface NextSlime { ok: boolean; mastered: number; need: number; notInspired: string[]; full: boolean; max: number; count: number }
export interface JobBrief { id: number; post: string; slimeId: number | null; workerName: string | null; hours: number; quota: number; debt: number; salaryCoin: string; apps: number }
/** Кто грабит постройку прямо сейчас (GDD §6.3.3). */
export interface Raider { name: string; emoji: string | null; houseName: string | null; endsAt: string }
export interface HoldingBuilding { id: number; kind: string; look?: string; name: string | null; status: string; q: number; r: number; xy: XY; steps: number; here: boolean; pct: number | null; stalled: boolean; job: JobBrief | null; raiders?: Raider[] }
export interface Holdings {
  territories: { territoryId: number; name: Named; buildings: HoldingBuilding[] }[];
  attention: { neglected: number; stalled: number; applications: number; debt: number };
  upkeep?: Record<string, number>;
  /** Сколько действующих дорог содержит род (GDD §3.9.10). */
  roads?: number;
  storages: { id: number; kind: string; look?: string; name: string | null; q: number; r: number; xy: XY; steps: number; types: number; max: number }[];
  coins: { typeKey: string; quantity: number }[];
}
export interface LandBuilding { id: number; kind: string; look?: string; status: string; q: number; r: number; xy: XY; here: boolean; own: boolean; houseId: number; houseName: string | null; pct: number | null }
export interface LandView {
  territoryId: number | null; name: Named; starterZone: boolean; town?: boolean;
  owner: { houseId: number; name: string | null; own: boolean; access: string; tollCoin: string | null; tollAmount: number | null; realm: string | null; pkForbidden: boolean } | null;
  buildings: LandBuilding[];
  can: { hut?: boolean; manor?: boolean; building?: boolean; access?: boolean };
  kinds: { kind: string; cost: Record<string, number>; builder: number; group: BuildGroup }[];
  quarters?: { used: number; max: number } | null;
  exit: { q: number; r: number; xy: XY; dir: string; steps: number } | null;
  tolls: { typeKey: string; quantity: number }[];
  hutAsk: { atLimit: boolean; canNew: boolean; max: number; huts: { id: number; status: string; q: number; r: number; xy: XY; pct: number | null; stock: Record<string, number> | null }[] } | null;
  choices?: { accessModes: string[]; tollCoins: string[]; tollAmounts: number[] };
}
export interface HouseView {
  now: string; locked: Tutorial | null; slime: SlimeCore;
  house?: { id: number; name: string | null; nameRules: NameRules; slimes: HouseSlime[]; nextSlime: NextSlime | null; emojis: string[]; emojiSet: number } | null;
  bell?: Bell | null;
  holdings?: Holdings | null;
  land?: LandView | null;
  actions: Action[];
}
export interface Stack { durability?: number | null; durMax?: number | null; bonus?: GearBonus | null; category: ItemCategory; id: number; typeKey: string; quantity: number; quality: number | null; makerName: string | null; equippedSlot: string | null }
export interface BuildingView {
  now: string; slime: SlimeCore;
  /** look — как называется и выглядит: усадьба после перестройки — замок, цитадель, дворец (GDD §3.9.3a); seat — следующая ступень. */
  look?: string; seat?: { kind: string; title: string; cost: Record<string, number>; blocked: string | null; siteId: number | null } | null;
  /** Цена следующего названия; null — постройка чужая. */
  nameRules?: { price: number; have: number } | null;
  id: number; kind: string; name: string | null; nameMax: number; status: string; q: number; r: number; xy: XY; steps: number; here: boolean; own: boolean; houseId: number; houseName: string | null;
  territory: { id: number; name: Named };
  durability: { value: number; max: number } | null; upkeep: Record<string, number> | null; hutUntil: string | null;
  harm: { spoiled: string[]; radius: number; share: number; monster: string; active: boolean; yard: boolean } | null;
  yard: { lines: { key: string; params?: Record<string, string | number>; keys?: Record<string, string> }[]; ops: string[]; animal: string | null; choices: string[]; keep: { value: number; min: number; max: number } | null } | null;
  process: { inputs: Record<string, number>; output: string; recipe: string | null; choices: string[]; byInputQuality: boolean; perQuality: number } | null;
  shelter: { occupants: number; capacity: number; home: boolean; residents: Resident[]; mine: { until: string | null } | null; rent: { coin: string; price: number; forMe: boolean; choices: { coins: string[]; prices: number[] } } | null } | null;
  storage: { content: Stack[]; types: number; max: number; usable: boolean; inventory: Stack[]; accepts: { typeKey: string; accept: boolean }[] | null } | null;
  site: { pct: number; builder: number; need: { type: string; used: number; stock: number; total: number; have: number }[] } | null;
  jobPost: {
    post: string; skill: string | null; perk: string | null; defaultMin: number; craft: boolean;
    choices: { practiceSteps: number[]; salaryAmounts: number[]; orderCounts: number[] };
    job: {
      id: number; minPractice: number; salaryCoin: string; salaryAmount: number; slimeId: number | null; workerName: string | null; workerHouse: string | null; workerRealm: string | null; debt: number; hours: number; quota: number;
      order: { recipe: string | null; left: number; recipes: { key: string; output: string; inputs: Record<string, number> }[] } | null;
      applications: { id: number; slimeId: number; name: string; houseName: string | null; realmName: string | null; practice: number | null }[];
      candidates: { id: number; name: string; emoji: string | null }[];
    } | null;
    myApplication: boolean;
  } | null;
  features: string[];
  actions: Action[];
}

// ── 💰 Торг (этап 6) ────────────────────────────────────────────────────────────
export interface TradeStack { id: number; typeKey: string; category: ItemCategory; quantity: number; quality: number | null; makerName: string | null; durability: number | null }
export interface MarketLot { id: number; typeKey: string; quality: number | null; quantity: number; price: number; coin: string; expiresAt: string | null; own?: boolean; expired?: boolean }
export interface MarketView {
  denied: boolean; id?: number; own?: boolean; commission?: number; lots: MarketLot[]; mine: MarketLot[]; limit: number;
  account: { coin: string; amount: number }[]; sell: { inventory: TradeStack[]; settlementSize: number };
  rules: { lotDays: number; listingFeePct: number; coins: string[]; prices: number[]; commissions: number[]; quantities: number[] }; fees: Record<number, number>;
}
export interface AuctionLot { id: number; kind: 'territory' | 'slime'; name: Named | null; slimeName: string | null; startDays: number; bestDays: number | null; buyoutDays: number | null; endsAt: string | null; own: boolean; hasBids: boolean; minBid: number; myBest: boolean }
export interface AuctionView {
  lots: AuctionLot[]; stock: Record<string, number>;
  sellable: { territories: { id: number; name: Named }[]; slimes: { id: number; name: string; emoji: string | null }[] };
  rules: { feePct: number; days: number[]; starts: number[]; buyouts: number[]; steps: number[] };
}
export interface TradeCurrent { id: number; remote: boolean; status: string; me: { id: number; name: string }; other: { id: number; name: string }; mine: TradeStack[]; theirs: TradeStack[]; myOk: boolean; theirOk: boolean }
export interface TradeBlock { current: TradeCurrent | null; nearby: { id: number; name: string; houseName: string | null }[]; inventory: TradeStack[]; inspiration: { typeKey: string; quantity: number }[]; coins?: { typeKey: string; quantity: number }[] }
export interface QuestItem { id: number; template: string; params: Record<string, unknown>; title: Named; status: string; boardId: number; reward: { coin: string; amount: number }; repeatLeft: number; deadline: string | null; giverHouseId: number; progress?: { done: number; n: number } | null }
export interface QuestWizard {
  templates: string[]; targets: Record<string, string[]>; bountyTargets: { id: number; name: string }[]; escortTerritories: { id: number; name: Named }[];
  counts: number[]; qualities: number[]; coins: string[]; rewards: number[]; days: number[]; repeats: number[]; fees: number[]; perTaker: number;
}
export interface QuestBoard { denied: boolean; id?: number; own?: boolean; fee?: { coin: string; amount: number }; open: QuestItem[]; posted: QuestItem[]; box: { typeKey: string; quantity: number }[]; wizard?: QuestWizard }
export interface TradeView {
  now: string; locked: Tutorial | null; slime: SlimeCore; free?: boolean;
  market?: MarketView | null; auction?: AuctionView | null; trade?: TradeBlock | null; quests?: { mine: QuestItem[]; board: QuestBoard | null; perTaker: number } | null;
  actions: Action[];
}

// ── 🏳 Страна (этап 6) ───────────────────────────────────────────────────────────
export interface HouseRef { id: number; name: string | null }
export interface RealmBlock {
  hasRealm: boolean; knight: boolean; hasTitle: boolean; country: string | null; ruler: boolean;
  liege: (HouseRef & { rate: number }) | null; top: HouseRef | null;
  pending: { id: number; kind: 'oath' | 'invite' | 'alliance'; from: HouseRef | null }[]; nameRules: NameRules;
  titles: { kind: string; id: number; name: Named; price: number }[]; vassals: (HouseRef & { knight: boolean; rate: number })[]; allies: (HouseRef & { endingAt: string | null })[]; taxRates: number[];
  /** «Выкуп земель» (GDD §3.9.3a); null — нет ни титула, ни замка. */
  buyout?: Buyout | null;
}
export interface Buyout {
  seat: { id: number; kind: string; status: string } | null; active: boolean; nextAt: string | null; price: number; coin: string; have: number;
  lands: { id: number; name: Named; district: Named }[];
}
// Карточки рода и страны, рейтинги (GDD §3.8.6): /api/politics/…
export interface CountryRef { rulerId: number; name: string | null; ruler: HouseRef }
export interface HouseCard extends HouseRef {
  own: boolean; relation: Relation; realm: CountryRef | null; liege: HouseRef | null; knight: boolean;
  titles: { kind: string; name: Named }[]; lands: { id: number; name: Named }[]; slimes: string[]; allies: HouseRef[]; wars: { side: string; enemy: HouseRef | null }[];
  alliance: { endingAt: string | null } | null; offers: ('alliance' | 'oath' | 'invite')[]; sent: string[]; casus: string[];
}
export interface CountryCard extends CountryRef {
  own: boolean; relation: Relation; lands: number; titles: { kind: string; name: Named; house: HouseRef }[]; houses: (HouseRef & { lands: number; ruler: boolean })[];
}
export interface Ratings { countries: (CountryRef & { lands: number; own: boolean })[]; houses: (HouseRef & { title: string; lands: number; own: boolean })[] }
export interface ScienceBlock { known: { key: string; by: HouseRef | null; at: string | null }[]; available: { key: string; branch: string; tier: number; have: number; need: number }[]; all: { key: string; branch: string; tier: number }[] }
export interface WarBlock {
  wars: { id: number; side: string; role: string; casus: string; enemy: HouseRef | null; target: { id: number; name: Named } | null; day: number; nextCost: number; knockedOutAt: string | null }[];
  calls: { id: number; warId: number; kind: string; side: string }[];
  casus: { casus: string; against: HouseRef | null; territories: { id: number; name: Named }[] }[];
  siegeHere: boolean; rules: { holdDays: number; knockedOutHours: number; coin: string; baseCost: number; firstDayCost: number };
}
export interface PartyBlock { current: { id: number; leaderId: number; leader: boolean; guard: boolean; members: { id: number; name: string; houseId: number; guard: boolean; here: boolean; state: string }[] } | null; pending: { id: number; slimeName: string; leaderName: string }[]; max: number }
export interface PvpFight {
  fightId: number; side: 'a' | 'b'; round: number; outcome: string | null; me: string; them: string; themHouse: string | null; loot?: { item: string; quantity: number }[];
  myHp: number; myMax: number; theirHp: number; theirMax: number; last: { aAction: string; bAction: string; toA: number; toB: number } | null; crime: boolean; myAction: string | null; secondsLeft?: number | null;
}
/** Правила имени и цена следующего (GDD §4.2): price 0 — бесплатно, have — монет в казне. */
export type NameRules = { min: number; max: number; price: number; have: number };
export interface PvpBlock { starterZone: boolean; pkForbidden: boolean; outlaw: boolean; targets: { id: number; name: string; houseName: string | null; outlaw: boolean; busy: boolean; peace: boolean }[]; lootable: { id: number; kind: string; status: string }[]; fight: PvpFight | null; turnSeconds: number }
export interface RealmView {
  now: string; locked: Tutorial | null; slime: SlimeCore; free?: boolean; house?: HouseRef | null;
  realm?: RealmBlock | null; science?: ScienceBlock | null; war?: WarBlock | null; party?: PartyBlock | null; pvp?: PvpBlock | null;
  actions: Action[];
}

/** Кусок карты мира v2 (/api/world/chunk): туман войны — детали только у клеток seen (GDD §15.6). */
export interface WorldCell {
  q: number; r: number; xy: XY; terrain: string; flooded: boolean; territoryId: number | null; seen: boolean;
  town?: boolean; resources?: { key: string; level: string | null; amount?: number; max?: number }[]; monsters?: string[];
  /** Клетка в тумане: виды, что здесь водятся по местности и сезону (GDD §15.6). */
  habitat?: string[];
}
export interface WorldBuilding { id: number; q: number; r: number; kind: string; look?: string; status: string; own: boolean; relation: Relation | null; level: number | null; asset: { asset: string; fallback?: string; overlay: string | null }; attention: string[] }
/** Отношение рода слайма к роду игрока — цвет на карте (GDD §15.5). */
export type Relation = 'own' | 'ally' | 'stranger' | 'enemy';
export interface WorldSlime { relation: Relation; temperament: string | null; id: number; q: number; r: number; name: string; emoji: string | null; own: boolean; selected: boolean; houseName: string | null; outlaw: boolean; state: string | null; activityType: string | null; afk: boolean; attention: string[]; route: { q: number; r: number }[] }
export interface WorldBoss { id: number; q: number; r: number; key: string; hp: number; hpMax: number; ruins: boolean }
export interface WorldChunk {
  now: string; center: { q: number; r: number }; radius: number; visionRadius: number; self: SlimeCore | null; season: string;
  cells: WorldCell[]; territories: Record<string, { ru: string | null; en: string | null; starter: boolean }>;
  buildings: WorldBuilding[]; slimes: WorldSlime[]; bosses: WorldBoss[];
  /** Мощёные дороги (GDD §3.9.10): рёбра между соседними клетками; building — ещё мостят. */
  roads?: { a: { q: number; r: number }; b: { q: number; r: number }; broken: boolean; building?: boolean }[];
}

/** Верхняя полоса игры (/api/hud): род, монеты рода, запас вдохновения, слаймы, сезон и погода. */
export interface HudView {
  now: string; house: { id: number; name: string | null }; coins: Record<string, number>;
  inspiration: { items: number; days: number; testMode: boolean };
  slimes: { n: number; max: number; trouble: number }; climate: { season: string; day: number; weather: string };
}
export interface PathPreview { slimeId: number; to: { q: number; r: number }; path: { steps: number; ms: number; path: { q: number; r: number }[] } | null }

/** Режим стройки (/api/world/build): каталог видов и клетки, где выбранный вид можно заложить. */
export type BuildGroup = 'land' | 'extract' | 'process' | 'farm' | 'building';
export interface BuildKind { kind: string; cost: Record<string, number>; builder: number; group: BuildGroup; claims: boolean; claimless: boolean; townHall: boolean; quarter: boolean }
export interface BuildCell { q: number; r: number; xy: XY; here: boolean; quarter: boolean; steps: number }
export interface BuildView {
  locked: Tutorial | null; kinds: BuildKind[]; kind: string | null; center?: { q: number; r: number }; radius?: number;
  slime?: { id: number; q: number; r: number; free: boolean }; cells: BuildCell[]; reasons: Record<string, number>; limits: Record<string, number>;
}
