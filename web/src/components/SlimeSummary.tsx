import { useState } from 'react';
import type { HouseSlime } from '../lib/api';
import { durText } from '../lib/items';
import { useLocale } from '../lib/locale';
import { ActivityLine } from './ActivityLine';

const TABS = ['where', 'doing', 'gear', 'bag', 'state'] as const;
type Tab = (typeof TABS)[number];
const BAG_ITEMS = 3;

function Cell({ s, tab }: { s: HouseSlime; tab: Tab }) {
  const { t, lang } = useLocale();
  if (tab === 'doing') return <ActivityLine activity={s.activity} status={s.status} afk={s.afk} idle={s.afk && s.autoplay} />;
  if (tab === 'gear') return <>{s.gear.map((g) => `${t(`item.${g.typeKey}`)} ${durText(t, g.durability, g.durMax)}`).join(', ') || t('slimes.sum_nothing')}</>;
  if (tab === 'bag') {
    const top = s.bag.items.slice(0, BAG_ITEMS).map((i) => `${t(`item.${i.typeKey}`)} ×${i.quantity}`).join(', ');
    const more = s.bag.items.length > BAG_ITEMS ? ` ${t('slimes.sum_more', { n: s.bag.items.length - BAG_ITEMS })}` : '';
    return <>{t('slimes.sum_bag', { weight: s.bag.weight, weightMax: s.bag.weightMax, slots: s.bag.slots, slotsMax: s.bag.slotsMax })}{top && ` · ${top}${more}`}</>;
  }
  if (tab === 'state') {
    const mode = s.hold ? 'hold' : s.afk ? (s.autoplay ? 'afk_idle' : 'afk') : s.autoplay ? 'autoplay' : 'manual';
    return <>{t('slimes.sum_state', { mode: t(`slimes.sum_mode_${mode}`), fatigue: s.status.fatigue, hp: s.status.hp, hpMax: s.status.hpMax })}</>;
  }
  const territory = (lang === 'en' ? s.territory.en || s.territory.ru : s.territory.ru || s.territory.en) || '—';
  return <>{t('slimes.sum_where', { territory, terrain: t(`terrain.${s.terrain ?? 'field'}`), x: s.xy.x, y: s.xy.y })}</>;
}

/** «📊 Сводка» по слаймам рода (GDD §8.3) — вкладки те же, что у бота (summary-view.js). */
export function SlimeSummary({ slimes }: { slimes: HouseSlime[] }) {
  const { t } = useLocale();
  const [tab, setTab] = useState<Tab>('where');
  return (
    <details className="scenario">
      <summary>{t('slimes.btn_summary')}</summary>
      <div className="chips" role="group" aria-label={t('slimes.btn_summary')}>
        {TABS.map((x) => <button key={x} type="button" className={`btn small ${x === tab ? 'on' : ''}`} aria-pressed={x === tab} onClick={() => setTab(x)}>{t(`slimes.sum_tab_${x}`)}</button>)}
      </div>
      <ul className="items">{slimes.map((s) => <li key={s.id}><b>{s.emoji ? `${s.emoji} ` : ''}{s.name}</b> — <Cell s={s} tab={tab} /></li>)}</ul>
    </details>
  );
}
