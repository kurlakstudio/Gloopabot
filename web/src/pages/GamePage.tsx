import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type FeedView, type HudView, type Me, type ProfileView, type SlimeBrief, type SlimeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useHouseEvents } from '../lib/useHouseEvents';
import { WorldMap, type BuildPick } from '../components/WorldMap';
import { BuildPanel, loadPending, savePending, type PendingSite } from '../components/BuildPanel';
import { useAction } from '../lib/useAction';
import { actionErrorText } from '../lib/actions';
import { SlimeHeader } from '../components/SlimeHeader';
import { LangSwitch } from '../components/LangSwitch';
import { Html } from '../components/Html';
import { UiIcon } from '../components/UiIcon';
import { TutorialVoice, tutorialWindow } from '../components/TutorialVoice';
import { SlimePage } from './SlimePage';
import { WorkPage } from './WorkPage';
import { ItemsPage } from './ItemsPage';
import { AfkPage } from './AfkPage';
import { HousePage } from './HousePage';
import { TradePage } from './TradePage';
import { RealmPage } from './RealmPage';
import { MorePage } from './MorePage';
import { MapPage } from './MapPage';
import { BuildingCard } from './HousePage';

/** Окна поверх карты (docs/tech/web-client-v2.md §4): ключ в адресе ?w=…, значок, подпись, содержимое. */
export const WINDOWS = ['slime', 'work', 'items', 'afk', 'house', 'trade', 'realm', 'path', 'more', 'building'] as const;
export type WindowKey = typeof WINDOWS[number];
const WINDOW_ICON: Record<WindowKey, string> = { building: '🏠', slime: '🟢', work: '🔨', items: '🎒', afk: '🧠', house: '👪', trade: '💰', realm: '🏳', path: '🧭', more: '⚙️' };
export const WINDOW_LABEL: Record<WindowKey, string> = {
  building: 'web.nav_building',
  slime: 'web.nav_slime', work: 'web.nav_work', items: 'web.nav_items', afk: 'web.nav_afk', house: 'web.nav_house',
  trade: 'web.nav_trade', realm: 'web.nav_realm', path: 'web.nav_path', more: 'web.nav_more'
};
/** Значки окон из набора docs/art/ui-assets.md: группа и ключ картинки (нет картинки — эмодзи WINDOW_ICON). */
const WINDOW_UI: Record<WindowKey, [string, string]> = {
  building: ['menu', 'house'], slime: ['res', 'slimes'], work: ['menu', 'work'], items: ['menu', 'items'], afk: ['menu', 'afk'],
  house: ['menu', 'house'], trade: ['menu', 'trade'], realm: ['menu', 'realm'], path: ['menu', 'path'], more: ['menu2', 'more']
};

/** Кнопки меню слева внизу — по порядку; 🟢 и 🧭 открываются из полосы слаймов и окна клетки. */
export const MENU: WindowKey[] = ['work', 'items', 'afk', 'house', 'trade', 'realm', 'path', 'more'];
/** Значок занятия слайма в полосе слаймов. */
const ACTIVITY_ICON: Record<string, string> = {
  gather: '⛏', craft: '🔨', sleep: '💤', move: '🚶', fight: '⚔️', hunt_search: '🔍', dead: '💀', build: '🏗', shift: '💼',
  book: '📖', repair: '🔧', farm: '🌾', research: '📚', pvp: '⚔️', siege: '🏰', road: '🛤', city: '🏙', banditry: '🗡'
};

const isWindow = (w: string | null): w is WindowKey => !!w && (WINDOWS as readonly string[]).includes(w);

function content(w: WindowKey, extra: { buildingId: number | null; slimeId: number | null; close: () => void }): ReactNode {
  switch (w) {
    case 'building': return extra.buildingId ? <BuildingCard id={extra.buildingId} slimeId={extra.slimeId} onClose={extra.close} /> : null;
    case 'slime': return <SlimePage />;
    case 'work': return <WorkPage />;
    case 'items': return <ItemsPage />;
    case 'afk': return <AfkPage />;
    case 'house': return <HousePage />;
    case 'trade': return <TradePage />;
    case 'realm': return <RealmPage />;
    case 'path': return <MapPage inWindow />;
    case 'more': return <MorePage />;
    default: return null;
  }
}

/** Ширина телефона — та же, что у раскладки в styles.css (@media max-width: 760px). */
export const PHONE_QUERY = '(max-width: 760px)';

