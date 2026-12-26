import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type BiomeView, type Dir, type GotoTarget, type MapView, type Named } from '../lib/api';
import { useLocale } from '../lib/locale';
import { ARROWS, actionLabel, msText, placeName, buildingName } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { MapCanvas, canLive } from '../components/MapCanvas';
import { clockOffset } from '../lib/motion';
import { RELATION_DOT } from '../lib/worldRender';
import { Html } from '../components/Html';

const pick = (lang: 'ru' | 'en', n: Named | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');
const GRID: Dir[][] = [['nw', 'ne'], ['w', 'e'], ['sw', 'se']];
/** Перечитать карту через столько мс после прихода в клетку (шаг уже применён планировщиком). */
const ARRIVAL_REFETCH_MS = 600;

/** Подпись цели «Идти к…» — как у кнопок бота (goto-targets.js). */
function targetLabel(t: (k: string, p?: Record<string, string | number | undefined>) => string, lang: 'ru' | 'en', g: GotoTarget): string {
  switch (g.kind) {
    case 'exit': return t('slime.goto_exit', { x: g.xy.x, y: g.xy.y });
    case 'start': return `${t('slime.goto_starter')} (${g.xy.x}, ${g.xy.y})`;
    case 'building': return t(g.status === 'site' ? 'slime.goto_site' : 'slime.goto_building', { kind: buildingName(t, g.buildingKind ?? '', g.name), x: g.xy.x, y: g.xy.y });
    case 'waypoint': return `📍 ${placeName(t, lang, g)}`;
    default: return `${pick(lang, g.territory)} (${g.xy.x}, ${g.xy.y})`;
  }
}

// 🗺 Карта (этап 3): картинка окрестности с кликом по клетке, стрелки шага, «Идти к…», метки, биом.
/** inWindow — окно «🧭 Путь» поверх карты мира (с живой окрестностью слайма, docs/tech/web-client.md §3.5). */
export function MapPage({ inWindow = false }: { inWindow?: boolean } = {}) {
  const { t, lang } = useLocale();
  const { slimeId } = useSelectedSlime();
  // Живая карта (WebGL/canvas есть) — широкая сцена под камеру; иначе — сцена бота картинкой.
  const wide = useMemo(canLive, []);
  const viewParam = wide ? '&view=wide' : '';
  const view = useQuery({ queryKey: ['map', slimeId, lang], queryFn: () => api<MapView>(`${screenPath('map', slimeId)}?lang=${lang}${viewParam}`) });
  const [showBiome, setShowBiome] = useState(false);
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null);
  const action = useAction(slimeId);
  // Шаг пути кончается — перечитать карту чуть позже прихода: новая клетка, новая сцена (живая карта
  // доводит слайма сама, событие рода приходит не на каждый шаг).
  const arrivesAt = view.data?.motion?.arrivesAt;
  const offsetMs = view.data ? clockOffset(view.data.now, view.dataUpdatedAt) : 0;
  // Поправка часов меняется с каждым ответом: в зависимостях таймера её нет, иначе запоздалый шаг
  // (воркер ещё не применил) перечитывал бы карту по кругу каждые ARRIVAL_REFETCH_MS.
  const offsetRef = useRef(offsetMs);
  offsetRef.current = offsetMs;
  const refetch = view.refetch;
  useEffect(() => {
    if (!arrivesAt) return;
    const delay = Date.parse(arrivesAt) - (Date.now() + offsetRef.current) + ARRIVAL_REFETCH_MS;
    const id = window.setTimeout(() => { refetch(); }, Math.max(ARRIVAL_REFETCH_MS, delay));
    return () => window.clearTimeout(id);
  }, [arrivesAt, refetch]);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const m = view.data!;
  if (m.locked) return <p className="tutorial">{t('tutorial.too_early', { n: m.locked.n, total: m.locked.total, step: t(`tutorial.hint_${m.locked.step}`) })}</p>;
  const cell = m.cell!;
  const has = (name: Action['name']) => m.actions.some((a) => a.name === name);
  const stepOf = (dir: string) => m.actions.find((a): a is Extract<Action, { name: 'step' }> => a.name === 'step' && a.dir === dir);
  const arrowOf = (dir: string) => m.arrows!.find((a) => a.dir === dir)!;
  const gotoActions = m.actions.filter((a): a is Extract<Action, { name: 'goto' }> => a.name === 'goto');
  const targetOf = (key: string) => m.targets!.find((g) => g.key === key)!;
  const wp = m.waypoints!;
  const imageBase = m.scene ? `/api/map/image/${m.slime.id}?lang=${lang}${viewParam}` : null;

  const ownerLine = () => {
    if (cell.starterZone) return t('land.starter');
    if (!cell.owner) return t('land.free');
    const house = cell.owner.own ? t('slimes.house_own') : (cell.owner.houseName || t('common.house_nameless_full'));
    const access = cell.owner.access === 'toll' && cell.owner.toll
      ? t('land.access_toll', { amount: cell.owner.toll.amount, coin: t(`item.${cell.owner.toll.coin}`) }) : t(`land.access_${cell.owner.access}`);
    return `${t('land.owned', { house, access })}${cell.owner.realmName ? ` · ${t('land.of_realm', { realm: cell.owner.realmName })}` : ''}`;
  };

  return (
    <>
      <p>{t('slime.address', { region: pick(lang, cell.region), district: pick(lang, cell.district), territory: pick(lang, cell.territory) })}</p>
      <p>{t('slime.terrain', { terrain: t(`terrain.${cell.terrain}`), x: cell.xy.x, y: cell.xy.y })} · {ownerLine()}</p>
      {cell.buildings.length > 0 && <p>{t('slimes.buildings_here', { list: cell.buildings.map((b) => `${t(`building.${b.look ?? b.kind}`)}${b.status === 'site' ? ` ${t('slimes.building_site')}` : ''} (${b.own ? t('slimes.house_own') : '…'})`).join(', ') })}</p>}
      <p className="muted">{t('world.season_line', { season: t(`season.${m.climate!.season}`), day: m.climate!.day, weather: t(`weather.${m.climate!.weather}`) })}</p>
      <p>{m.nearby!.length ? t('slime.nearby', { list: m.nearby!.map((s) => RELATION_DOT[s.relation] + ' ' + t('slime.nearby_item', { name: s.name, house: s.houseName || t('common.house_nameless') })).join(', ') }) : t('slime.nearby_none')}</p>
      {m.overload && <p className="err">{t('web.map_overload')}</p>}

      {m.description ? (
        // Режим для незрячих (GDD §8.4): окрестность текстом вместо картинки — те же строки, что у бота.
        <section className="scenario a11y" aria-label={t('web.map_a11y')}>
          {m.description.map((line, i) => (line ? <Html key={i} text={line} /> : <br key={i} />))}
        </section>
      ) : m.scene && imageBase ? (
        <MapCanvas scene={m.scene} imageBase={imageBase} center={{ q: cell.q, r: cell.r }} route={m.route ?? []} lang={lang}
          motion={m.motion ?? null} offsetMs={offsetMs}
          onPick={has('move') ? (tile) => action.act({ name: 'move', q: tile.q, r: tile.r }) : null} />
      ) : <p className="muted">{t('web.map_no_image')}</p>}

      <div className="arrows">
        {GRID.map((row) => (
          <div key={row.join()} className="arrow-row">
            {row.map((dir) => {
              const a = arrowOf(dir);
              const act = stepOf(dir);
              const label = act ? actionLabel(t, act) : `${ARROWS[dir]} ${a.passable ? `${t(`terrain.${a.terrain}`)} ${msText(a.stepMs)}` : `🚫${a.terrain ? ` ${t(`terrain.${a.terrain}`)}` : ''}`}`;
              return <button key={dir} type="button" className="btn action" disabled={!act || action.pendingKey != null} onClick={() => act && action.act(act)}>{label}</button>;
            })}
          </div>
        ))}
      </div>
      <ActionButtons actions={m.actions} only={['stop']} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />

      {(gotoActions.length > 0) && (
        <>
          <h3>{t('slime.btn_goto')}</h3>
          <div className="action-grid">
            {gotoActions.map((a) => (
              <button key={a.target} type="button" className="btn action" disabled={action.pendingKey != null} onClick={() => action.act(a)}>
                {targetLabel(t, lang, targetOf(a.target))} · {t('web.goto_steps', { n: a.steps })}
              </button>
            ))}
          </div>
        </>
      )}

      <h3>{t('slime.wp_title', { n: wp.list.length, max: wp.max })}</h3>
      {!wp.mastered && <p className="muted">{t('slime.wp_error_need_travel')}</p>}
      {wp.list.length > 0 && (
        <ul className="items">
          {wp.list.map((w) => (
            <li key={w.id} className="wp-row">
              <span>📍 {placeName(t, lang, w)}</span>
              {wp.editable && (renaming?.id === w.id ? (
                <form className="wp-form" onSubmit={(e) => { e.preventDefault(); action.act({ name: 'waypoint_rename', id: w.id, newName: renaming.name }); setRenaming(null); }}>
                  <input value={renaming.name} maxLength={24} onChange={(e) => setRenaming({ id: w.id, name: e.target.value })} autoFocus />
                  <button type="submit" className="btn small">{t('notify.saved')}</button>
                </form>
              ) : (
                <span className="wp-btns">
                  <button type="button" className="btn small" onClick={() => setRenaming({ id: w.id, name: w.name ?? '' })}>{t('slime.wp_btn_rename')}</button>
                  <button type="button" className="btn small" onClick={() => action.act({ name: 'waypoint_remove', id: w.id })}>{t('slime.wp_btn_remove')}</button>
                </span>
              ))}
            </li>
          ))}
        </ul>
      )}
      {wp.editable && wp.candidates.length > 0 && (
        <div className="action-grid">
          {wp.candidates.map((c) => (
            <button key={`${c.q},${c.r}`} type="button" className="btn action" disabled={action.pendingKey != null} onClick={() => action.act({ name: 'waypoint_add', q: c.q, r: c.r, here: c.here })}>
              ➕ {c.here ? `${t('slime.wp_here')}: ` : ''}{placeName(t, lang, c)}
            </button>
          ))}
        </div>
      )}
      {wp.editable && <p className="hint">{t('slime.wp_hint')}</p>}

      <h3>{t('map.btn_biome')}</h3>
      <button type="button" className="btn small" onClick={() => setShowBiome((v) => !v)}>{showBiome ? t('common.back') : t('map.btn_biome')}</button>
      {showBiome && <BiomePanel slimeId={m.slime.id} lang={lang} />}
    </>
  );
}

