import type { DiaryEntry } from './api';
import type { Params } from './i18n';

type T = (key: string, params?: Params) => string;

/** Строка «Последних дел» — зеркало diaryText бота (src/sim/diary.js, GDD §8.3). */
export function diaryText(t: T, e: DiaryEntry): string {
  const params: Params = { ...e.params, ...e.names };
  for (const [k, key] of Object.entries(e.keys)) params[k] = t(key);
  for (const [k, list] of Object.entries(e.lists)) params[k] = list.map((x) => `${t(`item.${x.typeKey}`)} ×${x.quantity}`).join(', ');
  return t(e.key, params);
}
