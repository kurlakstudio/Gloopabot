import { useEffect, useRef, type CSSProperties } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Config, type GuestBiome, type Me } from '../lib/api';
import { useLocale } from '../lib/locale';
import { LangSwitch } from '../components/LangSwitch';

/** Арт первого экрана гостя (web/public/login): широкий — компьютер, высокий — телефон. */
export const LOGIN_ART = { wide: '/login/slime-wide.jpg?v=1', tall: '/login/slime-tall.jpg?v=1' };
/** Светлячки над поляной: у каждого своя задержка и место (--m). */
const MOTES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9];

declare global {
  interface Window { onTelegramAuth?: (user: Record<string, unknown>) => void }
}

// Гость: заглушка с кнопкой «Войти с Telegram» (Login Widget). Карта биома и летопись — позже.
export function GuestPage() {
  const { t, lang } = useLocale();
  const qc = useQueryClient();
  const biome = useQuery({ queryKey: ['guest-biome', lang], queryFn: () => api<GuestBiome>(`/guest/biome?lang=${lang}`), staleTime: 600000 });
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const login = useMutation({
    mutationFn: (body: { path: string; data?: Record<string, unknown> }) => api<Me>(body.path, { method: 'POST', body: JSON.stringify(body.data ?? {}) }),
    onSuccess: (me) => { qc.setQueryData(['me'], me); }
  });
  const widgetRef = useRef<HTMLDivElement>(null);

  const botUsername = config.data?.botUsername;
  // Колбэк виджета живёт, пока открыта страница. Раньше он ставился в эффекте с зависимостью от login:
  // useMutation (React Query v5) отдаёт новый объект на каждый рендер, эффект перезапускался, cleanup
  // удалял window.onTelegramAuth, а повторная установка пропускалась (виджет уже вставлен) — после входа
  // в окне Telegram вызывать было нечего, вход молча не происходил.
  const mutateRef = useRef(login.mutate);
  mutateRef.current = login.mutate;
  useEffect(() => {
    window.onTelegramAuth = (user) => mutateRef.current({ path: '/auth/telegram', data: user });
    return () => { delete window.onTelegramAuth; };
  }, []);
  useEffect(() => {
    const host = widgetRef.current;
    if (!botUsername || !host || host.childElementCount) return;
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.async = true;
    script.dataset.telegramLogin = botUsername;
    script.dataset.size = 'large';
    script.dataset.userpic = 'false';
    script.dataset.onauth = 'onTelegramAuth(user)';
    script.dataset.requestAccess = 'write';
    host.appendChild(script);
  }, [botUsername]);

  return (
    <main className="page guest">
      {/* Первый экран — сплеш-арт: слаймы по краям указывают на кнопку входа в центре. */}
      <div className="login-stage">
        <picture className="login-art" aria-hidden="true">
          <source media="(max-aspect-ratio: 4/5)" srcSet={LOGIN_ART.tall} />
          <img src={LOGIN_ART.wide} alt="" />
        </picture>
        <div className="login-glow" aria-hidden="true" />
        <div className="login-motes" aria-hidden="true">{MOTES.map((m) => <i key={m} style={{ '--m': m } as CSSProperties} />)}</div>
        <header className="top login-top">
          <div className="brand"><img src="/slime.png" alt="" /><h1>{t('web.title')}</h1></div>
          <LangSwitch />
        </header>
        <div className="login-center">
          <span className="login-guide left" aria-hidden="true"><b /><b /><b /></span>
          <section className="panel login-card">
            <h2>{t('web.guest_title')}</h2>
            <p className="tagline">{t('web.tagline')}</p>
            <p>{t('web.guest_text')}</p>
            <div className="tg-ring"><div ref={widgetRef} className="tg-widget" /></div>
            <p className="hint">{t('web.login_hint')}</p>
            {config.data?.devLogin && (
              <button type="button" className="btn" onClick={() => login.mutate({ path: '/auth/dev' })} disabled={login.isPending}>{t('web.login_dev')}</button>
            )}
            {login.isError && <p className="err">{t('web.error', { code: (login.error as Error).message })}</p>}
          </section>
          <span className="login-guide right" aria-hidden="true"><b /><b /><b /></span>
        </div>
      </div>
      {/* Гостю — карта мира (биома) со странами (GDD §1.5): лендинг для новых игроков. */}
      <section className="panel guest-map">
        <h2>{t('map.biome_title', { biome: (lang === 'en' ? biome.data?.biome.en || biome.data?.biome.ru : biome.data?.biome.ru || biome.data?.biome.en) || '…' })}</h2>
        <img className="biome-img" src={`/api/guest/biome/image?lang=${lang}`} alt="" />
        {biome.data && biome.data.realms.length > 0 && (
          <p className="hint">{t('web.guest_realms')} {biome.data.realms.map((r) => <span key={r.rulerId} className="realm" style={{ borderColor: r.color }}>{r.name}{r.house ? ` — ${r.house}` : ''}</span>)}</p>
        )}
      </section>
    </main>
  );
}
