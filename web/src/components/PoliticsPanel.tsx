import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type CountryCard, type CountryRef, type HouseCard, type HouseRef, type Named, type Ratings } from '../lib/api';
import { useLocale } from '../lib/locale';
import { RELATION_DOT } from '../lib/worldRender';
import type { useAction } from '../lib/useAction';
import type { Params } from '../lib/i18n';
import { Html } from './Html';
import { Timer } from './Timer';

type T = (key: string, params?: Params) => string;
export type PoliticsScreen = { kind: 'house' | 'country'; id: number } | { kind: 'ratings'; tab: 'countries' | 'houses' };

/** «род «Имя»» или «безфамильный род» — как в боте. */
export const houseFull = (t: T, h: HouseRef | null | undefined) => (h?.name ? t('map.realm_house', { name: h.name }) : t('common.house_nameless_full'));
const countryName = (t: T, c: CountryRef) => (c.name ? `«${c.name}»` : houseFull(t, c.ruler));

/** Карточки рода и страны, рейтинги и поиск рода (GDD §3.8.6). */
export function PoliticsPanel({ screen, onOpen, action }: { screen: PoliticsScreen | null; onOpen: (s: PoliticsScreen | null) => void; action: ReturnType<typeof useAction> }) {
  const { t } = useLocale();
  const [name, setName] = useState('');
  const [missing, setMissing] = useState(false);
  const find = async () => {
    setMissing(false);
    try {
      const r = await api<{ id: number }>(`/politics/find?name=${encodeURIComponent(name.trim())}`);
      onOpen({ kind: 'house', id: r.id });
    } catch {
      setMissing(true);
    }
  };
  return (
    <>
      <h3>{t('web.politics_title')}</h3>
      <form className="wp-form" onSubmit={(e) => { e.preventDefault(); void find(); }}>
        <input value={name} aria-label={t('politics.find_prompt')} placeholder={t('politics.find_prompt')} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn small" disabled={!name.trim()}>{t('politics.btn_find')}</button>
        <button type="button" className="btn small" onClick={() => onOpen({ kind: 'ratings', tab: 'countries' })}>{t('politics.btn_rating')}</button>
      </form>
      {missing && <p className="err" role="alert">{t('realm.error_not_found')}</p>}
      {screen && (
        <div className="wizard">
          {screen.kind === 'house' && <House id={screen.id} onOpen={onOpen} action={action} />}
          {screen.kind === 'country' && <Country id={screen.id} onOpen={onOpen} />}
          {screen.kind === 'ratings' && <RatingList tab={screen.tab} onOpen={onOpen} />}
          <button type="button" className="btn small" onClick={() => onOpen(null)}>{t('web.politics_close')}</button>
        </div>
      )}
    </>
  );
}