/** Карта биома: картинка тем же сервисом, что у бота, и легенда из read-модели. */
function BiomePanel({ slimeId, lang }: { slimeId: number; lang: 'ru' | 'en' }) {
  const { t } = useLocale();
  const view = useQuery({ queryKey: ['biome', slimeId, lang], queryFn: () => api<BiomeView>(`/map/biome/${slimeId}?lang=${lang}`) });
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const b = view.data!;
  return (
    <div className="biome">
      <h2>{t('map.biome_title', { biome: pick(lang, b.biome) })}</h2>
      <p>{t('map.biome_where', { name: b.slime.name, region: pick(lang, b.where.region), district: pick(lang, b.where.district), territory: pick(lang, b.where.territory) })}</p>
      {b.route && <p>{t('map.biome_route', { target: pick(lang, b.route.territory), steps: b.route.steps })}</p>}
      {(b.house.slimes + b.house.buildings + b.house.sites > 0) && <p>{t('map.biome_house', b.house)}</p>}
      <img className="biome-img" src={`/api/map/biome/image/${slimeId}?lang=${lang}&t=${encodeURIComponent(b.now)}`} alt="" />
      <p className="hint">{t('map.biome_starter')}</p>
      {b.realms.length > 0 && <p className="hint">{t('map.biome_realms')} {b.realms.map((r) => <span key={r.rulerId} className="realm" style={{ borderColor: r.color }}>{r.name}{r.house ? ` — ${r.house}` : ''}{r.own ? ' ★' : ''}</span>)}</p>}
      {b.titles.map((x) => <p key={x.name}>{t('map.biome_title_land', { name: x.name, held: x.held, total: x.total })}</p>)}
      {b.titles.length > 0 && <p className="hint">{t('map.biome_title_hint')}</p>}
      {b.otherTitles.length > 0 && <p className="hint">{t('map.biome_title_other_hint')} {b.otherTitles.map((x) => `${x.title} — ${x.house}`).join('; ')}</p>}
      {b.afkRoutes.length > 0 && <p className="hint">{t('map.biome_afk')}</p>}
    </div>
  );
}
