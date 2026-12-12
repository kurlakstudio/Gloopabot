// Запросы к /api. Куки — те же, что у сайта (httpOnly сессия).

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...init });
  if (!res.ok) {
    let code = 'http_error';
    try { code = (await res.json()).error ?? code; } catch { /* тело не JSON */ }
    throw new ApiError(res.status, code);
  }
  return res.json() as Promise<T>;
}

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

export interface SlimeBrief { id: number; name: string; emoji: string | null; state: string; afk: boolean; activityType: string | null; hp: number; hpMax: number }

export interface SlimeView {
  now: string;
  selectedSlimeId: number | null;
  slime: {
    id: number; name: string; emoji: string | null; state: string; q: number; r: number;
    afk: boolean; autoplay: boolean; temperament: string | null; status: Status; activity: Activity | null;
  };
  slimes: SlimeBrief[];
}

export interface Config { botUsername: string | null; devLogin: boolean }
