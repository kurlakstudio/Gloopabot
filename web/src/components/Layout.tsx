import type { ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Me, type SlimeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { useHouseEvents } from '../lib/useHouseEvents';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { LangSwitch } from './LangSwitch';
import { SlimeHeader } from './SlimeHeader';

export function slimeLabel(s: { name: string; emoji: string | null }) {
  return s.emoji ? `${s.emoji} ${s.name}` : s.name;
}

/** Разделы сайта — нижнее меню бота: 🟢 🗺 🔨 🎒 🧠, 👪 Род, 💰 Торг, 🏳 Страна и ⚙️ Ещё (уведомления, лента, справочник). */
const TABS: { to: string; key: string; icon: string }[] = [
  { to: '/world', key: 'web.nav_world', icon: '🌍' },
  { to: '/', key: 'web.nav_slime', icon: '🟢' },
  { to: '/map', key: 'web.nav_map', icon: '🗺' },
  { to: '/work', key: 'web.nav_work', icon: '🔨' },
  { to: '/items', key: 'web.nav_items', icon: '🎒' },
  { to: '/afk', key: 'web.nav_afk', icon: '🧠' },
  { to: '/house', key: 'web.nav_house', icon: '👪' },
  { to: '/trade', key: 'web.nav_trade', icon: '💰' },
  { to: '/realm', key: 'web.nav_realm', icon: '🏳' },
  { to: '/more', key: 'web.nav_more', icon: '⚙️' }
];

/**
 * Каркас экрана игрока: шапка (род, язык, выход), вкладки разделов, слева — экран, справа —
 * слаймы рода (из read-модели 🟢). Живое обновление по SSE включено здесь.
 */
export function Layout({ me, children }: { me: Me; children: ReactNode }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const { slimeId, setSlimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const logout = useMutation({ mutationFn: () => api('/auth/logout', { method: 'POST' }), onSuccess: () => qc.resetQueries({ queryKey: ['me'] }) });
  useHouseEvents(true);
  const s = view.data?.slime;
  return (
    <main className="page">
      <header className="top">
        <div className="brand"><img src="/slime.png" alt="" /><h1>{t('web.title')}</h1><span className="live" title={t('web.live')}>●</span></div>
        <div className="who">
          <span>{me.house.name ?? t('web.nameless')}</span>
          <LangSwitch />
          <button type="button" className="btn small" onClick={() => logout.mutate()}>{t('web.logout')}</button>
        </div>
      </header>
      <nav className="tabs" aria-label={t('web.sections')}>
        {TABS.map((tab) => (
          <NavLink key={tab.to} to={tab.to} end={tab.to === '/'} className={({ isActive }) => `tab ${isActive ? 'on' : ''}`}>{tab.icon} {t(tab.key)}</NavLink>
        ))}
      </nav>
      <div className="layout">
        <section className="panel screen">
          {s && <SlimeHeader slime={s} tutorial={view.data?.tutorial ?? null} />}
          {children}
        </section>
        <aside className="panel">
          <h3>{t('web.slimes')}</h3>
          <ul className="slimes">
            {view.data?.slimes.map((x) => (
              <li key={x.id}>
                <button type="button" className={`row ${x.id === s?.id ? 'on' : ''}`} onClick={() => setSlimeId(x.id)}>
                  <span>{slimeLabel(x)}{x.afk ? ' 🧠' : ''}{x.state === 'dead' ? ' 💀' : ''}</span>
                  <span className="muted">❤️ {x.hp}/{x.hpMax}{x.id === view.data?.selectedSlimeId ? ` · ${t('web.selected')}` : ''}</span>
                </button>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </main>
  );
}
