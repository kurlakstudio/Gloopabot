import { useQuery } from '@tanstack/react-query';
import { api, type Config, type SlimeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';

// 🟢 Слайм: характер, подсказка про Старт в боте, «Стоп» занятому (шапка и слаймы рода — в Layout).
export function SlimePage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const action = useAction(slimeId);
  const s = view.data?.slime;
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  if (!s) return null;
  return (
    <>
      <p className="muted">{t('slime.temperament', { t: t(`temperament.${s.temperament ?? 'glutton'}`) })}</p>
      <p className="muted">{t('web.position', { x: s.xy.x, y: s.xy.y })}</p>
      <ActionButtons actions={view.data!.actions} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />
      {config.data?.botUsername && <p className="hint">{t('web.start_hint', { bot: config.data.botUsername })}</p>}
    </>
  );
}
