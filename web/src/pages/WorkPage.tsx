import { useQuery } from '@tanstack/react-query';
import { api, type Action, type FightBlock as Fight, type FightResult, type SlimeCore, type WorkView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { PVP_EMOJI } from '../lib/actions';
import { durText } from '../lib/items';
import { onlyBlock } from '../lib/fightStamina';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Timer } from '../components/Timer';
import { Html } from '../components/Html';

type Act = ReturnType<typeof useAction>;
type T = (key: string, params?: Record<string, string | number | undefined>) => string;

const FIGHT_NAMES: Action['name'][] = ['hunt', 'raid', 'fight_turn'];
const stack = (t: T, list: { typeKey: string; quantity: number }[]) => list.map((l) => `${t(`item.${l.typeKey}`)} ×${l.quantity}`).join(', ') || '—';

/**
 * Бой с монстром (GDD §3.6.1) — как сообщение боя у бота (fight-view): раунд, здоровье, прошлый
 * раунд, подсказка о повадках, ходы 💥💦🛡🏃 и таймер хода. Исход последнего хода — из ответа действия.
 */
function FightView({ fight, slime, actions, action }: { fight: Fight; slime: SlimeCore; actions: Action[]; action: Act }) {
  const { t } = useLocale();
  const act = (a: string) => `${PVP_EMOJI[a]} ${t(`fight.act_${a}`)}`;
  return (
    <div className="scenario current">
      <Html text={t('fight.title', { name: slime.name, monster: t(`monster.${fight.monster}`), round: fight.round })} />
      <p>{t('fight.bars_stamina', { hp: slime.status.hp, hpMax: slime.status.hpMax, stamina: Math.floor(slime.status.stamina), staminaMax: Math.round(slime.status.staminaMax), mhp: fight.monsterHp, mhpMax: fight.monsterMax })}</p>
      {fight.last && <p>{t('fight.round_line', { me: act(fight.last.me), it: act(fight.last.it), dealt: fight.last.dealt, taken: fight.last.taken })}</p>}
      {fight.last?.wanted && <p>{t('fight.no_stamina', { action: t(`fight.act_${fight.last.wanted}`) })}</p>}
      {onlyBlock(slime.status.stamina, fight.staminaCost) && <p className="muted">{t('fight.low_stamina', { attack: fight.staminaCost.melee, restore: fight.tiredRestore })}</p>}
      <Html className="hint" text={t('fight.habit_hint')} />
      {fight.afk ? <p className="muted">{t('web.fight_afk', { tactic: t(`afk.tactic_${fight.tactic ?? 'block'}`) })}</p>
        : <p>{t('fight.choose', { seconds: fight.turnSeconds })} {fight.turnUntil && <Timer endsAt={fight.turnUntil} />}</p>}
      <ActionButtons actions={actions} only={['fight_turn']} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />
    </div>
  );
}

/** Чужая стройка — сначала «точно помочь?» (GDD §3.9.2), как у бота. */
function confirmHelp(t: ReturnType<typeof useLocale>['t'], a: Action): boolean {
  if (a.name !== 'site_deliver' || !a.foreign) return true;
  const text = t('land.help_confirm_deliver', { house: a.houseName ?? t('common.house_nameless'), kind: t(`building.${a.kind}`), pct: a.pct ?? 0, x: a.xy?.x ?? 0, y: a.xy?.y ?? 0 });
  return window.confirm(text.replace(/<[^>]+>/g, ''));
}

/** Итог последнего хода, охоты или вылазки — текстами бота (fight.win / fled / dead, hunt.searching). */
function FightOutcome({ r, name }: { r: FightResult; name: string }) {
  const { t } = useLocale();
  const monster = r.monster ? t(`monster.${r.monster}`) : '—';
  if (!r.found) return <Html className="muted" text={t('hunt.searching')} />;
  if (r.outcome === 'start' || r.outcome === 'continue') return r.bossMet ? <Html text={t('hunt.found_boss', { name, monster })} /> : null;
  const lines: string[] = [];
  if (r.round) lines.push(t('fight.round_line', { me: `${PVP_EMOJI[r.round.slimeAction]} ${t(`fight.act_${r.round.slimeAction}`)}`, it: `${PVP_EMOJI[r.round.monsterAction]} ${t(`fight.act_${r.round.monsterAction}`)}`, dealt: r.round.damageToMonster, taken: r.round.damageToSlime }));
  if (r.round?.wanted) lines.push(t('fight.no_stamina', { action: t(`fight.act_${r.round.wanted}`) }));
  if (r.outcome === 'win') lines.push(t('fight.win', { name, monster, loot: stack(t, r.loot) }));
  else if (r.outcome === 'raid_over') lines.push(t('raid.over', { name, monster }));
  else if (r.outcome === 'fled') lines.push(r.loot.length ? t('fight.held_out', { name, monster, loot: stack(t, r.loot) }) : t('fight.fled', { name, monster }));
  else if (r.outcome === 'dead') {
    lines.push(t('fight.dead', { name, monster }));
    lines.push(r.lost.length ? t('fight.dead_lost', { list: stack(t, r.lost) }) : t('fight.dead_nothing_lost'));
    if (r.worn.length) lines.push(t('fight.dead_worn', { list: r.worn.map((w) => `${t(`item.${w.typeKey}`)} ${w.from} → ${w.to}`).join(', ') }));
  }
  for (const skill of r.mastered) lines.push(t('skill.mastered', { name, skill: t(`skill.${skill}`) }));
  return <div className="scenario">{lines.map((l, i) => <Html key={i} text={l} />)}</div>;
}

