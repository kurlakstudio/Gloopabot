import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type Bell, type BuildingView, type HouseSlime, type HouseView, type LandView, type Named, type Stack } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionErrorText, buildingName, byBuildGroup, stackName, renamePriceText } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Html } from '../components/Html';
import { useItemFilter } from '../components/ItemFilter';
import { SlimeSummary } from '../components/SlimeSummary';
import { SlimePicker } from '../components/SlimePicker';
import { bonusText, durText } from '../lib/items';
import { Timer } from '../components/Timer';
import type { Params } from '../lib/i18n';

type T = (key: string, params?: Params) => string;
type Act = ReturnType<typeof useAction>;
type Lang = 'ru' | 'en';

const pick = (lang: Lang, n: Named | null | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');
const costText = (t: T, cost: Record<string, number>) => Object.entries(cost).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
const whose = (t: T, own: boolean, houseName: string | null) => (own ? t('land.whose_mine') : houseName ? t('land.whose', { house: houseName }) : t('common.house_nameless_full'));
/** «, страна «…»» после рода (GDD §3.14.1); страна без названия — пусто. */
const realmPart = (t: T, realm: string | null | undefined) => (realm ? t('job.realm_part', { realm }) : '');
const where = (t: T, steps: number) => (steps === 0 ? t('holdings.here') : t('holdings.steps', { n: steps }));

/** Строка локали с таймером на месте {{left}} (как ActivityLine). */
function WithTimer({ k, params, endsAt }: { k: string; params?: Params; endsAt: string }) {
  const { t } = useLocale();
  const [before, after] = t(k, { ...params, left: '\u0000' }).split('\u0000');
  return <>{before}<Timer endsAt={endsAt} />{after}</>;
}

/** Число из окна ввода (как «✏️ Сколько?» у бота): null — отмена или не число. */
function askQty(prompt: string): number | null {
  const raw = window.prompt(prompt);
  if (raw == null) return null;
  const n = Number(String(raw).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

// 👪 Род (этап 5): слаймы и имя рода, владения, земля клетки; карточка постройки — ниже по клику.
export function HousePage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['house', slimeId], queryFn: () => api<HouseView>(screenPath('house', slimeId)) });
  const action = useAction(slimeId);
  const [openId, setOpenId] = useState<number | null>(null);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const m = view.data!;
  if (m.locked) return <p className="tutorial">{t('tutorial.too_early', { n: m.locked.n, total: m.locked.total, step: t(`tutorial.hint_${m.locked.step}`) })}</p>;
  return (
    <>
      {m.house && <HouseBlock m={m} action={action} />}
      {m.holdings && <HoldingsBlock m={m} openId={openId} onOpen={setOpenId} />}
      {m.land && <LandBlock m={m} land={m.land} action={action} openId={openId} onOpen={setOpenId} />}
      {openId != null && <BuildingCard id={openId} slimeId={slimeId} onClose={() => setOpenId(null)} />}
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}
      <p className="hint">{t('web.house_in_bot')}</p>
    </>
  );
}

// ── Род: имя, слаймы, значки, новый слайм ─────────────────────────────────────
function HouseBlock({ m, action }: { m: HouseView; action: Act }) {
  const { t, lang } = useLocale();
  const h = m.house!;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [emojiFor, setEmojiFor] = useState<number | null>(null);
  const [emojiPage, setEmojiPage] = useState(0);
  const has = (name: Action['name']) => m.actions.some((a) => a.name === name);
  const busy = action.pendingKey != null;
  const next = h.nextSlime;
  const pages = Math.ceil(h.emojis.length / h.emojiSet);
  return (
    <>
      <h3>{h.name ? t('slimes.title_named', { house: h.name }) : t('slimes.title')}</h3>
      {!h.name && <p className="muted">{t('slimes.house_unnamed')}</p>}
      {has('house_rename') && (renaming !== null ? (
        <form className="wp-form" onSubmit={(e) => { e.preventDefault(); if (h.nameRules.price && !window.confirm(renamePriceText(t, h.nameRules))) return; action.act({ name: 'house_rename', newName: renaming }); setRenaming(null); }}>
          <input value={renaming} maxLength={h.nameRules.max} autoFocus onChange={(e) => setRenaming(e.target.value)} placeholder={t('slimes.house_name_prompt', h.nameRules)} />
          <button type="submit" className="btn small" disabled={h.nameRules.have < h.nameRules.price}>{t('notify.saved')}</button>
          <button type="button" className="btn small" onClick={() => setRenaming(null)}>{t('web.afk_cancel')}</button>
          <p className="hint">{renamePriceText(t, h.nameRules)}</p>
        </form>
      ) : <button type="button" className="btn small" onClick={() => setRenaming(h.name ?? '')}>{t('slimes.btn_house_name')}</button>)}
      <p className="muted">{t('slimes.count', { n: h.slimes.length, max: next?.max ?? h.slimes.length })}</p>
      <ul className="items">
        {h.slimes.map((s) => <SlimeRow key={s.id} s={s} canEmoji={m.actions.some((a) => a.name === 'slime_emoji' && a.slimeId === s.id)} onEmoji={() => { setEmojiFor(emojiFor === s.id ? null : s.id); setEmojiPage(0); }} />)}
      </ul>
      {h.slimes.length > 1 && <SlimeSummary slimes={h.slimes} />}
      {m.bell && <BellBlock b={m.bell} action={action} />}
      {emojiFor != null && (
        <div className="wizard">
          <p>{t('slimes.emoji_title', { name: h.slimes.find((s) => s.id === emojiFor)?.name ?? '' })}</p>
          <div className="emoji-grid">
            {h.emojis.slice(emojiPage * h.emojiSet, (emojiPage + 1) * h.emojiSet).map((e) => (
              <button key={e} type="button" className="btn small" disabled={busy} onClick={() => { action.act({ name: 'slime_emoji', slimeId: emojiFor, emoji: e }); setEmojiFor(null); }}>{e}</button>
            ))}
          </div>
          <div className="action-grid">
            {emojiPage > 0 && <button type="button" className="btn small" onClick={() => setEmojiPage(emojiPage - 1)}>{t('slimes.btn_emoji_set_prev', { n: emojiPage })}</button>}
            {emojiPage < pages - 1 && <button type="button" className="btn small" onClick={() => setEmojiPage(emojiPage + 1)}>{t('slimes.btn_emoji_set_next', { n: emojiPage + 2 })}</button>}
            <button type="button" className="btn small" disabled={busy} onClick={() => { action.act({ name: 'slime_emoji', slimeId: emojiFor, emoji: null }); setEmojiFor(null); }}>{t('slimes.btn_emoji_none')}</button>
            <button type="button" className="btn small" onClick={() => setEmojiFor(null)}>{t('web.afk_cancel')}</button>
          </div>
        </div>
      )}
      {next && (
        <>
          <h4>{t('slimes.next_title')}</h4>
          {next.full ? <p className="muted">{t('slimes.next_full', { max: next.max })}</p> : next.ok ? <p>{t('slimes.next_ready')}</p> : (
            <>
              <p>{t('slimes.next_mastered', { n: next.mastered, need: next.need, mark: next.mastered >= next.need ? '✅' : '▫️' })}</p>
              <p>{t('slimes.next_inspired', { mark: next.notInspired.length ? '▫️' : '✅' })}</p>
              {next.notInspired.length > 0 && <p className="muted">{t('slimes.next_missing', { names: next.notInspired.join(', ') })}</p>}
            </>
          )}
          {has('slime_new') && next.ok && <button type="button" className="btn action" disabled={busy} onClick={() => action.act({ name: 'slime_new', lang })}>{t('slimes.btn_new')}</button>}
        </>
      )}
    </>
  );
}