/** Телефон ли сейчас (меняется при повороте и изменении окна). */
export function usePhone(): boolean {
  const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(PHONE_QUERY) : null;
  const [phone, setPhone] = useState(() => Boolean(mq?.matches));
  useEffect(() => {
    if (!mq) return;
    const on = () => setPhone(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return phone;
}

/** Сколько секунд висит всплывающее уведомление. */
const TOAST_SECONDS = 7;

/**
 * Всплывающие уведомления (этап C): новые сообщения ленты — те же, что бот шлёт в Telegram. Лента
 * перечитывается по SSE вместе с остальными моделями; уже бывшие при открытии сайта не всплывают.
 * Сводка всплывает первой строкой. Клик — окно «Ещё» с лентой.
 */
export function Toasts({ onOpen, lang }: { onOpen: () => void; lang: 'ru' | 'en' }) {
  const feed = useQuery({ queryKey: ['feed', 'toast', lang], queryFn: () => api<FeedView>(`/feed?lang=${lang}&limit=5`) });
  const seen = useRef<number | null>(null);
  const [toasts, setToasts] = useState<{ id: number; text: string }[]>([]);
  useEffect(() => {
    const list = feed.data?.messages;
    if (!list) return;
    const max = list.reduce((m, x) => Math.max(m, x.id), 0);
    if (seen.current === null) { seen.current = max; return; }
    const fresh = list.filter((m) => m.id > seen.current! && m.text).reverse();
    seen.current = Math.max(seen.current, max);
    if (!fresh.length) return;
    const items = fresh.map((m) => ({ id: m.id, text: m.kind === 'digest' ? m.text.split('\n')[0] : m.text.split('\n').slice(0, 3).join('\n') }));
    setToasts((cur) => [...cur, ...items].slice(-4));
    for (const it of items) setTimeout(() => setToasts((cur) => cur.filter((x) => x.id !== it.id)), TOAST_SECONDS * 1000);
  }, [feed.data]);
  if (!toasts.length) return null;
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className="toast game-card" onClick={onOpen}><Html text={x.text} /></div>
      ))}
    </div>
  );
}

