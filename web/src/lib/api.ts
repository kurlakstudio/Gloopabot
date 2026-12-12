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
  id: number; name: string; emoji: string | null; state: string; q: number; r: number;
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
  | { name: 'craft'; recipe: string; output: string; quantity: number; minutes: number };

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
