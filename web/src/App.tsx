import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api, ApiError, type Me } from './lib/api';
import { LocaleProvider, useLocale } from './lib/locale';
import { SelectedSlimeProvider } from './lib/selectedSlime';
import { GuestPage } from './pages/GuestPage';
import { GamePage } from './pages/GamePage';

/** Адреса вкладок этапов 2–7 → окно игры. */
const LEGACY: [string, string | null][] = [
  ['/world', null], ['/map', 'path'], ['/work', 'work'], ['/items', 'items'], ['/afk', 'afk'],
  ['/house', 'house'], ['/trade', 'trade'], ['/realm', 'realm'], ['/more', 'more']
];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: (count, err) => !(err instanceof ApiError && err.status < 500) && count < 2, staleTime: 5000 } }
});

function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try { return await api<Me>('/me'); } catch (e) { if (e instanceof ApiError && e.status === 401) return null; throw e; }
    }
  });
}

function Shell() {
  const me = useMe();
  const { ready, t } = useLocale();
  if (me.isPending || !ready) return <main className="page"><p className="muted center">{t('web.loading')}</p></main>;
  if (!me.data) return <GuestPage />;
  return (
    <SelectedSlimeProvider>
      <Routes>
        {/* Игра v2: карта мира на весь экран, окна поверх (docs/tech/web-client-v2.md, этап B). */}
        <Route path="/" element={<GamePage me={me.data} />} />
        {/* Старые адреса вкладок — в окна. */}
        {LEGACY.map(([path, w]) => <Route key={path} path={path} element={<Navigate to={w ? `/?w=${w}` : '/'} replace />} />)}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SelectedSlimeProvider>
  );
}

function WithLocale() {
  const me = useMe();
  return <LocaleProvider serverLang={me.data?.lang}><Shell /></LocaleProvider>;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <WithLocale />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
