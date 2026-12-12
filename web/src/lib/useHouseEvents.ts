import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SCREEN_KEYS } from './useAction';

// Живое обновление (GDD §13.8): SSE /api/events — события своего рода. По событию перечитываем
// read-модели. EventSource переподключается сам (retry: 3000 от сервера).
export function useHouseEvents(enabled: boolean) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return;
    const es = new EventSource('/api/events', { withCredentials: true });
    const refresh = () => { for (const key of SCREEN_KEYS) qc.invalidateQueries({ queryKey: key }); };
    es.addEventListener('house', refresh);
    // После обрыва и переподключения — тоже перечитать: события за время разрыва пропущены.
    es.addEventListener('hello', refresh);
    return () => es.close();
  }, [enabled, qc]);
}
