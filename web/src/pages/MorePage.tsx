import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LangSwitch } from '../components/LangSwitch';
import { api, type Action, type FeedView, type GuideView, type ProfileView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionErrorText, actionLabel } from '../lib/actions';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Html } from '../components/Html';

type Act = ReturnType<typeof useAction>;

/** «+3» / «−5:30» — как tzText у бота. */
export function tzText(offsetMin: number): string {
  const sign = offsetMin < 0 ? '−' : '+';
  const abs = Math.abs(offsetMin);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return `${sign}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

// ⚙️ Ещё (этап 7): сводка по запросу и настройки уведомлений (GDD §8.1), режим для незрячих (§8.4),
// лента уведомлений — те же сообщения, что в Telegram, справочник (§8.5).
export function MorePage() {
  const { t, lang } = useLocale();
  const { slimeId } = useSelectedSlime();
  const profile = useQuery({ queryKey: ['profile', slimeId], queryFn: () => api<ProfileView>(screenPath('profile', slimeId)) });
  const action = useAction(slimeId);
  const qc = useQueryClient();
  const logout = useMutation({ mutationFn: () => api('/auth/logout', { method: 'POST' }), onSuccess: () => qc.resetQueries({ queryKey: ['me'] }) });
  if (profile.isPending) return <p>{t('web.loading')}</p>;
  if (profile.isError) return <p className="err">{t('web.error', { code: (profile.error as Error).message })}</p>;
  const p = profile.data!;
  const digestText = action.last?.name === 'digest_now' && action.result ? ((action.result as { text: string | null }).text ?? '') : null;
  return (
    <>
      <div className="more-account"><LangSwitch /><button type="button" className="btn small" onClick={() => logout.mutate()}>{t('web.logout')}</button></div>
      <h3>{t('notify.btn_digest')}</h3>
      <ActionButtons actions={p.actions} only={['digest_now']} onAct={action.act} pendingKey={action.pendingKey} emptyKey="web.more_digest_locked" />
      {digestText !== null && <div className="scenario">{digestText ? <Html text={digestText} /> : <p className="muted">{t('notify.nothing')}</p>}</div>}

      <h3>{t('notify.btn_settings')}</h3>
      {p.notify ? <NotifyBlock p={p} action={action} /> : <p className="tutorial">{t('web.more_notify_locked')}</p>}

      <h3>{t('web.more_a11y')}</h3>
      <Html text={t(p.accessible ? 'a11y.setting_on' : 'a11y.setting_off')} />
      <ActionButtons actions={p.actions} only={['accessible']} onAct={action.act} pendingKey={action.pendingKey} />
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}

      <h3>{t('web.more_feed')}</h3>
      <FeedBlock lang={lang} />

      <h3>{t('guide.btn_open')}</h3>
      <GuideBlock lang={lang} />
    </>
  );
}

/** Настройки уведомлений: частота сводок, категории, тихие часы с часами начала и конца, часовой пояс. */
function NotifyBlock({ p, action }: { p: ProfileView; action: Act }) {
  const { t } = useLocale();
  const n = p.notify!;
  const busy = action.pendingKey != null;
  const freq = p.actions.filter((a): a is Extract<Action, { name: 'notify_freq' }> => a.name === 'notify_freq');
  const cats = p.actions.filter((a): a is Extract<Action, { name: 'notify_category' }> => a.name === 'notify_category');
  const dnd = p.actions.find((a): a is Extract<Action, { name: 'notify_dnd' }> => a.name === 'notify_dnd');
  const hours = p.actions.find((a): a is Extract<Action, { name: 'notify_dnd_hours' }> => a.name === 'notify_dnd_hours');
  const tz = p.actions.filter((a): a is Extract<Action, { name: 'notify_tz' }> => a.name === 'notify_tz');
  const hour = (h: number) => (h + 24) % 24;
  return (
    <div className="scenario">
      <Html text={t('notify.title', { time: n.localTime, tz: tzText(n.tzOffset) })} />
      <div className="action-grid">{tz.map((a) => <button key={a.offset} type="button" className="btn small" disabled={busy} onClick={() => action.act(a)}>{actionLabel(t, a)}</button>)}</div>
      <p>{t('notify.freq', { value: t(`notify.freq_${n.digestPerDay}`) })}</p>
      <div className="action-grid">{freq.map((a) => <button key={a.n} type="button" className="btn small" disabled={busy} onClick={() => action.act(a)}>{actionLabel(t, a)}</button>)}</div>
      <p>{t('notify.cats')}</p>
      <div className="action-grid">{cats.map((a) => <button key={a.category} type="button" className={`btn small ${a.on ? 'off' : 'on'}`} disabled={busy} onClick={() => action.act(a)}>{actionLabel(t, a)}</button>)}</div>
      <p>{n.dnd.enabled ? t('notify.dnd_on', { start: n.dnd.start, end: n.dnd.end }) : t('notify.dnd_off')}</p>
      <div className="action-grid">
        {dnd && <button type="button" className="btn small" disabled={busy} onClick={() => action.act(dnd)}>{actionLabel(t, dnd)}</button>}
        {hours && (
          <>
            <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...hours, start: hour(hours.start - 1) })}>◀ {t('notify.btn_dnd_start', { hour: hours.start })}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...hours, start: hour(hours.start + 1) })}>{t('notify.btn_dnd_start', { hour: hours.start })} ▶</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...hours, end: hour(hours.end - 1) })}>◀ {t('notify.btn_dnd_end', { hour: hours.end })}</button>
            <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...hours, end: hour(hours.end + 1) })}>{t('notify.btn_dnd_end', { hour: hours.end })} ▶</button>
          </>
        )}
      </div>
      <Html className="hint" text={t('notify.hint')} />
    </div>
  );
}

/** Лента: последние уведомления игрока из очереди бота, свежие сверху; обновляется по SSE. */
function FeedBlock({ lang }: { lang: 'ru' | 'en' }) {
  const { t } = useLocale();
  const [limit, setLimit] = useState(20);
  const feed = useQuery({ queryKey: ['feed', lang, limit], queryFn: () => api<FeedView>(`/feed?lang=${lang}&limit=${limit}`) });
  if (feed.isPending) return <p>{t('web.loading')}</p>;
  if (feed.isError) return <p className="err">{t('web.error', { code: (feed.error as Error).message })}</p>;
  const list = feed.data!.messages;
  if (!list.length) return <p className="muted">{t('web.more_feed_empty')}</p>;
  return (
    <>
      <ul className="feed">
        {list.map((m) => (
          <li key={m.id} className={`feed-item ${m.status}`}>
            <div className="feed-head muted">
              <span>{new Date(m.at).toLocaleString(lang)}</span>
              <span>{m.status === 'skipped' ? t('web.more_feed_skipped') : m.status === 'pending' ? t('web.more_feed_pending') : ''}</span>
            </div>
            <Html text={m.text} />
          </li>
        ))}
      </ul>
      {list.length >= limit && <button type="button" className="btn small" onClick={() => setLimit((v) => v + 20)}>{t('web.more_feed_more')}</button>}
    </>
  );
}

/** Справочник (GDD §8.5): разделы бота как раскрывающиеся блоки; текст с числами собран сервером. */
function GuideBlock({ lang }: { lang: 'ru' | 'en' }) {
  const { t } = useLocale();
  const guide = useQuery({ queryKey: ['guide', lang], queryFn: () => api<GuideView>(`/guide?lang=${lang}`), staleTime: Infinity });
  if (guide.isPending) return <p>{t('web.loading')}</p>;
  if (guide.isError) return <p className="err">{t('web.error', { code: (guide.error as Error).message })}</p>;
  return (
    <>
      <Html className="muted" text={t('guide.intro')} />
      {guide.data!.sections.map((s) => (
        <details key={s.key} className="scenario">
          <summary>{s.title}</summary>
          <Html text={s.text} />
        </details>
      ))}
    </>
  );
}
