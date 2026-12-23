import { useQuery } from '@tanstack/react-query';
import { api, type GearBonus, type Item, type ItemsView, type Recipe } from '../lib/api';
import { useLocale } from '../lib/locale';
import { QUALITY_ICON } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import type { Params } from '../lib/i18n';

type T = (key: string, params?: Params) => string;

/** Что даёт снаряжение словами — те же ключи gear.bonus_*, что у gearBonus бота. */
function bonusText(t: T, b: GearBonus | null | undefined): string {
  if (!b) return '';
  const parts: string[] = [];
  for (const [action, n] of Object.entries(b.damage)) if (n) parts.push(t('gear.bonus_damage', { skill: t(`skill.${action}`), n }));
  if (b.armor) parts.push(t('gear.bonus_armor', { n: b.armor }));
  if (b.tool) parts.push(t('gear.bonus_tool', { skill: t(`skill.${b.tool}`) }));
  for (const [skill, pct] of Object.entries(b.gatherSpeed)) parts.push(t('gear.bonus_speed', { skill: t(`skill.${skill}`), pct }));
  if (b.moveSpeed) parts.push(t('gear.bonus_move', { pct: b.moveSpeed }));
  return parts.join(', ');
}

function ItemLine({ it }: { it: Item }) {
  const { t } = useLocale();
  const quality = it.quality != null ? QUALITY_ICON[it.quality] ?? '' : '';
  const maker = it.makerName ? t('inventory.maker', { maker: it.makerName }) : '';
  if (it.kind === 'gear') {
    return <li>{t('inventory.gear_item', { item: t(`item.${it.typeKey}`), quality, maker, dur: it.durability, durMax: it.durMax, bonus: bonusText(t, it.bonus) })}</li>;
  }
  if (it.kind === 'book' && it.book) {
    return <li>📖 {t('book.line', { skill: t(`skill.${it.book.skill}`), milestone: it.book.milestone, author: it.book.author ?? '?', copy: it.book.copyist ? t('book.copied_by', { name: it.book.copyist }) : '' })}</li>;
  }
  return <li>{t('inventory.item', { item: t(`item.${it.typeKey}`), quantity: it.quantity, quality, maker })}</li>;
}

function RecipeLine({ r }: { r: Recipe }) {
  const { t } = useLocale();
  const inputs = Object.entries(r.inputs).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
  const item = `${t(`item.${r.output}`)}${r.quantity > 1 ? ` ×${r.quantity}` : ''}`;
  return (
    <li className={r.available ? 'ready' : 'muted'}>
      {t(r.missing.length ? 'cook.recipe_missing' : 'cook.recipe_ready', { item, inputs, minutes: r.minutes })}
      {r.station ? ` ${t('cook.needs_station', { station: t(`building.${r.station}`) })}` : ''}
      {r.needsKnowledge ? ` ${t('cook.needs_knowledge', { knowledge: t(`science.k_${r.needsKnowledge}`) })}` : ''}
    </li>
  );
}

// 🎒 Вещи из read-модели /api/items: сумка, надетое, еда, ремесло; кнопки — из actions.
export function ItemsPage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['items', slimeId], queryFn: () => api<ItemsView>(screenPath('items', slimeId)) });
  const action = useAction(slimeId);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const v = view.data!;
  const cant = (refusal: string) => v.food.filter((f) => f.refusal === refusal).map((f) => t(`item.${f.typeKey}`));
  const same = cant('same_food');
  const bySkill = new Map<string, Recipe[]>();
  for (const r of v.recipes) bySkill.set(r.skill, [...(bySkill.get(r.skill) ?? []), r]);
  return (
    <>
      <h3>{t('inventory.title', { name: `${v.slime.emoji ? `${v.slime.emoji} ` : ''}${v.slime.name}`, weight: v.load.weight, weightMax: v.load.weightMax, slots: v.load.slots, slotsMax: v.load.slotsMax })}</h3>
      {v.load.over && <p className="err">{t('inventory.overload', { weight: v.load.weight, max: v.load.weightMax, n: v.rules.overloadMultiplier })}</p>}
      {v.inventory.length ? <ul className="items">{v.inventory.map((it) => <ItemLine key={it.id} it={it} />)}</ul> : <p className="muted">{t('inventory.empty')}</p>}
      {same.length > 0 && <p className="muted">{t('inventory.cant_eat_same', { items: same.join(', '), pct: v.rules.canEatBelowPct })}</p>}
      {cant('slots_full').length > 0 && <p className="muted">{t('inventory.cant_eat_full', { slots: v.slime.status.foodMax })}</p>}
      {cant('sleeping').length > 0 && <p className="muted">{t('inventory.cant_eat_sleeping')}</p>}
      <ActionButtons actions={v.actions} only={['eat', 'equip', 'repair', 'stop']} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />

      <h3>{t('gear.title')}</h3>
      {v.equipped.length ? (
        <ul className="items">
          {v.equipped.map((it) => (
            <li key={it.id}>{t('gear.slot_item', { slot: t(`slot.${it.equippedSlot}`), item: t(`item.${it.typeKey}`), dur: it.durability, durMax: it.durMax, bonus: bonusText(t, it.bonus) })}</li>
          ))}
        </ul>
      ) : <p className="muted">{t('gear.empty')}</p>}
      <ActionButtons actions={v.actions} only={['unequip']} onAct={action.act} pendingKey={action.pendingKey} />

      <h3>{t('cook.title')}</h3>
      {[...bySkill.entries()].map(([skill, list]) => {
        const s = v.skills[skill];
        return (
          <div key={skill} className="recipe-group">
            <p className="skill-head">{t('cook.skill_header', { skill: t(`skill.${skill}`), practice: s?.practice ?? 0, cap: s?.cap ?? 0, mastery: s?.mastered ? t('skills.mastered') : t('skills.mastery_progress', { n: s?.manualSuccesses ?? 0, max: s?.masteryMax ?? 0 }) })}</p>
            <ul className="items">{list.map((r) => <RecipeLine key={r.key} r={r} />)}</ul>
          </div>
        );
      })}
      <p className="hint">{t('cook.quality_hint')}</p>
      <ActionButtons actions={v.actions} only={['craft']} onAct={action.act} pendingKey={action.pendingKey} emptyKey="web.no_recipes" />

      {v.storages.length > 0 && <p className="hint">{t('web.storages_here', { list: v.storages.map((s) => t(`building.${s.kind}`)).join(', ') })}</p>}
    </>
  );
}

