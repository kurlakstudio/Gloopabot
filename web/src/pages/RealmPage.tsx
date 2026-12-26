import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type Buyout, type HouseRef, type Named, type PartyBlock, type PvpBlock, type RealmBlock, type RealmView, type ScienceBlock, type WarBlock } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionErrorText, PVP_EMOJI, renamePriceText } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Timer } from '../components/Timer';
import { PoliticsPanel, houseFull, type PoliticsScreen } from '../components/PoliticsPanel';
import type { Params } from '../lib/i18n';

type Act = ReturnType<typeof useAction>;
type Lang = 'ru' | 'en';
type T = (key: string, params?: Params) => string;

const pick = (lang: Lang, n: Named | null | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');
const houseName = (t: T, h: HouseRef | null | undefined) => h?.name ?? t('common.house_nameless');

/** Форма с одним полем (имя рода или слайма) — вместо текстового ввода бота. */
function NameForm({ placeholder, onSubmit, onCancel, busy }: { placeholder: string; onSubmit: (v: string) => void; onCancel: () => void; busy: boolean }) {
  const { t } = useLocale();
  const [v, setV] = useState('');
  return (
    <form className="wp-form" onSubmit={(e) => { e.preventDefault(); onSubmit(v); }}>
      <input value={v} autoFocus placeholder={placeholder} onChange={(e) => setV(e.target.value)} />
      <button type="submit" className="btn small" disabled={busy || !v.trim()}>{t('web.realm_send')}</button>
      <button type="button" className="btn small" onClick={onCancel}>{t('web.afk_cancel')}</button>
    </form>
  );
}

// 🏳 Страна (этап 6): страна и вассалы, наука, войны, отряд, ПК и разбой.
export function RealmPage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['realm', slimeId], queryFn: () => api<RealmView>(screenPath('realm', slimeId)) });
  const action = useAction(slimeId);
  const [politics, setPolitics] = useState<PoliticsScreen | null>(null);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const m = view.data!;
  if (m.locked) return <p className="tutorial">{t('tutorial.too_early', { n: m.locked.n, total: m.locked.total, step: t(`tutorial.hint_${m.locked.step}`) })}</p>;
  return (
    <>
      {m.pvp?.fight && <FightBlock pvp={m.pvp} actions={m.actions} action={action} />}
      {m.realm && <RealmBlockView r={m.realm} house={m.house ?? null} actions={m.actions} action={action} onOpen={setPolitics} />}
      {m.realm && <PoliticsPanel screen={politics} onOpen={setPolitics} action={action} />}
      {m.science && <ScienceBlockView s={m.science} />}
      {m.war && <WarBlockView w={m.war} actions={m.actions} action={action} />}
      {m.party && <PartyBlockView p={m.party} slimeName={m.slime.name} actions={m.actions} action={action} />}
      {m.pvp && !m.pvp.fight && <PvpBlockView pvp={m.pvp} actions={m.actions} action={action} />}
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}
    </>
  );
}