type Open = (s: PoliticsScreen) => void;
const pick = (lang: string, n: Named) => (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—';

/** Данные карточки: ключ начинается с realm — действие на странице обновляет и её. */
function usePolitics<D>(path: string) {
  return useQuery({ queryKey: ['realm', 'politics', path], queryFn: () => api<D>(`/politics/${path}`) });
}
function State({ error }: { error: Error | null }) {
  const { t } = useLocale();
  return error ? <p className="err">{error.message === 'not_found' ? t('politics.gone') : t('web.error', { code: error.message })}</p> : <p>{t('web.loading')}</p>;
}

function House({ id, onOpen, action }: { id: number; onOpen: Open; action: ReturnType<typeof useAction> }) {
  const { t, lang } = useLocale();
  const q = usePolitics<HouseCard>(`house/${id}`);
  if (!q.data) return <State error={q.error} />;
  const c = q.data;
  const busy = action.pendingKey != null;
  const full = houseFull(t, c);
  const list = (names: string[]) => names.join(', ');
  const propose = (kind: 'alliance' | 'oath' | 'invite') => {
    if (kind === 'oath' && !window.confirm(t('web.politics_oath_confirm', { house: full }))) return;
    action.act({ name: 'realm_propose', kind, houseId: c.id });
  };
  return (
    <>
      <Html text={t('politics.house_title', { house: full })} />
      <p>{RELATION_DOT[c.relation]} {t(`politics.rel_${c.relation}`)}</p>
      <p>{!c.realm ? t('politics.no_realm') : c.realm.rulerId === c.id ? t('politics.rules', { country: countryName(t, c.realm) }) : t('politics.in_country', { country: countryName(t, c.realm), house: houseFull(t, c.realm.ruler) })}</p>
      {c.liege && <p>{t(c.knight ? 'politics.knight_of' : 'politics.vassal_of', { house: houseFull(t, c.liege) })}</p>}
      {c.titles.map((x, i) => <p key={i}>{t(`realm.title_${x.kind}`, { name: pick(lang, x.name) })}</p>)}
      <p>{c.lands.length ? t('politics.lands', { n: c.lands.length, list: list(c.lands.map((x) => pick(lang, x.name))) }) : t('politics.no_lands')}</p>
      <p>{t('politics.slimes', { n: c.slimes.length, list: list(c.slimes) })}</p>
      {c.allies.length > 0 && <p>{t('politics.allies', { list: list(c.allies.map((h) => houseFull(t, h))) })}</p>}
      {c.wars.length > 0 && <p>{t('politics.wars', { list: list(c.wars.map((w) => houseFull(t, w.enemy))) })}</p>}
      {c.alliance && (c.alliance.endingAt ? <p>💔 {t('web.politics_ending')} <Timer endsAt={c.alliance.endingAt} /></p> : <p>{t('politics.ally')}</p>)}
      {c.sent.length > 0 && <p>{t('politics.sent', { list: list(c.sent.map((k) => t(`politics.kind_${k}`))) })}</p>}
      {c.casus.length > 0 && <p className="hint">{t('web.politics_war_hint', { list: list(c.casus.map((k) => t(`war.casus_${k}`))) })}</p>}
      <div className="action-grid">
        {c.offers.map((k) => <button key={k} type="button" className="btn action" disabled={busy} onClick={() => propose(k)}>{t(`politics.btn_${k}`)}</button>)}
        {c.alliance && !c.alliance.endingAt && (
          <button type="button" className="btn action danger" disabled={busy} onClick={() => { if (window.confirm(t('web.politics_break_confirm', { house: full }))) action.act({ name: 'realm_break', houseId: c.id, houseName: c.name }); }}>{t('politics.btn_break')}</button>
        )}
        {c.realm && <button type="button" className="btn action" onClick={() => onOpen({ kind: 'country', id: c.realm!.rulerId })}>{t('politics.btn_country')}</button>}
      </div>
    </>
  );
}

function Country({ id, onOpen }: { id: number; onOpen: Open }) {
  const { t, lang } = useLocale();
  const q = usePolitics<CountryCard>(`country/${id}`);
  if (!q.data) return <State error={q.error} />;
  const c = q.data;
  return (
    <>
      <Html text={t('politics.country_title', { country: countryName(t, c) })} />
      <p>{c.own ? `${RELATION_DOT.ally} ${t('politics.country_own')}` : `${RELATION_DOT[c.relation]} ${t(`politics.country_${c.relation}`)}`}</p>
      <p>{t('politics.ruler', { house: houseFull(t, c.ruler) })}</p>
      <p>{t('politics.country_lands', { n: c.lands })}</p>
      {c.titles.map((x, i) => <p key={i}>{t(`realm.title_${x.kind}`, { name: pick(lang, x.name) })} — {houseFull(t, x.house)}</p>)}
      <Html text={t('politics.country_houses', { n: c.houses.length })} />
      <ul className="items">
        {c.houses.map((h) => (
          <li key={h.id}><button type="button" className="btn small" onClick={() => onOpen({ kind: 'house', id: h.id })}>
            {t(h.lands ? 'politics.btn_house_lands' : 'politics.btn_house_knight', { mark: h.ruler ? '👑' : h.lands ? '🏡' : '🛡', house: houseFull(t, h), n: h.lands })}
          </button></li>
        ))}
      </ul>
    </>
  );
}

/** Сколько строк рейтинга показать; своё место — строкой ниже, даже если оно дальше. */
const RATING_MAX = 50;

function RatingList({ tab, onOpen }: { tab: 'countries' | 'houses'; onOpen: Open }) {
  const { t } = useLocale();
  const q = usePolitics<Ratings>('ratings');
  if (!q.data) return <State error={q.error} />;
  const r = q.data;
  const rows = tab === 'countries'
    ? r.countries.map((c, i) => ({
      id: c.rulerId, own: c.own,
      text: t(c.name ? 'politics.rating_country' : 'politics.rating_country_unnamed', { n: i + 1, name: countryName(t, c), house: houseFull(t, c.ruler), lands: c.lands })
    }))
    : r.houses.map((h, i) => ({ id: h.id, own: h.own, text: t('politics.rating_house', { n: i + 1, name: houseFull(t, h), title: t(`politics.rank_${h.title}`), lands: h.lands }) }));
  const mine = rows.findIndex((x) => x.own);
  return (
    <>
      <Html text={t(`politics.rating_${tab}`)} />
      {!rows.length && <p className="muted">{t('politics.rating_empty')}</p>}
      <ul className="items">
        {rows.slice(0, RATING_MAX).map((x) => (
          <li key={x.id}><button type="button" className="btn small" onClick={() => onOpen({ kind: tab === 'countries' ? 'country' : 'house', id: x.id })}>{x.text}{x.own ? ' ⭐' : ''}</button></li>
        ))}
      </ul>
      {rows.length > 0 && <p>{mine >= 0 ? t('politics.rating_mine', { n: mine + 1, total: rows.length }) : t('politics.rating_out')}</p>}
      <button type="button" className="btn small" onClick={() => onOpen({ kind: 'ratings', tab: tab === 'countries' ? 'houses' : 'countries' })}>{t(tab === 'countries' ? 'politics.btn_tab_houses' : 'politics.btn_tab_countries')}</button>
    </>
  );
}
