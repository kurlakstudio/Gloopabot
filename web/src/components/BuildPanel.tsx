import { useQuery } from '@tanstack/react-query';
import { api, type BuildView, type Config } from '../lib/api';
import { byBuildGroup } from '../lib/actions';
import { useLocale } from '../lib/locale';
import type { BuildPick } from './WorldMap';

/** Отложенная закладка: слайм идёт на клетку, по приходу — кнопка «Заложить здесь» (храним в браузере). */
export interface PendingSite { slimeId: number; kind: string; q: number; r: number; xy: { x: number; y: number } | null }
const PENDING_KEY = 'gloopa_pending_site';

export function loadPending(): PendingSite | null {
  try { const v = JSON.parse(localStorage.getItem(PENDING_KEY) || 'null'); return v && typeof v.kind === 'string' ? v : null; } catch { return null; }
}
export function savePending(p: PendingSite | null): void {
  try { if (p) localStorage.setItem(PENDING_KEY, JSON.stringify(p)); else localStorage.removeItem(PENDING_KEY); } catch { /* приватный режим */ }
}

/** Самая частая причина отказа среди клеток рядом. */
function topReason(r: Record<string, number>): string | null {
  const e = Object.entries(r).sort((a, b) => b[1] - a[1])[0];
  return e ? e[0] : null;
}

/**
 * Панель режима стройки (docs/tech/web-client-v2.md §5, этап D): виды построек по группам с ценой и
 * требованием к строителю; выбрать — подсветка клеток на карте; карточку можно перетащить на клетку.
 * pick — последняя выбранная клетка: что с ней можно сделать.
 */
export function BuildPanel({ slimeId, kind, setKind, pick, info, onPlace, onGoAndPlace, busy, error, onClose }: {
  slimeId: number | null; kind: string | null; setKind: (k: string | null) => void; pick: BuildPick | null;
  info: { kind: string; count: number; reasons: Record<string, number>; limits: Record<string, number> } | null;
  onPlace: () => void; onGoAndPlace: () => void; busy: boolean; error: string | null; onClose: () => void;
}) {
  const { t } = useLocale();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const view = useQuery({ queryKey: ['build', 'catalog', slimeId], queryFn: () => api<BuildView>(`/world/build${slimeId ? `?slime=${slimeId}` : ''}`) });
  const v = config.data?.spritesVersion;
  const cost = (c: Record<string, number>) => Object.entries(c).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
  const groups = byBuildGroup(view.data?.kinds ?? [], (k) => k.group);
  return (
    <aside className="build-panel game-card" aria-label={t('web.build_title')}>
      <div className="scenario-head">
        <h4>🏗 {t('web.build_title')}</h4>
        <button type="button" className="btn small" onClick={onClose} aria-label={t('web.house_close')}>✕</button>
      </div>
      {view.data?.locked && <p className="tutorial">{t('tutorial.too_early', { n: view.data.locked.n, total: view.data.locked.total, step: t(`tutorial.hint_${view.data.locked.step}`) }).replace(/<[^>]+>/g, '')}</p>}
      <p className="hint">{t('web.build_hint')}</p>
      {kind && info && info.kind === kind && (
        <p className={info.count ? 'muted' : 'err'}>
          {info.count ? t('web.build_cells', { n: info.count }) : topReason(info.reasons) ? t(`land.error_${topReason(info.reasons)}`, { max: info.limits[topReason(info.reasons)!] }) : t('web.build_no_cells')}
        </p>
      )}
      {kind && pick && (
        <div className="scenario current">
          <p><b>{t(`building.${kind}`)}</b>{pick.xy ? ` · (${pick.xy.x}, ${pick.xy.y})` : ''}</p>
          {!pick.ok && <p className="err">{Object.keys(pick.reasons).length ? t('web.build_no_here') : t('web.build_no_cells')}</p>}
          {pick.ok && pick.here && <button type="button" className="btn action" disabled={busy} onClick={onPlace}>{t('web.build_place', { kind: t(`building.${kind}`) })}</button>}
          {pick.ok && !pick.here && (
            <>
              <p className="hint">{t('web.build_go_hint', { n: pick.steps })}</p>
              <button type="button" className="btn action" disabled={busy} onClick={onGoAndPlace}>{t('web.build_go', { kind: t(`building.${kind}`) })}</button>
            </>
          )}
        </div>
      )}
      {groups.map(({ group, items }) => (
        <section key={group} className="build-group" aria-label={t(`web.build_group_${group}`)}>
          <h5>{t(`web.build_group_${group}`)}</h5>
          <ul className="build-kinds">
            {items.map((k) => (
              <li key={k.kind}>
                <button type="button" draggable className={`build-kind ${kind === k.kind ? 'on' : ''}`} aria-pressed={kind === k.kind}
                  onClick={() => setKind(kind === k.kind ? null : k.kind)}
                  onDragStart={(e) => { setKind(k.kind); e.dataTransfer.setData('text/plain', k.kind); e.dataTransfer.effectAllowed = 'copy'; }}>
                  <img src={`/api/sprite/buildings/${k.kind}.png?s=64${v ? `&v=${encodeURIComponent(v)}` : ''}`} alt="" />
                  <span>
                    <b>{t(`building.${k.kind}`)}</b>
                    <small>{cost(k.cost)}{k.builder ? ` · ${t('guide.b_builder', { min: k.builder })}` : ''}</small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {error && <p className="err" role="alert">{error}</p>}
    </aside>
  );
}