// ── Страна ───────────────────────────────────────────────────────────────────
function RealmBlockView({ r, house, actions, action, onOpen }: { r: RealmBlock; house: HouseRef | null; actions: Action[]; action: Act; onOpen: (s: PoliticsScreen) => void }) {
  const { t, lang } = useLocale();
  const [form, setForm] = useState<'oath' | 'invite' | 'alliance' | 'name' | null>(null);
  const busy = action.pendingKey != null;
  const proposals = actions.filter((a): a is Extract<Action, { name: 'realm_propose' }> => a.name === 'realm_propose');
  const taxes = actions.filter((a): a is Extract<Action, { name: 'realm_tax' }> => a.name === 'realm_tax');
  const pendingText = (kind: string, from: HouseRef | null) => t(`realm.pending_${kind}`, { house: houseName(t, from) });
  return (
    <>
      <h3>{t('realm.title', { house: houseName(t, house) })}</h3>
      {!r.hasRealm && <p>{t('realm.no_realm')}</p>}
      {r.hasRealm && r.knight && (
        <>
          <p>{t('realm.knight_title', { house: houseName(t, r.liege) })}</p>
          <p>{r.country ? t('realm.country', { name: r.country }) : t('realm.country_unnamed')} · {t('realm.ruler', { house: houseName(t, r.top) })}</p>
          <p className="hint">{t('realm.knight_hint')}</p>
        </>
      )}
      {r.hasRealm && !r.knight && (
        <>
          <p>{r.country ? t('realm.country', { name: r.country }) : t(r.ruler ? 'realm.country_unnamed_ruler' : 'realm.country_unnamed')}</p>
          <p>{r.ruler ? t('realm.ruler_self') : <>{t('realm.liege', { house: houseName(t, r.liege), rate: r.liege?.rate ?? 0 })} · {t('realm.ruler', { house: houseName(t, r.top) })}</>}</p>
          <p>{t('realm.titles')}</p>
          <ul className="items">{r.titles.length ? r.titles.map((x) => <TitleRow key={`${x.kind}:${x.id}`} x={x} r={r} actions={actions} action={action} />) : <li className="muted">{t('realm.none')}</li>}</ul>
          <p>{t('realm.vassals')}</p>
          <ul className="items">
            {!r.vassals.length && <li className="muted">{t('realm.none')}</li>}
            {r.vassals.map((v) => {
              const tax = taxes.find((a) => a.houseId === v.id);
              return (
                <li key={v.id}>
                  {v.knight ? t('realm.vassal_knight_line', { house: houseName(t, v) }) : t('realm.vassal_line', { house: houseName(t, v), rate: v.rate })}
                  {tax && (
                    <label className="refine"> {t('web.realm_tax_label')}
                      <select value={v.rate} disabled={busy} onChange={(e) => action.act({ ...tax, rate: Number(e.target.value) })}>
                        {r.taxRates.map((x) => <option key={x} value={x}>{x} %</option>)}
                      </select>
                    </label>
                  )}
                  {v.knight && <ActionButtons actions={actions.filter((a) => a.name === 'realm_release' && a.houseId === v.id)} onAct={action.act} pendingKey={action.pendingKey} />}
                </li>
              );
            })}
          </ul>
          <p className="hint">{t('realm.hint')}</p>
        </>
      )}
      {r.buyout && <BuyoutBlock b={r.buyout} actions={actions} action={action} />}
      {r.allies.length > 0 && (
        <>
          <p>{t('web.politics_allies')}</p>
          <ul className="items">
            {r.allies.map((h) => {
              const end = actions.find((a) => a.name === 'realm_break' && a.houseId === h.id);
              return (
                <li key={h.id}>
                  <button type="button" className="btn small" onClick={() => onOpen({ kind: 'house', id: h.id })}>{houseFull(t, h)}</button>{' '}
                  {h.endingAt && <span className="muted">{t('web.politics_ending')} <Timer endsAt={h.endingAt} /></span>}
                  {end && <button type="button" className="btn small danger" disabled={busy} onClick={() => { if (window.confirm(t('web.politics_break_confirm', { house: houseFull(t, h) }))) action.act(end); }}>{t('politics.btn_break')}</button>}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {r.pending.map((p) => (
        <p key={p.id}>{pendingText(p.kind, p.from)}{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'realm_respond', id: p.id, kind: p.kind, accept: true })}>{t('realm.btn_accept')}</button>{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'realm_respond', id: p.id, kind: p.kind, accept: false })}>{t('realm.btn_decline')}</button>
        </p>
      ))}
      <div className="action-grid">
        {actions.some((a) => a.name === 'realm_name') && <button type="button" className="btn action" onClick={() => setForm(form === 'name' ? null : 'name')}>{t('realm.btn_country_name')}</button>}
        {proposals.map((p) => <button key={p.kind} type="button" className="btn action" onClick={() => setForm(form === p.kind ? null : p.kind)}>{t(p.kind === 'oath' ? 'realm.btn_oath' : p.kind === 'invite' ? 'realm.btn_invite' : 'realm.btn_alliance')}</button>)}
        {actions.some((a) => a.name === 'realm_leave') && <button type="button" className="btn action danger" disabled={busy} onClick={() => { if (window.confirm(t('realm.leave_confirm'))) action.act({ name: 'realm_leave' }); }}>{t('realm.btn_leave')}</button>}
      </div>
      {form === 'name' && <NameForm busy={busy} placeholder={t('realm.country_prompt', r.nameRules)} onCancel={() => setForm(null)} onSubmit={(v) => { action.act({ name: 'realm_name', newName: v }); setForm(null); }} />}
      {form && form !== 'name' && <NameForm busy={busy} placeholder={t(`realm.prompt_${form}`)} onCancel={() => setForm(null)} onSubmit={(v) => { action.act({ name: 'realm_propose', kind: form, house: v }); setForm(null); }} />}
    </>
  );
}

/** «💰 Выкуп земель» (GDD §3.9.3a): право, что можно выкупить, покупка раз в день — с вопросом. */
function BuyoutBlock({ b, actions, action }: { b: Buyout; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const [open, setOpen] = useState(false);
  const kind = b.seat ? t(`building.${b.seat.kind}`) : '';
  const [wait, after] = t('seat.buyout_wait', { left: '\u0000' }).split('\u0000');
  const state = !b.seat ? 'seat.buyout_no_seat' : b.active ? 'seat.buyout_seat' : b.seat.status === 'active' ? 'seat.buyout_no_title' : 'seat.buyout_neglected';
  return (
    <>
      <p><button type="button" className="btn small" aria-expanded={open} onClick={() => setOpen(!open)}>{t('seat.btn_buyout')}</button></p>
      {open && (
        <div className="refine">
          <p className="hint">{t('seat.buyout_rules', { price: b.price, days: b.holdDays })}</p>
          <p>{t('seat.buyout_have', { have: b.have })}</p>
          <p>{t(state, { kind })}</p>
          {b.active && b.nextAt && <p>{wait}<Timer endsAt={b.nextAt} />{after}</p>}
          {b.active && !b.nextAt && b.have < b.price && <p className="err">{t('seat.error_no_money', { n: b.price })}</p>}
          {b.active && <p>{b.lands.length ? t('seat.buyout_lands', { n: b.lands.length }) : t('seat.buyout_empty')}</p>}
          <ul className="items">
            {b.lands.map((x) => {
              const buy = actions.find((a) => a.name === 'land_buy' && a.id === x.id);
              return (
                <li key={x.id}>
                  {t('seat.land_line', { territory: pick(lang, x.name), district: pick(lang, x.district) })}{' '}
                  {buy && <button type="button" className="btn small" disabled={action.pendingKey != null}
                    onClick={() => { if (window.confirm(t('seat.buy_confirm', { territory: pick(lang, x.name), n: b.price, have: b.have, days: b.holdDays }))) action.act(buy); }}>{t('seat.btn_buy', { n: b.price })}</button>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </>
  );
}

/** Титул и «✏️ Имя» владения — за монеты казны (GDD §3.8.3, §4.2). */
function TitleRow({ x, r, actions, action }: { x: RealmBlock['titles'][number]; r: RealmBlock; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const [open, setOpen] = useState(false);
  const rename = actions.find((a): a is Extract<Action, { name: 'land_rename' }> => a.name === 'land_rename' && a.kind === x.kind && a.id === x.id);
  const rules = { ...r.nameRules, price: x.price };
  return (
    <li>
      {t(`realm.title_${x.kind}`, { name: pick(lang, x.name) })}{' '}
      {rename && !open && <button type="button" className="btn small" onClick={() => setOpen(true)}>{t('rename.price_btn', { label: t('slime.btn_rename'), n: x.price })}</button>}
      {rename && open && (
        <>
          <NameForm busy={action.pendingKey != null || rules.have < rules.price} placeholder={t('rename.land_prompt', { ...rules, name: pick(lang, x.name) })} onCancel={() => setOpen(false)}
            onSubmit={(v) => { if (!window.confirm(renamePriceText(t, rules))) return; action.act({ ...rename, newName: v }); setOpen(false); }} />
          <p className="hint">{renamePriceText(t, rules)}</p>
        </>
      )}
    </li>
  );
}

// ── Наука ────────────────────────────────────────────────────────────────────
function ScienceBlockView({ s }: { s: ScienceBlock }) {
  const { t } = useLocale();
  return (
    <>
      <h3>{t('science.title')}</h3>
      <p>{t('science.known')}</p>
      <ul className="items">{s.known.length ? s.known.map((k) => <li key={k.key}>{t('science.known_line', { knowledge: t(`science.k_${k.key}`), desc: t(`science.d_${k.key}`), house: houseName(t, k.by) })}</li>) : <li className="muted">{t('realm.none')}</li>}</ul>
      <p>{t('science.available')}</p>
      <ul className="items">{s.available.length ? s.available.map((k) => <li key={k.key}>{t('science.avail_line', { knowledge: t(`science.k_${k.key}`), have: k.have, need: k.need })} <span className="muted">— {t(`science.d_${k.key}`)}</span></li>) : <li className="muted">{t('science.all_known')}</li>}</ul>
      <p className="hint">{t('science.hint')}</p>
    </>
  );
}

// ── Война ────────────────────────────────────────────────────────────────────
function WarLine({ x, coin }: { x: WarBlock['wars'][number]; coin: string }) {
  const { t, lang } = useLocale();
  const [before, after] = t('war.line', { id: x.id, side: t(`war.side_${x.side}`), enemy: houseName(t, x.enemy), casus: t(`war.casus_${x.casus}`), target: pick(lang, x.target?.name), day: x.day, cost: x.nextCost, coin, away: '\u0000' }).split('\u0000');
  return <>{before}{x.knockedOutAt ? <Timer endsAt={x.knockedOutAt} /> : '—'}{after}</>;
}

function WarBlockView({ w, actions, action }: { w: WarBlock; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const busy = action.pendingKey != null;
  const [declare, setDeclare] = useState<{ i: number; territoryId: number } | null>(null);
  const coin = t(`item.${w.rules.coin}`);
  const opt = declare ? w.casus[declare.i] : null;
  return (
    <>
      <h3>{t('war.title')}</h3>
      {!w.wars.length && <p className="muted">{t('war.none')}</p>}
      <ul className="items">
        {w.wars.map((x) => (
          <li key={x.id}>
            <WarLine x={x} coin={coin} />
            {actions.some((a) => a.name === 'war_peace' && a.warId === x.id) && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'war_peace', warId: x.id })}>{t('war.btn_peace', { id: x.id })}</button>}
          </li>
        ))}
      </ul>
      {w.calls.map((c) => (
        <p key={c.id}>{t(`war.call_${c.kind}`, { id: c.warId, side: t(`war.side_${c.side}`) })}{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'war_call', id: c.id, join: true })}>{t('war.btn_join')}</button>{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'war_call', id: c.id, join: false })}>{t('war.btn_refuse')}</button>
        </p>
      ))}
      <p className="hint">{t('war.hint', { hold: w.rules.holdDays, hours: w.rules.knockedOutHours, cost: w.rules.baseCost, coin })}</p>
      <div className="action-grid">
        {actions.some((a) => a.name === 'war_declare') && <button type="button" className="btn action" onClick={() => setDeclare(declare ? null : { i: 0, territoryId: w.casus[0]?.territories[0]?.id ?? 0 })}>{t('war.btn_declare')}</button>}
        <ActionButtons actions={actions} only={['siege']} onAct={action.act} pendingKey={action.pendingKey} />
      </div>
      {declare && opt && (
        <div className="wizard refine">
          <b>{t('war.declare_title')}</b>
          <select value={declare.i} onChange={(e) => { const i = Number(e.target.value); setDeclare({ i, territoryId: w.casus[i].territories[0]?.id ?? 0 }); }}>
            {w.casus.map((c, i) => <option key={i} value={i}>{t('web.realm_casus_against', { casus: t(`war.casus_${c.casus}`), house: houseName(t, c.against) })}</option>)}
          </select>
          <label>{t('web.realm_war_target')}
            <select value={declare.territoryId} onChange={(e) => setDeclare({ ...declare, territoryId: Number(e.target.value) })}>
              {!opt.territories.length && <option value={0}>{t('war.target_none')}</option>}
              {opt.territories.map((x) => <option key={x.id} value={x.id}>{pick(lang, x.name)}</option>)}
            </select>
          </label>
          <span className="muted">{t('war.target_title', { cost: w.rules.firstDayCost, coin })}</span>
          <button type="button" className="btn action danger" disabled={busy || !declare.territoryId} onClick={() => { action.act({ name: 'war_declare', casus: opt.casus, defenderId: opt.against?.id, territoryId: declare.territoryId }); setDeclare(null); }}>{t('war.btn_declare')}</button>
          <button type="button" className="btn small" onClick={() => setDeclare(null)}>{t('web.afk_cancel')}</button>
        </div>
      )}
    </>
  );
}

// ── Отряд ────────────────────────────────────────────────────────────────────
function PartyBlockView({ p, slimeName, actions, action }: { p: PartyBlock; slimeName: string; actions: Action[]; action: Act }) {
  const { t } = useLocale();
  const [invite, setInvite] = useState(false);
  const busy = action.pendingKey != null;
  return (
    <>
      <h3>{t('party.title', { name: slimeName, max: p.max })}</h3>
      {!p.current ? <p className="muted">{t('party.none')}</p> : (
        <ul className="items">{p.current.members.map((x) => <li key={x.id}>{x.id === p.current!.leaderId ? '⭐' : '•'} {x.name}{x.guard ? ' 🛡' : ''}{x.state === 'dead' ? ' 💀' : ''}</li>)}</ul>
      )}
      {p.pending.map((inv) => (
        <p key={inv.id}>{t('party.pending', { name: inv.slimeName, leader: inv.leaderName })}{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'party_respond', id: inv.id, accept: true })}>{t('realm.btn_accept')}</button>{' '}
          <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'party_respond', id: inv.id, accept: false })}>{t('realm.btn_decline')}</button>
        </p>
      ))}
      <p className="hint">{t('party.hint')}</p>
      <div className="action-grid">
        <ActionButtons actions={actions} only={['party_guard', 'party_leave']} onAct={action.act} pendingKey={action.pendingKey} />
        {actions.some((a) => a.name === 'party_invite') && <button type="button" className="btn action" onClick={() => setInvite(!invite)}>{t('party.btn_invite')}</button>}
      </div>
      {invite && <NameForm busy={busy} placeholder={t('party.prompt')} onCancel={() => setInvite(false)} onSubmit={(v) => { action.act({ name: 'party_invite', targetName: v }); setInvite(false); }} />}
    </>
  );
}

