import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { api, ApiError, type Me } from './lib/api';
import { LocaleProvider, useLocale } from './lib/locale';
import { GuestPage } from './pages/GuestPage';
import { SlimePage } from './pages/SlimePage';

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
  return (
    <LocaleProvider serverLang={me.data?.lang}>
      <Routes>
        <Route path="*" element={<Home me={me.data} pending={me.isPending} />} />
      </Routes>
    </LocaleProvider>
  );
}

function Home({ me, pending }: { me: Me | null | undefined; pending: boolean }) {
  const { ready, t } = useLocale();
  if (pending || !ready) return <main className="page"><p className="muted center">{t('web.loading')}</p></main>;
  return me ? <SlimePage me={me} /> : <GuestPage />;
}

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Shell />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
