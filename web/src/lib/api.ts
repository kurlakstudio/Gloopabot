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
  textKey: string;
  params: Record<string, ParamRef | string | number | null>;
}

export interface SlimeCore {
  id: number; name: string; emoji: string | null; state: string; q: number; r: number; xy: XY;
  afk: boolean; autoplay: boolean; temperament: string | null; status: Status; activity: Activity | null;
}

export interface SlimeBrief { id: number; name: string; emoji: string | null; state: string; afk: boolean; activityType: string | null; hp: number; hpMax: number }

/** Действия read-моделей: имя и параметры для вызова и подписи (см. src/views/*). */
export type Action =
  | { name: 'stop' }
  | { name: 'sleep'; shelter: boolean; kind: string | null; hasShelter: boolean }
  | { name: 'gather'; resource: string; minutes: number; inSeason: boolean; depleted: boolean }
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
  | { name: 'step_add'; id: string; steps?: AfkStep[] } | { name: 'step_delete'; id: string; index: number }
  | { name: 'reaction'; key?: 'hpLow' | 'toolBroken' | 'attacked' | 'badFood'; value?: string | number };

/** Шаг сценария АФК (behavior.scenarios[].steps, GDD §3.5.3). */
export type AfkStep =
  | { type: 'go'; target: { kind: 'starter' | 'origin' | 'shelter' | 'storage' } | { kind: 'building' | 'waypoint' | 'territory'; id: number } }
  | { type: 'gather'; resource: string; until: { kind: 'count' | 'times'; n: number } | { kind: 'full' } }
  | { type: 'craft'; recipe: string; until: { kind: 'materials' } | { kind: 'times'; n: number } }
  | { type: 'hunt'; until: { kind: 'wins'; n: number } | { kind: 'hp_above'; pct: number }; tactic: string }
  | { type: 'eat' } | { type: 'collect' } | { type: 'deliver' } | { type: 'build' } | { type: 'siege' }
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

export interface SlimeView {
  now: string;
  selectedSlimeId: number | null;
  slime: SlimeCore;
  slimes: SlimeBrief[];
  tutorial: Tutorial | null;
  actions: Action[];
}

export interface Gear { id: number; typeKey: string; slot: string; durability: number | null; durMax: number | null }

export interface WorkView {
  now: string;
  slime: SlimeCore;
  cell: { q: number; r: number; terrain: string; territoryId: number | null; starterZone: boolean; town: boolean };
  resources: { resource: string; minutes: number; skill: string; inSeason: boolean; depleted: boolean }[];
  monsters: string[];
  bosses: { id: number; bossKey: string; resource: string; hp: number; hpMax: number; ruins: boolean }[];
  shelter: { buildingId: number; kind: string; q: number; r: number; here: boolean; steps: number } | null;
  rest: { pct: number; until: string } | null;
  sickUntil: string | null;
  gear: Gear[];
  overload: { weight: number; max: number; multiplier: number } | null;
  fleeSeconds: number;
  job: { buildingId: number; post: string; kind: string; q: number; r: number; dayStartedAt: string; dayMinutes: number; here: boolean | null } | null;
  actions: Action[];
}

export interface GearBonus { damage: Record<string, number>; armor: number; tool: string | null; gatherSpeed: Record<string, number> }

export interface Item {
  id: number; typeKey: string; kind: 'gear' | 'book' | 'food' | 'other'; quantity: number; quality: number | null; makerName: string | null; equippedSlot: string | null;
  slot?: string; durability?: number; durMax?: number; bonus?: GearBonus | null; repair?: { material: string; cost: number; skill: string } | null;
  book?: { skill: string; milestone: number; author: string | null; copyist: string | null };
}

export interface Recipe {
  key: string; skill: string; output: string; quantity: number; minutes: number; inputs: Record<string, number>;
  station: string | null; knowledge: string | null; missing: { typeKey: string; need: number; have: number }[];
  needsStation: string | null; needsKnowledge: string | null; available: boolean;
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

export interface Config { botUsername: string | null; devLogin: boolean; localeVersion: string }

export interface MapTile {
  q: number; r: number; xy: XY; x: number; y: number; terrain: string; territoryId: number | null; distance: number;
  flooded: boolean; passable: boolean; slimes: number; buildings: string[]; monsters: string[];
  boss: { key: string; hp: number; hpMax: number } | null; icons: { resource: string; level: string }[];
  realm: { rulerId: number; own: boolean } | null;
}
export interface MapContextTile { q: number; r: number; xy: XY; x: number; y: number; terrain: string; distance: number; passable: boolean }
export interface MapScene {
  signature: string; width: number; height: number; hex: { size: number; squash: number };
  tiles: MapTile[]; context: MapContextTile[];
  labels: { territoryId: number; text: string; x: number; y: number }[];
  realmLabels: { text: string; own: boolean; color: string; x: number; y: number }[];
}
export interface GotoTarget {
  key: string; kind: GotoKind; q: number; r: number; xy: XY; steps: number; name?: string | null; terrain?: string | null;
  territory?: Named; buildingKind?: string; status?: string; starterZone?: boolean;
}
export interface Waypoint { id: number; q: number; r: number; xy: XY; name: string | null; terrain: string | null; territory: Named }
export interface MapView {
  now: string;
  locked: Tutorial | null;
  slime: SlimeCore;
  cell?: {
    q: number; r: number; xy: XY; terrain: string; territoryId: number | null; starterZone: boolean;
    region: Named; district: Named; territory: Named;
    owner: { houseId: number; own: boolean; houseName: string | null; firstSlime: string | null; realmName: string | null; access: string; toll: { coin: string; amount: number } | null } | null;
    buildings: { id: number; kind: string; status: string; houseId: number; own: boolean }[];
  };
  climate?: { season: string; day: number; weather: string };
  nearby?: { id: number; name: string; houseId: number; houseName: string | null; own: boolean }[];
  arrows?: { dir: Dir; q: number; r: number; xy: XY; terrain: string | null; passable: boolean; flooded: boolean; stepMs: number | null }[];
  overload?: boolean;
  route?: { q: number; r: number }[];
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
  realms: { rulerId: number; name: string; own: boolean; color: string; cells: number }[];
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
  tradeGoods: string[]; stockItems: string[];
  sites: { id: number; kind: string; q: number; r: number; xy: XY }[];
  quests: { id: number; template: string; title: Named }[];
  types: Record<string, boolean>;
  choices: {
    gatherCount: number[]; gatherTimes: number[]; craftTimes: number[]; huntWins: number[]; huntHpAbove: number[]; sellQty: number[];
    stock: { ge: number[]; lt: number[] }; tactics: string[]; stopHp: number[]; hpThresholds: number[]; badFood: string[];
    seasons: string[]; coins: string[]; prices: number[]; cityRoles: string[];
  };
}
export interface AfkView {
  now: string; locked: Tutorial | null; slime: SlimeCore;
  afk?: boolean; inspiration?: { mode: 'test' | 'trial' | 'active' | 'none'; until: string | null };
  limits?: { scenarios: number; steps: number }; mastered?: string[];
  scenarios?: AfkScenario[];
  reactions?: { hpLow: number; toolBroken: 'skip' | 'continue'; attacked: 'fight' | 'flee'; badFood: 'eat' | 'no_poor' | 'no_bad' };
  presets?: { key: string; resource: string | null; missing: string[] }[];
  editor?: AfkEditor | null;
  actions: Action[];
}