/** 🔔 Колокол (GDD §3.5.11): куда и кого созвать. */
function BellBlock({ b, action }: { b: Bell; action: Act }) {
  const { t, lang } = useLocale();
  const able = b.slimes.filter((s) => !s.reason).map((s) => s.id);
  const [point, setPoint] = useState(b.points[0]?.key ?? '');
  const [picked, setPicked] = useState<number[]>(able);
  const chosen = picked.filter((id) => able.includes(id));
  const ring = () => action.act({ name: 'bell_ring', point, slimeIds: chosen });
  return (
    <details>
      <summary>{t('bell.btn_open')}</summary>
      <p className="muted">{t('bell.hint', { wait: b.wait, hours: b.hours })}</p>
      <p>{t('bell.cost', { n: b.cost, coin: t(`item.${b.coin}`), have: b.have })}</p>
      {b.readyAt ? <WithTimer k="bell.cooldown" endsAt={b.readyAt} /> : !b.points.length ? <p className="muted">{t('bell.no_points')}</p> : (
        <>
          <label>{t('bell.pick_point')}{' '}
            <select value={point} onChange={(e) => setPoint(e.target.value)}>
              {b.points.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.kind === 'manor' ? t('decree.btn_point_manor', { kind: t(`building.${p.look || 'manor'}`), name: p.name || pick(lang, p.territory), x: p.xy.x, y: p.xy.y }) : t('decree.btn_point_waypoint', { name: p.name || pick(lang, p.territory), x: p.xy.x, y: p.xy.y })}
                </option>
              ))}
            </select>
          </label>
          <SlimePicker picked={chosen} onChange={setPicked} rows={b.slimes.map((s) => ({ id: s.id, name: s.name, emoji: s.emoji, disabled: Boolean(s.reason), note: s.reason ? t(`bell.reason_${s.reason}`) : '' }))} />
          <button type="button" className="btn action" disabled={action.pendingKey != null || !chosen.length} onClick={ring}>{t('bell.btn_ring', { n: chosen.length, cost: b.cost })}</button>
        </>
      )}
    </details>
  );
}

function SlimeRow({ s, canEmoji, onEmoji }: { s: HouseSlime; canEmoji: boolean; onEmoji: () => void }) {
  const { t, lang } = useLocale();
  const { setSlimeId } = useSelectedSlime();
  return (
    <li className="slime-row">
      <div>
        <b>{s.emoji ? `${s.emoji} ` : ''}{s.name}</b> {s.mark}
        <span className="muted"> · ❤️ {s.status.hp}/{s.status.hpMax}{s.job ? ` · 💼 ${t(`job.post_${s.job.post}`)}` : ''}</span>
        <div className="muted">{t('slimes.where', { region: pick(lang, s.region), territory: pick(lang, s.territory), terrain: t(`terrain.${s.terrain ?? 'field'}`), x: s.xy.x, y: s.xy.y }).trim()}</div>
      </div>
      <span className="wp-btns">
        <button type="button" className="btn small" onClick={() => setSlimeId(s.id)}>{t('web.house_select')}</button>
        {canEmoji && <button type="button" className="btn small" onClick={onEmoji}>{t('slimes.btn_emoji')}</button>}
      </span>
    </li>
  );
}