// Игра (docs/tech/web-client-v2.md, этап B): карта мира на весь экран; сверху — род, монеты,
// вдохновение, слаймы, сезон; слева — шаг пути новичка; снизу — меню окон и полоса слаймов рода;
// окно — поверх карты справа (на телефоне — во весь экран), одно за раз, ключ в адресе.
export function GamePage({ me }: { me: Me }) {
  const { t, lang } = useLocale();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const w = params.get('w');
  const open = isWindow(w) ? w : null;
  const setOpen = (k: WindowKey | null, more: Record<string, string> = {}) => setParams(k ? { w: k, ...more } : {}, { replace: false });
  const buildingId = Number(params.get('b')) || null;
  const { slimeId, setSlimeId } = useSelectedSlime();
  useHouseEvents(true);
  const hud = useQuery({ queryKey: ['hud'], queryFn: () => api<HudView>('/hud') });
  const view = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const profile = useQuery({ queryKey: ['profile', slimeId], queryFn: () => api<ProfileView>(screenPath('profile', slimeId)) });
  const logout = useMutation({ mutationFn: () => api('/auth/logout', { method: 'POST' }), onSuccess: () => qc.resetQueries({ queryKey: ['me'] }) });
  const [focus, setFocus] = useState<{ q: number; r: number; seq: number } | null>(null);
  const s = view.data?.slime ?? null;
  const phone = usePhone();
  const voiceAct = useAction(slimeId);
  // Режим для незрячих (GDD §8.4): вместо карты — окрестность текстом с ходами, кнопки — словами.
  const a11y = Boolean(profile.data?.accessible);

  // Режим стройки (этап D): выбранный вид, выбранная клетка, отложенная закладка «по приходу».
  const [building, setBuilding] = useState(false);
  const [buildKind, setBuildKind] = useState<string | null>(null);
  const [pick, setPick] = useState<BuildPick | null>(null);
  const [buildInfo, setBuildInfo] = useState<{ kind: string; count: number; reasons: Record<string, number>; limits: Record<string, number> } | null>(null);
  const [pending, setPending] = useState<PendingSite | null>(() => loadPending());
  const build = useAction(slimeId);
  const keepPending = (p: PendingSite | null) => { savePending(p); setPending(p); };
  const place = (kind: string) => build.act({ name: 'site_new', kind });
  useEffect(() => {
    // Заложено — режим и отложенная закладка закрываются.
    if (build.last?.name === 'site_new' && build.result) { keepPending(null); setPick(null); setBuildKind(null); setBuilding(false); }
  }, [build.last, build.result]); // eslint-disable-line react-hooks/exhaustive-deps
  const arrived = pending && s && s.id === pending.slimeId && s.q === pending.q && s.r === pending.r && !s.activity ? pending : null;

  // Ручной бой начался — окно «Дела» с ходами открывается само (бой ждёт хода 30 секунд); в АФК бой ведёт тактика.
  const fightSeen = useRef<number | null>(null);
  useEffect(() => {
    if (s?.activity?.type === 'fight' && !s.afk && !s.autoplay && fightSeen.current !== s.id) { fightSeen.current = s.id; setOpen('work'); }
    if (s && s.activity?.type !== 'fight' && fightSeen.current === s.id) fightSeen.current = null;
  }, [s?.id, s?.activity?.type]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickSlime = (x: SlimeBrief & { q?: number; r?: number }) => {
    setSlimeId(x.id);
    const full = x.id === s?.id ? s : null;
    if (full) setFocus({ q: full.q, r: full.r, seq: Date.now() });
  };
  // Выбрали другого слайма — камера к нему, когда его модель пришла.
  const lastFocused = useRef<number | null>(null);
  useEffect(() => {
    if (s && lastFocused.current !== s.id) {
      if (lastFocused.current != null) setFocus({ q: s.q, r: s.r, seq: Date.now() });
      lastFocused.current = s.id;
    }
  }, [s]);

  const h = hud.data;
  const tu = profile.data?.tutorial ?? null;
  // Куда ведёт шаг пути — кнопка этого окна в меню (или выбранный слайм) подсвечена.
  const hint = tu ? tutorialWindow(tu) : null;
  return (
    <main className={`game ${a11y ? 'a11y-mode' : ''}`}>
      <Toasts onOpen={() => setOpen('more')} lang={lang} />
      {a11y ? (
        <section className="a11y-main game-card" aria-label={t('web.map_a11y')}><MapPage inWindow /></section>
      ) : (
        <WorldMap focus={focus} onOpenBuilding={(id) => setOpen('building', { b: String(id) })}
          buildKind={building ? buildKind : null} onBuildPick={(p) => setPick(p)} onBuildInfo={setBuildInfo} />
      )}
      {building && (
        <BuildPanel slimeId={slimeId} kind={buildKind} setKind={(k) => { setBuildKind(k); setPick(null); }} pick={pick} info={buildInfo}
          busy={build.pendingKey != null} error={build.error ? actionErrorText(t, build.error.code, build.error.details) : null}
          onPlace={() => buildKind && place(buildKind)}
          onGoAndPlace={() => { if (buildKind && pick && s) { keepPending({ slimeId: s.id, kind: buildKind, q: pick.q, r: pick.r, xy: pick.xy }); build.act({ name: 'move', q: pick.q, r: pick.r }); setBuilding(false); } }}
          onClose={() => { setBuilding(false); setBuildKind(null); setPick(null); }} />
      )}
      {pending && !building && (
        <aside className="build-pending game-card">
          <p>{arrived ? t('web.build_arrived', { kind: t(`building.${pending.kind}`) }) : t('web.build_pending', { kind: t(`building.${pending.kind}`), x: pending.xy?.x ?? pending.q, y: pending.xy?.y ?? pending.r })}</p>
          <div className="action-grid">
            {arrived && <button type="button" className="btn action" disabled={build.pendingKey != null} onClick={() => place(pending.kind)}>{t('web.build_place', { kind: t(`building.${pending.kind}`) })}</button>}
            <button type="button" className="btn small" onClick={() => keepPending(null)}>{t('web.afk_cancel')}</button>
          </div>
          {build.error && <p className="err">{actionErrorText(t, build.error.code, build.error.details)}</p>}
        </aside>
      )}

      <header className="hud-top game-bar">
        <div className="hud-house"><img src="/slime.png" alt="" /><b>{h?.house.name ?? me.house.name ?? t('web.nameless')}</b></div>
        <div className="hud-res">
          <span className="hud-chip" title={t('item.coin_copper')}><UiIcon group="res" name="coin" emoji="🪙" size={20} /> {h?.coins.coin_copper ?? 0}</span>
          <button type="button" className="hud-chip" title={t('inspiration.btn_open')} onClick={() => setOpen('slime')}>
            <UiIcon group="res" name="inspiration" emoji="✨" size={20} /> {h?.inspiration.testMode ? '∞' : `${h?.inspiration.items ?? 0}`}
          </button>
          <button type="button" className="hud-chip" title={t('web.slimes')} onClick={() => setOpen('house')}><UiIcon group="res" name="slimes" emoji="🟢" size={20} /> {h?.slimes.n ?? 0}/{h?.slimes.max ?? 0}</button>
          {h && <span className="hud-chip hud-climate">{t(`season.${h.climate.season}`)}, {t('web.game_day', { n: h.climate.day })} · {t(`weather.${h.climate.weather}`)}</span>}
        </div>
        <div className="hud-right">
          <button type="button" className="btn small" title={t('web.more_feed')} onClick={() => setOpen('more')}><UiIcon group="menu2" name="bell" emoji="🔔" size={22} /></button>
          <LangSwitch />
          <button type="button" className="btn small logout" onClick={() => logout.mutate()}>{t('web.logout')}</button>
        </div>
      </header>

      {tu && !building && !(phone && open) && profile.data && (
        <TutorialVoice key={phone ? 'phone' : 'wide'} tutorial={tu} slime={s} actions={profile.data.actions} act={voiceAct.act}
          busy={voiceAct.pendingKey != null} onOpen={(k) => setOpen(k)} collapsedDefault={phone} />
      )}

      <footer className="hud-bottom game-bar">
        <nav className="hud-menu" aria-label={t('web.sections')}>
          <button type="button" className={`hud-btn ${building ? 'on' : ''}`} aria-pressed={building}
            onClick={() => { if (a11y) { setOpen(open === 'house' ? null : 'house'); return; } setBuilding((b) => !b); setOpen(null); }}>
            <span className="hud-icon"><UiIcon group="menu" name="build" emoji="🏗" size={34} /></span><span className="hud-label">{t('web.build_btn')}</span>
          </button>
          {MENU.map((k) => (
            <button key={k} type="button" className={`hud-btn ${open === k ? 'on' : ''} ${hint === k && open !== k ? 'hint' : ''}`} onClick={() => setOpen(open === k ? null : k)} aria-pressed={open === k}>
              <span className="hud-icon"><UiIcon group={WINDOW_UI[k][0]} name={WINDOW_UI[k][1]} emoji={WINDOW_ICON[k]} size={34} /></span><span className="hud-label">{t(WINDOW_LABEL[k])}</span>
            </button>
          ))}
        </nav>
        <ul className="hud-slimes" aria-label={t('web.slimes')}>
          {view.data?.slimes.map((x) => {
            const trouble = x.state === 'dead' || x.activityType === 'fight';
            return (
              <li key={x.id}>
                <button type="button" className={`hud-slime ${x.id === s?.id ? 'on' : ''} ${trouble ? 'trouble' : ''} ${hint === 'slime' && x.id === s?.id && open !== 'slime' ? 'hint' : ''}`}
                  aria-label={t('web.slime_chip', { name: x.name, hp: x.hp, max: x.hpMax }) + (x.state === 'dead' ? t('web.chip_dead') : '') + (x.activityType === 'fight' ? t('web.chip_fight') : '') + (x.afk ? t('web.chip_afk') : '')}
                  onClick={() => (x.id === s?.id ? setOpen(open === 'slime' ? null : 'slime') : pickSlime(x))}
                  title={x.name}>
                  <span className="hud-slime-face">
                    {x.temperament ? <UiIcon group="portrait" name={x.temperament} emoji={x.emoji ?? '🟢'} size={34} /> : (x.emoji ?? '🟢')}
                    {x.temperament && x.emoji && <span className="hud-slime-badge">{x.emoji}</span>}
                  </span>
                  <span className="hud-slime-name">{x.name}</span>
                  <span className="hud-hp"><span style={{ width: `${x.hpMax ? Math.round((x.hp / x.hpMax) * 100) : 0}%` }} /></span>
                  <span className="hud-slime-act">{x.afk ? '🧠' : ''}{x.activityType ? ACTIVITY_ICON[x.activityType] ?? '•' : ''}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </footer>

      {open && (
        <section className="game-window game-card" role="dialog" aria-label={t(WINDOW_LABEL[open])}>
          <div className="game-window-head">
            <h2><UiIcon group={WINDOW_UI[open][0]} name={WINDOW_UI[open][1]} emoji={WINDOW_ICON[open]} size={28} /> {t(WINDOW_LABEL[open])}</h2>
            <button type="button" className="btn small" onClick={() => setOpen(null)} aria-label={t('web.house_close')}><UiIcon group="menu2" name="close" emoji="✕" size={20} /></button>
          </div>
          <div className="game-window-body">
            {s && open !== 'more' && <SlimeHeader slime={s} tutorial={null} />}
            {content(open, { buildingId, slimeId, close: () => setOpen(null) })}
          </div>
        </section>
      )}
    </main>
  );
}
