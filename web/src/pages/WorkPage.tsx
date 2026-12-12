import { useQuery } from '@tanstack/react-query';
import { api, type WorkView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Timer } from '../components/Timer';

// 🔨 Дела из read-модели /api/work: клетка и её ресурсы, убежище и отдых, надетое, кнопки дел.
export function WorkPage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['work', slimeId], queryFn: () => api<WorkView>(screenPath('work', slimeId)) });
  const action = useAction(slimeId);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const w = view.data!;
  return (
    <>
      <h3>{t('web.here')}</h3>
      <p>{t('slime.terrain', { terrain: t(`terrain.${w.cell.terrain}`), x: w.cell.q, y: w.cell.r })}{w.cell.starterZone ? ` · ${t('slime.starter_zone')}` : ''}</p>
      {w.resources.length > 0 && (
        <p>{t('web.resources')}: {w.resources.map((r) => `${t(`item.${r.resource}`)}${!r.inSeason ? ' 🍂' : r.depleted ? ' 🪫' : ''}`).join(', ')}</p>
      )}
      {w.monsters.length > 0 && <p>{t('web.monsters')}: {w.monsters.map((m) => t(`monster.${m}`)).join(', ')}</p>}
      {!w.resources.length && !w.monsters.length && <p className="muted">{t('work.nothing_here')}</p>}
      {w.bosses.map((b) => (
        <p key={b.id}>{b.ruins ? t('ruins.boss_line', { hp: b.hp, max: b.hpMax }) : t('raid.boss_line', { boss: t(`monster.${b.bossKey}`), resource: t(`item.${b.resource}`), hp: b.hp, max: b.hpMax })}</p>
      ))}

      <h3>{t('web.shelter_rest')}</h3>
      <p>
        {w.shelter
          ? `${t('house.shelter_line', { kind: t(`building.${w.shelter.kind}`), x: w.shelter.q, y: w.shelter.r })} — ${w.shelter.here ? t('house.shelter_here') : t('web.shelter_steps', { n: w.shelter.steps })}`
          : t('house.no_shelter')}
      </p>
      {w.rest && <p>{t('web.rest', { pct: w.rest.pct })} <Timer endsAt={w.rest.until} /></p>}
      {w.sickUntil && <p>{t('web.sick')} <Timer endsAt={w.sickUntil} /></p>}
      {w.overload && <p className="err">{t('inventory.overload', { weight: w.overload.weight, max: w.overload.max, n: w.overload.multiplier })}</p>}
      {w.job && <p>{t('web.job', { post: t(`job.post_${w.job.post}`), building: t(`building.${w.job.kind}`), x: w.job.q, y: w.job.r })}</p>}
      <p>{w.gear.length ? t('work.gear', { list: w.gear.map((g) => `${t(`item.${g.typeKey}`)}${g.durability != null ? ` ${g.durability}/${g.durMax}` : ''}`).join(', ') }) : t('work.gear_none')}</p>

      <h3>{t('web.actions')}</h3>
      <ActionButtons actions={w.actions} onAct={action.act} pendingKey={action.pendingKey} error={action.error} emptyKey="web.no_actions" />
    </>
  );
}