// 🔨 Дела из read-модели /api/work: клетка и её ресурсы, убежище и отдых, надетое, кнопки дел,
// охота и бой с монстром, боссы и руины территории (этап 7).
export function WorkPage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['work', slimeId], queryFn: () => api<WorkView>(screenPath('work', slimeId)) });
  const action = useAction(slimeId);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const w = view.data!;
  const outcome = action.last && FIGHT_NAMES.includes(action.last.name) && action.result ? (action.result as unknown as FightResult) : null;
  return (
    <>
      {w.fight && <FightView fight={w.fight} slime={w.slime} actions={w.actions} action={action} />}
      {outcome && !w.fight && <FightOutcome r={outcome} name={w.slime.name} />}
      <h3>{t('web.here')}</h3>
      <p>{t('slime.terrain', { terrain: t(`terrain.${w.cell.terrain}`), x: w.cell.q, y: w.cell.r })}{w.cell.starterZone ? ` · ${t('slime.starter_zone')}` : ''}</p>
      {w.resources.length > 0 && (
        <p>{t('web.resources')}: {w.resources.map((r) => `${t(`item.${r.resource}`)}${!r.inSeason ? ' 🍂' : r.depleted ? ' 🪫' : r.reserve ? ` (≈${r.reserve.amount}/${r.reserve.max})` : ''}`).join(', ')}</p>
      )}
      {w.resources.filter((r) => r.reserve?.boss && r.inSeason && !r.depleted).map((r) => (
        <p key={r.resource} className="err">{t('world.reserve_low', { resource: t(`item.${r.resource}`), n: r.reserve!.amount, max: r.reserve!.max, boss: t(`monster.${r.reserve!.boss}`) })}</p>
      ))}
      {w.monsters.length > 0 && <p>{t('web.monsters')}: {w.monsters.map((m) => t(`monster.${m}`)).join(', ')}</p>}
      {!w.resources.length && !w.monsters.length && <p className="muted">{t('work.nothing_here')}</p>}
      {w.bosses.map((b) => (
        <p key={b.id}>{b.ruins ? t('ruins.boss_line', { hp: b.hp, max: b.hpMax }) : t('raid.boss_line', { boss: t(`monster.${b.bossKey}`), resource: t(`item.${b.resource}`), hp: b.hp, max: b.hpMax })}</p>
      ))}

      <h3>{t('web.shelter_rest')}</h3>
      <p>
        {w.shelter
          ? `${t(w.shelter.work ? 'house.work_bed_line' : 'house.shelter_line', { kind: t(`building.${w.shelter.kind}`), x: w.shelter.q, y: w.shelter.r })} — ${w.shelter.here ? t('house.shelter_here') : t('web.shelter_steps', { n: w.shelter.steps })}`
          : t('house.no_shelter')}
      </p>
      {w.rest && <p>{t('web.rest', { pct: w.rest.pct })} <Timer endsAt={w.rest.until} /></p>}
      {w.sickUntil && <p>{t('web.sick')} <Timer endsAt={w.sickUntil} /></p>}
      {w.overload && <p className="err">{t('inventory.overload', { weight: w.overload.weight, max: w.overload.max, n: w.overload.multiplier })}</p>}
      {w.job && <p>{t('web.job', { post: t(`job.post_${w.job.post}`), building: t(`building.${w.job.kind}`), x: w.job.q, y: w.job.r })}</p>}
      <p>{w.gear.length ? t('work.gear', { list: w.gear.map((g) => `${t(`item.${g.typeKey}`)}${g.durability != null ? ` ${durText(t, g.durability, g.durMax)}` : ''}`).join(', ') }) : t('work.gear_none')}</p>

      <h3>{t('web.actions')}</h3>
      {w.resources.filter((r) => r.slow.length && r.inSeason && !r.depleted).map((r) => (
        <p key={r.resource} className="muted">{t('gather.slow_line', { resource: t(`item.${r.resource}`), why: r.slow.map((k) => t(k)).join(', ') })}</p>
      ))}
      <ActionButtons actions={w.actions.filter((a) => a.name !== 'fight_turn')} onAct={(a) => { if (confirmHelp(t, a)) action.act(a); }} pendingKey={action.pendingKey} error={w.fight ? null : action.error} emptyKey="web.no_actions" />
    </>
  );
}
