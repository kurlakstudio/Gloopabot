import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale } from '../lib/locale';
import type { Activity, Status } from '../lib/api';
import { Timer } from './Timer';

// Строка «что делает сейчас»: ключ строки и параметры даёт read-модель; таймер {{left}} / {{next}}
// тикает здесь. Когда таймер дошёл до нуля — перечитать слайма (воркер уже закончил занятие).
export function ActivityLine({ activity, status, afk, idle = false }: { activity: Activity | null; status: Status; afk: boolean; idle?: boolean }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const refetch = useCallback(() => { setTimeout(() => qc.invalidateQueries({ queryKey: ['slime'] }), 1500); }, [qc]);

  let text: React.ReactNode;
  if (!activity) {
    text = t(status.exhausted ? 'slime.exhausted' : 'slime.idle');
  } else {
    const params: Record<string, string | number> = {};
    for (const [k, v] of Object.entries(activity.params)) {
      if (v == null) continue;
      params[k] = typeof v === 'object' ? t(v.key) : v;
    }
    const timerAt = activity.type === 'move' ? activity.next_at : activity.ends_at;
    const marker = '\u0000';
    const line = t(activity.textKey, { ...params, left: marker, next: marker });
    const [before, after] = line.split(marker);
    text = after === undefined ? line : <>{before}{timerAt ? <Timer endsAt={timerAt} onDone={refetch} /> : '—'}{after}</>;
  }
  const body = afk ? <>{t('slime.afk_mark', { activity: '\u0000' }).split('\u0000')[0]}{text}</> : text;
  return <div className={`activity ${activity ? 'busy' : ''}`}>{body}{activity?.slow?.length ? <div className="muted">{t('gather.slow_doing', { why: activity.slow.map((k) => t(k)).join(', ') })}</div> : null}{idle ? <div className="muted">{t('slime.afk_idle_hint')}</div> : null}</div>;
}
