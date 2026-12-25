import type { AfkStepView, Named } from './api';
import type { Params } from './i18n';
import { QUALITY_ICON } from './actions';

// Текст шага сценария АФК — те же ключи afk.step_* / afk.until_*, что stepText в src/handlers/afk-view.js.

type T = (key: string, params?: Params) => string;
type Lang = 'ru' | 'en';

const pick = (lang: Lang, n: Named | undefined | null) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '?' : '?');

/** Куда ведёт шаг «Идти» — как placeName/territoryNames у бота. */
export function goTargetText(t: T, lang: Lang, step: Extract<AfkStepView, { type: 'go' }>): string {
  const k = step.target.kind;
  if (k === 'starter') return t('afk.target_starter');
  if (k === 'origin') return t('afk.target_origin');
  if (k === 'shelter') return t('afk.target_shelter');
  if (k === 'storage') return t('afk.target_storage');
  const info = step.targetInfo;
  const xy = info?.xy ? ` (${info.xy.x}, ${info.xy.y})` : '';
  if (k === 'building') return t('afk.target_building', { name: info ? `${t(`building.${info.buildingKind}`)}${xy}` : '?' });
  if (k === 'waypoint') return `📍 ${info ? (info.name ? `${info.name}${xy}` : `${pick(lang, info.territory)} · ${t(`terrain.${info.terrain || 'field'}`)}${xy}`) : '?'}`;
  return `«${info ? `${pick(lang, info.territory)}${xy}` : '?'}»`;
}

export function stepText(t: T, lang: Lang, step: AfkStepView): string {
  switch (step.type) {
    case 'go': return t('afk.step_go', { where: goTargetText(t, lang, step) });
    case 'gather': {
      const u = step.until;
      const until = u.kind === 'count' ? t('afk.until_count', { n: u.n }) : u.kind === 'full' ? t('afk.until_full') : t('afk.until_times', { n: u.n });
      return t('afk.step_gather', { item: t(`item.${step.resource}`), until });
    }
    case 'craft': {
      const until = step.until.kind === 'materials' ? t('afk.until_materials') : t('afk.until_times', { n: step.until.n });
      return t(step.skill === 'cooking' ? 'afk.step_cook' : 'afk.step_craft', { item: t(`item.${recipeOutput(step.recipe)}`), until });
    }
    case 'hunt': {
      const until = step.until.kind === 'wins' ? t('afk.until_wins', { n: step.until.n }) : t('afk.until_hp', { n: step.until.pct });
      return t('afk.step_hunt', { until, tactic: t(`afk.tactic_${step.tactic || 'counter'}`) });
    }
    case 'eat': return t('afk.step_eat');
    case 'eat_store': return t('afk.step_eat_store', {
      food: step.food === 'any' ? t('afk.eat_store_any', { n: step.slots }) : t(`item.${step.food}`),
      quality: step.minQuality > 1 ? t('afk.eat_store_quality', { icon: QUALITY_ICON[step.minQuality] ?? '' }) : ''
    });
    case 'store': return t('afk.step_store', { what: t('afk.all_but_food') });
    case 'fetch': return t('afk.step_fetch', { item: t(`item.${step.resource}`), n: step.n });
    case 'sell': return t('afk.step_sell', { item: t(`item.${step.resource}`), n: step.n, price: step.price, coin: t(`item.${step.coin}`) });
    case 'collect': return t('afk.step_collect');
    case 'deliver': return t('afk.step_deliver');
    case 'build': return t('afk.step_build');
    case 'quest': return t('afk.step_quest', { id: step.questId });
    case 'siege': return t('afk.step_siege');
    case 'city': return t(`afk.step_city_${step.role}`, { until: t('afk.until_times', { n: step.until?.n || 1 }) });
    case 'research': return t('afk.step_research', { until: t('afk.until_times', { n: step.until?.n || 1 }) });
    default: return '?';
  }
}

/** Ключ предмета-результата рецепта: сервер кладёт его в editor.recipes; для текста шага — по карте. */
const OUTPUTS: Record<string, string> = {};
export function registerRecipeOutputs(recipes: { key: string; output: string }[]) {
  for (const r of recipes) OUTPUTS[r.key] = r.output;
}
function recipeOutput(key: string) {
  return OUTPUTS[key] ?? key;
}