// ── Владения (GDD §8.7) ────────────────────────────────────────────────────────
function HoldingsBlock({ m, openId, onOpen }: { m: HouseView; openId: number | null; onOpen: (id: number) => void }) {
  const { t, lang } = useLocale();
  const h = m.holdings!;
  const a = h.attention;
  const parts = [a.neglected && t('holdings.att_neglected', { n: a.neglected }), a.stalled && t('holdings.att_stalled', { n: a.stalled }), a.applications && t('holdings.att_applications', { n: a.applications }), a.debt && t('holdings.att_debt', { n: a.debt })].filter(Boolean) as string[];
  const total = h.territories.reduce((s, x) => s + x.buildings.length, 0);
  // Содержание построек и дорог рода в неделю (GDD §8.7); у рода одни дороги — строка всё равно есть.
  const upkeep = h.upkeep && Object.keys(h.upkeep).length > 0
    ? <Html text={h.roads ? t('holdings.upkeep_total_roads', { list: costText(t, h.upkeep), n: h.roads }) : t('holdings.upkeep_total', { list: costText(t, h.upkeep) })} />
    : null;
  return (
    <>
      <h3>{t('holdings.btn_open')}</h3>
      {!total ? <>
        <p className="muted">{t('web.house_no_buildings')}</p>
        {upkeep}
      </> : (
        <>
          <p>{parts.length ? t('holdings.attention', { list: parts.join(' · ') }) : t('holdings.attention_ok')}</p>
          {upkeep}
          {h.territories.map((tr) => (
            <div key={tr.territoryId}>
              <p className="skill-head">{pick(lang, tr.name)}</p>
              <ul className="items">
                {tr.buildings.map((b) => (
                  <li key={b.id} className={b.id === openId ? 'ready' : ''}>
                    <button type="button" className="link" onClick={() => onOpen(b.id)}>
                      {t(`holdings.line_${b.status}`, { kind: buildingName(t, b.look ?? b.kind, b.name), pct: b.pct ?? 0, where: where(t, b.steps), x: b.xy.x, y: b.xy.y })}{b.stalled ? t('holdings.stalled') : ''}
                    </button>
                    {(b.raiders ?? []).map((x, i) => (
                      <div key={`r${i}`} className="muted" data-testid="raider">
                        <WithTimer k="holdings.raider" params={{ name: `${x.emoji ? `${x.emoji} ` : ''}${x.name}`, house: x.houseName ?? t('common.house_nameless') }} endsAt={x.endsAt} />
                      </div>
                    ))}
                    {b.job && (
                      <div className="muted">
                        {b.job.slimeId
                          ? `${t('holdings.worker', { post: t(`job.post_${b.job.post}`), name: b.job.workerName ?? '—', hours: b.job.hours, quota: b.job.quota }).trim()}${b.job.debt > 0 ? t('holdings.worker_debt', { n: b.job.debt, coin: t(`item.${b.job.salaryCoin}`) }) : ''}`
                          : t('holdings.vacancy', { post: t(`job.post_${b.job.post}`), n: b.job.apps }).trim()}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </>
      )}
      {(h.storages.length > 0 || h.coins.length > 0) && <h4>{t('holdings.storages')}</h4>}
      {h.storages.map((s) => (
        <p key={s.id}><button type="button" className="link" onClick={() => onOpen(s.id)}>{t('holdings.storage_line', { kind: buildingName(t, s.look ?? s.kind, s.name), n: s.types, max: s.max, x: s.xy.x, y: s.xy.y })}</button> · {where(t, s.steps)}</p>
      ))}
      {h.coins.length > 0 && <p>{t('holdings.coins', { list: h.coins.map((c) => `${t(`item.${c.typeKey}`)} ×${c.quantity}`).join(', ') })}</p>}
    </>
  );
}

// ── Земля клетки (GDD §3.8.1, §3.9) ───────────────────────────────────────────
function LandBlock({ m, land: l, action, openId, onOpen }: { m: HouseView; land: LandView; action: Act; openId: number | null; onOpen: (id: number) => void }) {
  const { t, lang } = useLocale();
  const [showKinds, setShowKinds] = useState(false);
  const [hutAsk, setHutAsk] = useState(false);
  const busy = action.pendingKey != null;
  const sites = m.actions.filter((a): a is Extract<Action, { name: 'site_new' }> => a.name === 'site_new');
  const hut = sites.find((a) => a.kind === 'hut');
  const manor = sites.find((a) => a.kind === 'manor');
  const others = sites.filter((a) => a.kind !== 'hut' && a.kind !== 'manor');
  const access = m.actions.find((a) => a.name === 'land_access');
  const pk = m.actions.find((a): a is Extract<Action, { name: 'land_pk' }> => a.name === 'land_pk');
  const exitGo = m.actions.find((a) => a.name === 'goto' && a.target === 'exit');
  const o = l.owner;
  const accessText = o ? (o.access === 'toll' ? t('land.access_toll', { amount: o.tollAmount ?? 0, coin: t(`item.${o.tollCoin ?? 'coin_copper'}`) }) : t(`land.access_${o.access}`)) : '';
  const startHut = () => { action.act({ name: 'site_new', kind: 'hut' }); setHutAsk(false); };
  return (
    <>
      <h3>{t('land.title', { territory: pick(lang, l.name) })}</h3>
      <p>{l.starterZone ? t('land.starter') : !o ? t('land.free') : t('land.owned', { house: o.name ?? t('common.house_nameless'), access: accessText })}{o?.realm ? ` · ${t('land.of_realm', { realm: o.realm })}` : ''}</p>
      {!l.buildings.length ? <p className="muted">{t('land.no_buildings')}</p> : (
        <ul className="items">
          {l.buildings.map((b) => (
            <li key={b.id} className={b.id === openId ? 'ready' : ''}>
              <button type="button" className="link" onClick={() => onOpen(b.id)}>
                {b.status === 'site' ? t('land.site_line', { kind: t(`building.${b.kind}`), pct: b.pct ?? 0, x: b.xy.x, y: b.xy.y }) : t(`land.building_${b.status}`, { kind: t(`building.${b.look ?? b.kind}`), x: b.xy.x, y: b.xy.y })} · {whose(t, b.own, b.houseName)}
              </button>
            </li>
          ))}
        </ul>
      )}
      {l.exit && <p>{t('land.starter_exit', { way: t('a11y.bearing', { dir: t(`a11y.dirw_${l.exit.dir}`), n: l.exit.steps }), x: l.exit.xy.x, y: l.exit.xy.y })}</p>}
      {exitGo && <button type="button" className="btn action" disabled={busy} onClick={() => action.act(exitGo)}>{t('land.btn_starter_exit')}</button>}
      {!l.starterZone && !o && <p className="hint">{t('land.hint_free')}</p>}
      {l.tolls.length > 0 && <p>{t('land.tolls', { list: l.tolls.map((c) => `${t(`item.${c.typeKey}`)} ×${c.quantity}`).join(', ') })}</p>}

      <div className="action-grid">
        {hut && <button type="button" className="btn action" disabled={busy} onClick={() => (hut.ask && l.hutAsk ? setHutAsk(true) : startHut())}>{t('land.btn_new_hut')}</button>}
        {manor && <button type="button" className="btn action" disabled={busy} onClick={() => action.act(manor)}>{t('land.btn_new_manor')}</button>}
        {others.length > 0 && <button type="button" className="btn action" onClick={() => setShowKinds(!showKinds)}>{t(l.quarters ? 'land.btn_new_quarter' : 'land.btn_new_building')}</button>}
      </div>
      {hutAsk && l.hutAsk && (
        <div className="wizard">
          <p><b>{t(l.hutAsk.atLimit ? 'land.hut_ask_limit' : 'land.hut_ask_title', { max: l.hutAsk.max })}</b></p>
          {l.hutAsk.huts.map((h) => (
            <p key={h.id}>
              {h.status === 'site'
                ? t('land.hut_ask_site', { pct: h.pct ?? 0, x: h.xy.x, y: h.xy.y, stock: h.stock && Object.keys(h.stock).length ? costText(t, h.stock) : t('land.hut_ask_empty') })
                : t('land.hut_ask_built', { x: h.xy.x, y: h.xy.y })}
              {' '}<button type="button" className="btn small" onClick={() => { onOpen(h.id); setHutAsk(false); }}>{t('web.house_open')}</button>
              {h.status === 'site' && <button type="button" className="btn small danger" disabled={busy} onClick={() => action.act({ name: 'site_cancel', id: h.id })}>{t('land.btn_hut_cancel', { x: h.xy.x, y: h.xy.y })}</button>}
            </p>
          ))}
          <p className="hint">{t('land.hut_ask_hint')}</p>
          <div className="action-grid">
            {l.hutAsk.canNew && <button type="button" className="btn action" disabled={busy} onClick={startHut}>{t('land.btn_hut_new_anyway')}</button>}
            <button type="button" className="btn small" onClick={() => setHutAsk(false)}>{t('web.afk_cancel')}</button>
          </div>
        </div>
      )}
      {showKinds && (
        <div className="wizard">
          <p><b>{l.quarters ? t('land.quarter_title', l.quarters) : t('land.new_title')}</b></p>
          {byBuildGroup(others, (a) => l.kinds.find((x) => x.kind === a.kind)?.group ?? 'building').map(({ group, items }) => (
            <section key={group} className="build-group" aria-label={t(`web.build_group_${group}`)}>
              <h5>{t(`web.build_group_${group}`)}</h5>
              {items.map((a) => {
                const k = l.kinds.find((x) => x.kind === a.kind);
                return (
                  <p key={a.kind}>
                    <button type="button" className="btn small" disabled={busy} onClick={() => { action.act(a); setShowKinds(false); }}>🏗 {t(`building.${a.kind}`)}</button>{' '}
                    {t(`building.desc_${a.kind}`)} <span className="muted">{t('web.house_cost', { cost: costText(t, a.cost ?? {}), min: k?.builder ?? 0 })}</span>
                  </p>
                );
              })}
            </section>
          ))}
        </div>
      )}

      {access && o && l.choices && (
        <div className="refine">
          <b>{t('land.access_title')}</b>
          {l.choices.accessModes.map((mode) => (
            <button key={mode} type="button" className={`btn small ${o.access === mode ? 'on' : 'off'}`} disabled={busy} onClick={() => action.act({ name: 'land_access', territoryId: l.territoryId!, access: mode })}>{o.access === mode ? '✅ ' : ''}{t(`land.mode_${mode}`)}</button>
          ))}
          {o.access === 'toll' && (
            <label>{t('land.btn_toll_amount', { amount: '' })}
              <select value={o.tollAmount ?? l.choices.tollAmounts[0]} disabled={busy} onChange={(e) => action.act({ name: 'land_access', territoryId: l.territoryId!, access: 'toll', tollCoin: o.tollCoin ?? l.choices!.tollCoins[0], tollAmount: Number(e.target.value) })}>
                {l.choices.tollAmounts.map((n) => <option key={n} value={n}>{n} × {t(`item.${o.tollCoin ?? l.choices!.tollCoins[0]}`)}</option>)}
              </select>
            </label>
          )}
          {pk && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...pk, forbidden: !pk.forbidden })}>{t(pk.forbidden ? 'pvp.btn_pk_allow' : 'pvp.btn_pk_forbid')}</button>}
          <span className="muted">{t(o.pkForbidden ? 'pvp.pk_forbidden_line' : 'pvp.pk_allowed_line')}</span>
          <p className="hint">{t('land.access_hint')}</p>
        </div>
      )}
    </>
  );
}

// ── Карточка постройки ────────────────────────────────────────────────────────
/** Своё название постройки (GDD §3.9.8): форма вместо текстового ввода бота. */
function NameForm({ b, busy, onSave }: { b: BuildingView; busy: boolean; onSave: (name: string) => void }) {
  const { t } = useLocale();
  const [name, setName] = useState<string | null>(null);
  if (name === null) return <p><button type="button" className="btn small" onClick={() => setName(b.name ?? '')}>{t('house.btn_name')}</button></p>;
  return (
    <>
      <form className="wp-form" onSubmit={(e) => {
        e.preventDefault();
        const next = name.trim();
        // Платное название — с вопросом; убрать название — даром (GDD §3.9.8).
        if (next && next !== (b.name ?? '') && b.nameRules?.price && !window.confirm(renamePriceText(t, b.nameRules))) return;
        onSave(name); setName(null);
      }}>
        <input value={name} autoFocus maxLength={b.nameMax} aria-label={t('web.building_name')} placeholder={t('web.building_name')} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn small" disabled={busy}>{t('web.building_name_save')}</button>
        <button type="button" className="btn small" onClick={() => setName(null)}>{t('web.afk_cancel')}</button>
      </form>
      <p className="hint">{t('web.building_name_hint', { max: b.nameMax })}{b.nameRules ? ` ${renamePriceText(t, b.nameRules)}` : ''}</p>
    </>
  );
}

export function BuildingCard({ id, slimeId, onClose }: { id: number; slimeId: number | null; onClose: () => void }) {
  const { t, lang } = useLocale();
  const view = useQuery({ queryKey: ['building', id, slimeId], queryFn: () => api<BuildingView>(`/house/building/${id}${slimeId ? `?slime=${slimeId}` : ''}`) });
  const action = useAction(slimeId);
  // Постройку снесли — карточки больше нет: закрываем её.
  useEffect(() => { if (action.last?.name === 'demolish' && action.result) onClose(); }, [action.last, action.result, onClose]);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const b = view.data!;
  const busy = action.pendingKey != null;
  const act = (a: Action) => action.act(a);
  const acts = b.actions;
  const find = <N extends Action['name']>(name: N) => acts.find((a) => a.name === name) as Extract<Action, { name: N }> | undefined;
  const confirmHelp = (what: 'build' | 'deliver') => window.confirm(t(`land.help_confirm_${what}`, { house: b.houseName ?? t('common.house_nameless'), kind: t(`building.${b.kind}`), pct: b.site?.pct ?? 0, x: b.xy.x, y: b.xy.y }));
  return (
    <div className="scenario building-card">
      <div className="scenario-head">
        <h4>{b.status === 'site' ? t('land.site_title', { kind: t(`building.${b.kind}`), pct: b.site?.pct ?? 0 }) : t('house.building_title', { kind: buildingName(t, b.look ?? b.kind, b.name), x: b.xy.x, y: b.xy.y })}</h4>
        <button type="button" className="btn small" onClick={onClose}>{t('web.house_close')}</button>
      </div>
      <p>{t('land.owner_of', { whose: whose(t, b.own, b.houseName) })} · {pick(lang, b.territory.name)} · {where(t, b.steps)}</p>
      {b.status !== 'site' && <p>{t(`building.desc_${b.look ?? b.kind}`)}</p>}
      {find('building_name') && <NameForm b={b} busy={busy} onSave={(name) => act({ name: 'building_name', id: b.id, newName: name })} />}
      {b.harm && b.harm.spoiled.length > 0 && <p>{t('building.spoiled', { list: b.harm.spoiled.map((k) => t(`item.${k}`)).join(', ') })}</p>}
      {b.process && <p>{t(b.process.byInputQuality ? 'building.process_quality' : 'building.process', { item: t(`item.${b.process.output}`), min: b.process.perQuality, max: b.process.perQuality * 5, inputs: Object.entries(b.process.inputs).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ') })}</p>}
      {find('building_product') && <div className="refine"><ActionButtons actions={acts} only={['building_product']} onAct={act} pendingKey={action.pendingKey} /></div>}
      {b.harm && <p>{t(`building.${b.harm.yard ? 'ecosystem' : 'pollution'}${b.harm.active ? '' : '_off'}`, { radius: b.harm.radius, share: b.harm.share, monster: t(`monster.${b.harm.monster}`) })}</p>}
      {b.yard && (
        <div className="refine">
          {b.yard.lines.map((l) => <p key={l.key}>{t(l.key, { ...l.params, ...Object.fromEntries(Object.entries(l.keys ?? {}).map(([k, v]) => [k, t(v)])) })}</p>)}
          <ActionButtons actions={acts} only={['yard_op']} onAct={act} pendingKey={action.pendingKey} />
          {b.yard.keep && find('yard_keep') && (
            <label>{t('web.yard_keep')}{' '}
              <select value={b.yard.keep.value} disabled={busy} onChange={(e) => act({ name: 'yard_keep', id: b.id, keep: Number(e.target.value) })}>
                {Array.from({ length: b.yard.keep.max - b.yard.keep.min + 1 }, (_, i) => b.yard!.keep!.min + i).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            </label>
          )}
          <ActionButtons actions={acts} only={['yard_animal']} onAct={(a) => { if (a.name === 'yard_animal' && window.confirm(t('web.yard_animal_confirm', { animal: t(`yard.animal_${a.animal}`) }))) act(a); }} pendingKey={action.pendingKey} />
        </div>
      )}
      {b.durability && <p>{t('house.durability', { dur: b.durability.value, max: b.durability.max })} · {b.upkeep ? t('house.upkeep', { list: costText(t, b.upkeep) }) : t('house.upkeep_none')}</p>}
      {b.status === 'neglected' && <p className="err">{t('house.neglected')}</p>}
      {b.hutUntil && <p><WithTimer k="house.hut_left" endsAt={b.hutUntil} /></p>}
      {!b.here && <p className="muted">{t('house.go_there')}</p>}

      {b.seat && (
        <>
          {b.seat.blocked !== 'upgrading' && <p>{t('seat.next', { kind: t(`building.${b.seat.kind}`), title: t(`seat.title_${b.seat.title}`), cost: costText(t, b.seat.cost) })}</p>}
          {find('seat_upgrade')
            ? <ActionButtons actions={acts} only={['seat_upgrade']} onAct={act} pendingKey={action.pendingKey} />
            : <p className="hint">{t(`seat.error_${b.seat.blocked ?? 'not_here'}`, { title: t(`seat.title_${b.seat.title}`) })}</p>}
        </>
      )}

      {b.site && (
        <>
          <p className="muted">{t('land.site_where', { x: b.xy.x, y: b.xy.y, min: b.site.builder })}</p>
          <ul className="items">
            {b.site.need.map((n) => (
              <li key={n.type}>
                {t('land.need_line', { item: t(`item.${n.type}`), used: n.used, stock: n.stock, total: n.total })}
                {find('site_deliver') && n.have > 0 && n.used + n.stock < n.total && (
                  <span className="wp-btns">
                    <button type="button" className="btn small" disabled={busy} onClick={() => { if (b.own || confirmHelp('deliver')) act({ name: 'site_deliver', id: b.id, type: n.type }); }}>{t('land.btn_deliver_all_of', { item: t(`item.${n.type}`), n: Math.min(n.total - n.used - n.stock, n.have) })}</button>
                    <button type="button" className="btn small" disabled={busy} onClick={() => { const q = askQty(t('land.deliver_prompt', { item: t(`item.${n.type}`) })); if (q && (b.own || confirmHelp('deliver'))) act({ name: 'site_deliver', id: b.id, type: n.type, quantity: q }); }}>{t('house.btn_qty')}</button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <p className="hint">{t('land.site_hint')}</p>
          <div className="action-grid">
            {find('site_deliver') && <button type="button" className="btn action" disabled={busy} onClick={() => { if (b.own || confirmHelp('deliver')) act({ name: 'site_deliver', id: b.id }); }}>{t('land.btn_deliver_all')}</button>}
            {find('build') && <button type="button" className="btn action" disabled={busy} onClick={() => { if (b.own || confirmHelp('build')) act({ name: 'build', id: b.id }); }}>{t('land.btn_build')}</button>}
            {find('site_cancel') && <button type="button" className="btn action danger" disabled={busy} onClick={() => { if (window.confirm(t('land.btn_cancel'))) act({ name: 'site_cancel', id: b.id }); }}>{t('land.btn_cancel')}</button>}
          </div>
        </>
      )}

      {b.shelter && (
        <>
          <p>{t('house.occupants', { n: b.shelter.occupants, max: b.shelter.capacity })}{b.shelter.mine && <> · {b.shelter.mine.until ? <WithTimer k="house.my_room_until" endsAt={b.shelter.mine.until} /> : t('house.my_home')}</>}</p>
          {b.shelter.residents.length > 0 && (
            <>
              <p>{t('web.residents')}:</p>
              <ul className="items">
                {b.shelter.residents.map((r) => {
                  const ev = acts.find((a): a is Extract<Action, { name: 'evict' }> => a.name === 'evict' && a.residentId === r.id);
                  return (
                    <li key={`${r.id}:${r.guest}`}>
                      {r.emoji ? `${r.emoji} ` : ''}{r.name}{r.guest ? ` — ${t('web.resident_guest')}` : r.until ? ` — ${t('web.resident_paid', { until: new Date(r.until).toLocaleString(lang, { dateStyle: 'short', timeStyle: 'short' }) })}` : ''}
                      {ev && !r.guest && <> <button type="button" className="btn small" disabled={busy} onClick={() => { if (window.confirm(t('web.evict_confirm', { name: r.name }))) act(ev); }}>🚪 {t('web.evict')}</button></>}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {b.shelter.rent && <p>{t(b.shelter.home ? 'house.manor_rent_price' : 'house.room_price', { price: b.shelter.rent.price, coin: t(`item.${b.shelter.rent.coin}`) })}</p>}
          <div className="refine">
            <ActionButtons actions={acts} only={['settle', 'rent']} onAct={act} pendingKey={action.pendingKey} />
            {find('room_price') && b.shelter.rent && (
              <label>{t('house.btn_price', { price: '' })}
                <select value={b.shelter.rent.price} disabled={busy} onChange={(e) => act({ name: 'room_price', id: b.id, coin: b.shelter!.rent!.coin, price: Number(e.target.value) })}>
                  {b.shelter.rent.choices.prices.map((p) => <option key={p} value={p}>{p} × {t(`item.${b.shelter!.rent!.coin}`)}</option>)}
                </select>
              </label>
            )}
          </div>
        </>
      )}

      {b.storage && <StorageBlock b={b} action={action} />}
      {b.jobPost && <JobBlock b={b} action={action} />}
      {b.features.length > 0 && <p className="hint">{t('web.house_features_in_bot', { list: b.features.map((f) => t(`web.house_feature_${f}`)).join(', ') })}</p>}
      {find('goto') && <button type="button" className="btn action" disabled={busy} onClick={() => act(find('goto')!)}>{t('holdings.btn_goto')} · {t('web.goto_steps', { n: b.steps })}</button>}
      {(() => {
        const dm = acts.find((x): x is Extract<Action, { name: 'demolish' }> => x.name === 'demolish');
        const refund = dm ? Object.entries(dm.refund).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ') || '—' : '';
        return dm && <button type="button" className="btn action danger" disabled={busy} onClick={() => { if (window.confirm(t('web.house_demolish_confirm', { kind: t(`building.${dm.kind}`), refund }))) act(dm); }}>{t('house.btn_demolish')}</button>;
      })()}
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}
    </div>
  );
}

function StorageBlock({ b, action }: { b: BuildingView; action: Act }) {
  const { t } = useLocale();
  const st = b.storage!;
  const busy = action.pendingKey != null;
  const takes = b.actions.filter((a): a is Extract<Action, { name: 'storage_take' }> => a.name === 'storage_take');
  const puts = b.actions.filter((a): a is Extract<Action, { name: 'storage_put' }> => a.name === 'storage_put');
  const discards = b.actions.filter((a): a is Extract<Action, { name: 'storage_discard' }> => a.name === 'storage_discard');
  const [putting, setPutting] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const discard = (it: Stack) => {
    const a = discards.find((x) => x.itemId === it.id);
    const q = a && (it.quantity > 1 ? askQty(t('holdings.discard_prompt', { item: line(it), n: it.quantity })) : 1);
    if (a && q && window.confirm(t('holdings.discard_sure', { item: stackName(t, it.typeKey, it.quality), n: Math.min(q, it.quantity) }))) action.act({ ...a, quantity: q });
  };
  const titleKey = b.kind === 'hut' ? 'house.hut_storage_title' : b.kind === 'manor' ? 'house.manor_storage_title' : 'house.storage_title';
  const { shown, bar } = useItemFilter(st.content);
  const bag = useItemFilter(st.inventory);
  const line = (it: Stack) => `${stackName(t, it.typeKey, it.quality)} ×${it.quantity}`;
  const gear = (it: Stack) => (it.bonus ? ` — ${durText(t, it.durability, it.durMax)} · ${bonusText(t, it.bonus)}` : '');
  return (
    <>
      <h4>{t(titleKey, { n: st.types, max: st.max })}</h4>
      {!st.content.length && <p className="muted">{t('house.storage_empty')}</p>}
      {bar}
      <ul className="items">
        {shown.map((it) => {
          const a = takes.find((x) => x.itemId === it.id);
          return (
            <li key={it.id}>• {line(it)}{gear(it)}
              {a && (
                <span className="wp-btns">
                  <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: 1 })}>↩️ ×1</button>
                  {it.quantity > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: null })}>↩️ ×{it.quantity}</button>}
                  {it.quantity > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => { const q = askQty(t('house.take_prompt', { item: line(it), n: it.quantity })); if (q) action.act({ ...a, quantity: q }); }}>{t('house.btn_qty')}</button>}
                </span>
              )}
              {discards.length > 0 && <button type="button" className="btn small danger" disabled={busy} title={t('holdings.btn_discard')} aria-label={`${t('holdings.btn_discard')}: ${line(it)}`} onClick={() => discard(it)}>🗑</button>}
            </li>
          );
        })}
      </ul>
      {st.accepts && b.actions.some((a) => a.name === 'storage_accept') && (
        <>
          <button type="button" className="btn small" aria-expanded={filtering} onClick={() => setFiltering(!filtering)}>{t('holdings.btn_accept')}</button>
          {!filtering && st.accepts.some((x) => !x.accept) && <p className="muted">{t('holdings.refused_line', { list: st.accepts.filter((x) => !x.accept).map((x) => t(`item.${x.typeKey}`)).join(', ') })}</p>}
          {filtering && <><Html text={t('holdings.accept_title', { kind: buildingName(t, b.look ?? b.kind, b.name) })} /><ActionButtons actions={b.actions} only={['storage_accept']} onAct={action.act} pendingKey={action.pendingKey} /></>}
        </>
      )}
      {!st.usable && <p className="muted">{t('holdings.storage_remote')}</p>}
      {st.usable && (
        <div className="action-grid">
          {puts.length > 0 && <button type="button" className="btn action" onClick={() => setPutting(!putting)}>{t('house.btn_put')}</button>}
          <ActionButtons actions={b.actions} only={['storage_put_all']} onAct={action.act} pendingKey={action.pendingKey} />
        </div>
      )}
      {putting && (
        <div className="wizard">
          <p><b>{t(puts.length ? 'house.put_title' : 'house.put_empty')}</b></p>
          {bag.bar}
          <ul className="items">
            {bag.shown.flatMap((it) => puts.filter((a) => a.itemId === it.id)).map((a) => (
              <li key={a.itemId}>• {stackName(t, a.typeKey, a.quality)} ×{a.max}
                <span className="wp-btns">
                  <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: 1 })}>➕ ×1</button>
                  {a.max > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: null })}>➕ ×{a.max}</button>}
                  {a.max > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => { const q = askQty(t('house.put_prompt', { item: stackName(t, a.typeKey, a.quality), n: a.max })); if (q) action.act({ ...a, quantity: q }); }}>{t('house.btn_qty')}</button>}
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn small" onClick={() => setPutting(false)}>{t('web.afk_cancel')}</button>
        </div>
      )}
    </>
  );
}

function JobBlock({ b, action }: { b: BuildingView; action: Act }) {
  const { t } = useLocale();
  const jp = b.jobPost!;
  const j = jp.job;
  const busy = action.pendingKey != null;
  const find = <N extends Action['name']>(name: N) => b.actions.find((a) => a.name === name) as Extract<Action, { name: N }> | undefined;
  const salary = (amount: number, coin: string) => (amount > 0 ? t('job.salary', { amount, coin: t(`item.${coin}`) }) : t('job.salary_none'));
  const req = j ? [jp.skill ? t('job.req_skill', { skill: t(`skill.${jp.skill}`), min: j.minPractice }) : t('job.req_none'), jp.perk ? t('job.req_perk', { perk: t(`job.perk_${jp.perk}`) }) : null].filter(Boolean).join(' · ') : '';
  const terms = find('job_terms');
  const order = find('job_order');
  return (
    <>
      <h4>💼 {t(`job.post_${jp.post}`)}</h4>
      <p className="muted">{t(`job.duty_${jp.post}`)}</p>
      {!j ? <p>{t('job.no_vacancy')}</p> : (
        <>
          <p>{t('job.requirements', { list: req })} · {t('job.salary_line', { salary: salary(j.salaryAmount, j.salaryCoin) })}</p>
          {j.order && (
            <p>{j.order.recipe && j.order.left > 0
              ? t('job.order_line', { item: t(`item.${j.order.recipes.find((r) => r.key === j.order!.recipe)?.output ?? j.order.recipe}`), n: j.order.left, inputs: costText(t, j.order.recipes.find((r) => r.key === j.order!.recipe)?.inputs ?? {}) })
              : t('job.order_none')}</p>
          )}
          <p>{j.slimeId ? `${t('job.worker_line', { name: j.workerName ?? '—', house: j.workerHouse ?? t('common.house_nameless'), realm: realmPart(t, j.workerRealm) })} · ${t('web.house_quota', { hours: j.hours, quota: j.quota })}` : t('job.vacant')}{j.debt > 0 ? t('holdings.worker_debt', { n: j.debt, coin: t(`item.${j.salaryCoin}`) }) : ''}</p>
          {(terms || order) && (
            <div className="refine">
              {terms && (
                <>
                  <label>{t('web.house_min_practice')}
                    <select value={j.minPractice} disabled={busy} onChange={(e) => action.act({ name: 'job_terms', jobId: j.id, minPractice: Number(e.target.value) })}>
                      {jp.choices.practiceSteps.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                  <label>{t('web.house_salary')}
                    <select value={j.salaryAmount} disabled={busy} onChange={(e) => action.act({ name: 'job_terms', jobId: j.id, salaryAmount: Number(e.target.value) })}>
                      {jp.choices.salaryAmounts.map((n) => <option key={n} value={n}>{n ? `${n} × ${t(`item.${j.salaryCoin}`)}` : t('job.salary_none')}</option>)}
                    </select>
                  </label>
                </>
              )}
              {order && j.order && (
                <>
                  <label>{t('web.house_order_recipe')}
                    <select value={j.order.recipe ?? ''} disabled={busy} onChange={(e) => action.act({ name: 'job_order', jobId: j.id, recipe: e.target.value || null })}>
                      {!j.order.recipe && <option value="">—</option>}
                      {j.order.recipes.map((r) => <option key={r.key} value={r.key}>{t(`item.${r.output}`)}</option>)}
                    </select>
                  </label>
                  <label>{t('web.house_order_count')}
                    <select value={j.order.left} disabled={busy} onChange={(e) => action.act({ name: 'job_order', jobId: j.id, count: Number(e.target.value) })}>
                      <option value={0}>0</option>
                      {jp.choices.orderCounts.map((n) => <option key={n} value={n}>{n}</option>)}
                    </select>
                  </label>
                </>
              )}
            </div>
          )}
          {b.own && !j.slimeId && (
            <>
              <p>{j.applications.length ? t('job.applications', { n: j.applications.length }) : t('job.applications_none')}</p>
              <ul className="items">
                {j.applications.map((ap) => (
                  <li key={ap.id}>
                    {t(ap.practice == null ? 'job.application_line_noskill' : 'job.application_line', { name: ap.name, house: ap.houseName ?? t('common.house_nameless'), realm: realmPart(t, ap.realmName), practice: ap.practice ?? 0 })}
                    <span className="wp-btns">
                      <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'job_decide', applicationId: ap.id, slimeName: ap.name, accept: true })}>{t('job.btn_accept_named', { name: ap.name })}</button>
                      <button type="button" className="btn small danger" disabled={busy} onClick={() => action.act({ name: 'job_decide', applicationId: ap.id, slimeName: ap.name, accept: false })}>{t('job.btn_reject')}</button>
                    </span>
                  </li>
                ))}
              </ul>
              {j.candidates.length > 0 && <p className="muted">{t('job.own_title', { post: t(`job.post_${jp.post}`) })}</p>}
            </>
          )}
          {jp.myApplication && <p>{t('job.applied')}</p>}
          {!b.own && !j.slimeId && !b.here && !jp.myApplication && <p className="muted">{t('job.go_there')}</p>}
        </>
      )}
      <ActionButtons actions={b.actions} only={['job_open', 'job_hire_own', 'job_close', 'job_fire', 'job_apply', 'job_quit', 'shift']} onAct={action.act} pendingKey={action.pendingKey} />
    </>
  );
}
