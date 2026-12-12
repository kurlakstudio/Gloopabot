import { useMemo, useState } from 'react';
import type { MapScene, MapTile, MapContextTile } from '../lib/api';
import { hexPointsAttr } from '../lib/hexmap';
import { useLocale } from '../lib/locale';

type AnyTile = MapTile | MapContextTile;

interface Props {
  scene: MapScene;
  imageUrl: string;
  center: { q: number; r: number };
  route: { q: number; r: number }[];
  /** Клик по клетке (null — ходить сейчас нельзя). */
  onPick: ((tile: AnyTile) => void) | null;
  lang: 'ru' | 'en';
}

function isInner(t: AnyTile): t is MapTile {
  return 'icons' in t;
}

/**
 * Карта окрестности: JPEG сцены тем же рендерером, что у бота, и поверх — SVG с гексами сцены
 * (viewBox = размер картинки, так что масштаб совпадает): наведение подсвечивает клетку и
 * показывает, что на ней; клик — «идти»; пунктир — остаток пути.
 */
export function MapCanvas({ scene, imageUrl, center, route, onPick, lang }: Props) {
  const { t } = useLocale();
  const [hover, setHover] = useState<AnyTile | null>(null);
  const { size, squash } = scene.hex;
  const all: AnyTile[] = useMemo(() => [...scene.context, ...scene.tiles], [scene]);
  const labelOf = useMemo(() => new Map(scene.labels.map((l) => [l.territoryId, l.text])), [scene]);
  const at = useMemo(() => new Map(all.map((x) => [`${x.q},${x.r}`, x])), [all]);
  const routePts = route.map((c) => at.get(`${c.q},${c.r}`)).filter((x): x is AnyTile => Boolean(x));
  const self = at.get(`${center.q},${center.r}`);

  const info = (x: AnyTile): string[] => {
    const lines = [`${t(`terrain.${x.terrain}`)} (${x.xy.x}, ${x.xy.y})${'flooded' in x && x.flooded ? ' 🌊' : ''}`];
    if (!isInner(x)) return lines;
    const territory = x.territoryId != null ? labelOf.get(x.territoryId) : null;
    if (territory) lines.push(territory);
    if (x.buildings.length) lines.push(x.buildings.map((b) => t(`building.${b.replace(/_site$/, '')}`)).join(', '));
    if (x.slimes) lines.push(t('web.map_slimes', { n: x.slimes }));
    if (x.monsters.length) lines.push(`🐾 ${x.monsters.map((m) => t(`monster.${m}`)).join(', ')}`);
    if (x.boss) lines.push(`⚔️ ${t(`monster.${x.boss.key}`)} ${x.boss.hp}/${x.boss.hpMax}`);
    if (x.icons.length) lines.push(x.icons.map((i) => `${t(`item.${i.resource}`)} — ${t(`world.level_${i.level}`)}`).join(', '));
    return lines;
  };

  const clickable = (x: AnyTile) => Boolean(onPick) && x.passable && !(x.q === center.q && x.r === center.r);
  return (
    <div className="map-wrap" lang={lang}>
      <img src={imageUrl} alt="" className="map-img" draggable={false} />
      <svg className="map-overlay" viewBox={`0 0 ${scene.width} ${scene.height}`} preserveAspectRatio="xMidYMid meet">
        {all.map((x) => (
          <polygon key={`${x.q},${x.r}`} points={hexPointsAttr(x.x, x.y, size, squash)} data-cell={`${x.q},${x.r}`}
            className={`hex ${clickable(x) ? 'go' : ''} ${hover === x ? 'hover' : ''}`}
            onMouseEnter={() => setHover(x)} onMouseLeave={() => setHover((h) => (h === x ? null : h))}
            onClick={() => { if (clickable(x) && onPick) onPick(x); }} />
        ))}
        {routePts.length > 0 && self && (
          <polyline className="route" points={[self, ...routePts].map((p) => `${p.x},${p.y}`).join(' ')} />
        )}
        {self && <polygon className="hex self" points={hexPointsAttr(self.x, self.y, size, squash)} />}
      </svg>
      {hover && (
        <div className="map-tip" style={{ left: `${(hover.x / scene.width) * 100}%`, top: `${(hover.y / scene.height) * 100}%` }}>
          {info(hover).map((line, i) => <div key={i}>{line}</div>)}
          {clickable(hover) && <div className="muted">{t('web.map_click_go')}</div>}
        </div>
      )}
    </div>
  );
}
