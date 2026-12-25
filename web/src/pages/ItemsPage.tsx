import { useQuery } from '@tanstack/react-query';
import { api, type Item, type ItemsView, type Recipe } from '../lib/api';
import { useLocale } from '../lib/locale';
import { QUALITY_ICON, stackName } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { useItemFilter } from '../components/ItemFilter';
import { bonusText, durText } from '../lib/items';

function ItemLine({ it }: { it: Item }) {
  const { t } = useLocale();
  const quality = it.quality != null ? QUALITY_ICON[it.quality] ?? '' : '';
  const maker = it.makerName ? t('inventory.maker', { maker: it.makerName }) : '';
  if (it.kind === 'gear') {
    return <li>{t('inventory.gear_item', { item: t(`item.${it.typeKey}`), quality, maker, dur: durText(t, it.durability, it.durMax), bonus: bonusText(t, it.bonus) })}</li>;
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
      {r.bonus && <div className="hint">{bonusText(t, r.bonus)}</div>}
    </li>
  );
}

// 🎒 Вещи из read-модели /api/items: сумка, надетое, еда, ремесло; кнопки — из actions.
export function ItemsPage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['items', slimeId], queryFn: () => api<ItemsView>(screenPath('items', slimeId)) });
  const action = useAction(slimeId);
  const bag = useItemFilter(view.data?.inventory ?? []);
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
      <p>{v.equipped.length ? t('work.gear', { list: v.equipped.map((g) => `${t(`item.${g.typeKey}`)} ${durText(t, g.durability, g.durMax)}`).join(', ') }) : t('work.gear_none')}</p>
      {bag.bar}
      {v.inventory.length ? <ul className="items">{bag.shown.map((it) => <ItemLine key={it.id} it={it} />)}</ul> : <p className="muted">{t('inventory.empty')}</p>}
      {same.length > 0 && <p className="muted">{t('inventory.cant_eat_same', { items: same.join(', '), pct: v.rules.canEatBelowPct })}</p>}
      {cant('slots_full').length > 0 && <p className="muted">{t('inventory.cant_eat_full', { slots: v.slime.status.foodMax })}</p>}
      {cant('sleeping').length > 0 && <p className="muted">{t('inventory.cant_eat_sleeping')}</p>}
      <ActionButtons actions={v.actions} only={['eat', 'equip', 'repair', 'stop']} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />

      <h3>{t('gear.title')}</h3>
      {v.equipped.length ? (
        <ul className="items">
          {v.equipped.map((it) => (
            <li key={it.id}>{t('gear.slot_item', { slot: t(`slot.${it.equippedSlot}`), item: stackName(t, it.typeKey, it.quality), dur: durText(t, it.durability, it.durMax), bonus: bonusText(t, it.bonus) })}</li>
          ))}
        </ul>
      ) : <p className="muted">{t('gear.empty')}</p>}
      <ActionButtons actions={v.actions} only={['equip_best', 'unequip_all', 'unequip']} onAct={action.act} pendingKey={action.pendingKey} />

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

