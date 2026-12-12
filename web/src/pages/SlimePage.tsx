import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Config, type Me, type SlimeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { useHouseEvents } from '../lib/useHouseEvents';
import { StatBar } from '../components/StatBar';
import { ActivityLine } from '../components/ActivityLine';
import { LangSwitch } from '../components/LangSwitch';

function slimeLabel(s: { name: string; emoji: string | null }) {
  return s.emoji ? `${s.emoji} ${s.name}` : s.name;
}

// Первый экран сайта: 🟢 Слайм из read-модели /api/slime (числа и ключи), живое обновление по SSE.
export function SlimePage({ me }: { me: Me }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [slimeId, setSlimeId] = useState<number | null>(null);
  const view = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(slimeId ? `/slime/${slimeId}` : '/slime') });
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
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

      <div className="layout">
        <section className="panel slime-card">
          {view.isPending && <p>{t('web.loading')}</p>}
          {view.isError && <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>}
          {s && (
            <>
              <h2 className="slime-name"><img src="/slime.png" alt="" />{slimeLabel(s)}{s.state === 'dead' && ' 💀'}</h2>
              <div className="stats">
                <StatBar kind="hp" label={t('web.hp')} value={s.status.hp} max={s.status.hpMax} />
                <StatBar kind="stamina" label={t('web.stamina')} value={s.status.stamina} max={s.status.staminaMax} />
                <StatBar kind="fatigue" label={t('web.fatigue')} value={s.status.fatigue} max={s.status.fatigueMax} />
                <StatBar kind="food" label={t('web.food')} value={s.status.food} max={s.status.foodMax} />
              </div>
              <h3>{t('web.activity')}</h3>
              <ActivityLine activity={s.activity} status={s.status} afk={s.afk} />
              <p className="muted">{t('slime.temperament', { t: t(`temperament.${s.temperament ?? 'glutton'}`) })}</p>
            </>
          )}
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
          {config.data?.botUsername && <p className="hint">{t('web.start_hint', { bot: config.data.botUsername })}</p>}
        </aside>
      </div>
    </main>
  );
}
