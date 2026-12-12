import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, type Config, type Me } from '../lib/api';
import { useLocale } from '../lib/locale';
import { LangSwitch } from '../components/LangSwitch';

declare global {
  interface Window { onTelegramAuth?: (user: Record<string, unknown>) => void }
}

// Гость: заглушка с кнопкой «Войти с Telegram» (Login Widget). Карта биома и летопись — позже.
export function GuestPage() {
  const { t } = useLocale();
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const login = useMutation({
    mutationFn: (body: { path: string; data?: Record<string, unknown> }) => api<Me>(body.path, { method: 'POST', body: JSON.stringify(body.data ?? {}) }),
    onSuccess: (me) => { qc.setQueryData(['me'], me); }
  });
  const widgetRef = useRef<HTMLDivElement>(null);

  const botUsername = config.data?.botUsername;
  useEffect(() => {
    const host = widgetRef.current;
    if (!botUsername || !host || host.childElementCount) return;
    window.onTelegramAuth = (user) => login.mutate({ path: '/auth/telegram', data: user });
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.async = true;
    script.dataset.telegramLogin = botUsername;
    script.dataset.size = 'large';
    script.dataset.userpic = 'false';
    script.dataset.onauth = 'onTelegramAuth(user)';
    script.dataset.requestAccess = 'write';
    host.appendChild(script);
    return () => { delete window.onTelegramAuth; };
  }, [botUsername, login]);

  return (
    <main className="page guest">
      <header className="top">
        <div className="brand"><img src="/slime.png" alt="" /><h1>{t('web.title')}</h1></div>
        <LangSwitch />
      </header>
      <section className="panel">
        <h2>{t('web.guest_title')}</h2>
        <p className="tagline">{t('web.tagline')}</p>
        <p>{t('web.guest_text')}</p>
        <div ref={widgetRef} className="tg-widget" />
        <p className="hint">{t('web.login_hint')}</p>
        {config.data?.devLogin && (
          <button type="button" className="btn" onClick={() => login.mutate({ path: '/auth/dev' })} disabled={login.isPending}>{t('web.login_dev')}</button>
        )}
        {login.isError && <p className="err">{t('web.error', { code: (login.error as Error).message })}</p>}
      </section>
    </main>
  );
}