// ── ПК и разбой ──────────────────────────────────────────────────────────────
function PvpBlockView({ pvp, actions, action }: { pvp: PvpBlock; actions: Action[]; action: Act }) {
  const { t } = useLocale();
  const attacks = actions.filter((a) => ['pvp_attack', 'party_attack', 'banditry'].includes(a.name));
  return (
    <>
      <h3>{t('web.realm_pvp_title')}</h3>
      <p>{t(pvp.targets.some((x) => !x.peace) ? 'pvp.list_title' : pvp.targets.length ? 'pvp.list_none' : 'pvp.list_empty')}</p>
      {pvp.targets.some((x) => x.peace) && <p className="muted">{t('pvp.own_country_here')}</p>}
      {pvp.pkForbidden && <p className="muted">{t('pvp.forbidden_here')}</p>}
      {pvp.starterZone && pvp.targets.length > 0 && <p className="muted">{t('pvp.error_starter_zone')}</p>}
      <ActionButtons actions={attacks} onAct={(a) => { if (a.name !== 'pvp_attack' || window.confirm(t('pvp.list_hint'))) action.act(a); }} pendingKey={action.pendingKey} />
      <p className="hint">{t('pvp.list_hint')}</p>
    </>
  );
}

function FightBlock({ pvp, actions, action }: { pvp: PvpBlock; actions: Action[]; action: Act }) {
  const { t } = useLocale();
  const s = pvp.fight!;
  const mine = s.last ? (s.side === 'a' ? s.last.aAction : s.last.bAction) : null;
  const theirs = s.last ? (s.side === 'a' ? s.last.bAction : s.last.aAction) : null;
  const won = (s.outcome === 'a_won' && s.side === 'a') || (s.outcome === 'b_won' && s.side === 'b');
  const loot = (s.loot ?? []).map((l) => `${t(`item.${l.item}`)} ×${l.quantity}`).join(', ');
  const wonKey = !s.loot ? 'pvp.outcome_won' : loot ? 'pvp.outcome_won_loot' : 'pvp.outcome_won_empty';
  return (
    <div className="scenario current">
      <h4>{t('pvp.title', { me: s.me, them: s.them })} {s.themHouse ? t('pvp.house', { house: s.themHouse }) : t('pvp.house_nameless')}</h4>
      <p>{t('pvp.bars', { hp: s.myHp, hpMax: s.myMax, thp: s.theirHp, thpMax: s.theirMax })}</p>
      {s.last && mine && theirs && <p>{t('pvp.round_line', { me: `${PVP_EMOJI[mine]} ${t(`fight.act_${mine}`)}`, it: `${PVP_EMOJI[theirs]} ${t(`fight.act_${theirs}`)}`, dealt: s.side === 'a' ? s.last.toB : s.last.toA, taken: s.side === 'a' ? s.last.toA : s.last.toB })}</p>}
      {s.crime && s.side === 'a' && s.round <= 2 && !s.outcome && <p className="err">{t('pvp.crime')}</p>}
      {s.outcome ? <p>{t(['fled', 'draw'].includes(s.outcome) ? `pvp.outcome_${s.outcome}` : won ? wonKey : 'pvp.outcome_lost', { them: s.them, loot })}{s.outcome.endsWith('_won') && !won && loot ? ` ${t('pvp.lost_loot', { them: s.them, loot })}` : ''}</p>
        : s.myAction ? <p>{t('pvp.waiting_line', { round: s.round, action: `${PVP_EMOJI[s.myAction]} ${t(`fight.act_${s.myAction}`)}` })}{s.secondsLeft != null ? ` ${t('pvp.seconds_left', { seconds: s.secondsLeft })}` : ''}</p>
          : <p>{t('pvp.choose', { round: s.round, seconds: pvp.turnSeconds })}</p>}
      <ActionButtons actions={actions} only={['pvp_turn']} onAct={action.act} pendingKey={action.pendingKey} />
      <p className="hint">{t('web.realm_fight_refresh_hint')}</p>
    </div>
  );
}
