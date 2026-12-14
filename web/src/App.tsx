import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { api, ApiError, type Me } from './lib/api';
import { LocaleProvider, useLocale } from './lib/locale';
import { SelectedSlimeProvider } from './lib/selectedSlime';
import { GuestPage } from './pages/GuestPage';
import { SlimePage } from './pages/SlimePage';
import { WorkPage } from './pages/WorkPage';
import { MapPage } from './pages/MapPage';
import { ItemsPage } from './pages/ItemsPage';
import { AfkPage } from './pages/AfkPage';
import { HousePage } from './pages/HousePage';
import { TradePage } from './pages/TradePage';
import { RealmPage } from './pages/RealmPage';
import { MorePage } from './pages/MorePage';
import { WorldPage } from './pages/WorldPage';
import { Layout } from './components/Layout';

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
  // Разделы — как нижнее меню бота: 🟢 Слайм, 🗺 Карта, 🔨 Дела, 🎒 Вещи, 🧠 АФК.
  return (
    <SelectedSlimeProvider>
      <Routes>
        {/* Карта мира v2 — на весь экран, без вкладок (docs/tech/web-client-v2.md, этап A). */}
        <Route path="/world" element={<WorldPage />} />
        <Route path="*" element={
          <Layout me={me.data}>
            <Routes>
              <Route path="/" element={<SlimePage />} />
              <Route path="/map" element={<MapPage />} />
              <Route path="/work" element={<WorkPage />} />
              <Route path="/items" element={<ItemsPage />} />
              <Route path="/afk" element={<AfkPage />} />
              <Route path="/house" element={<HousePage />} />
              <Route path="/trade" element={<TradePage />} />
              <Route path="/realm" element={<RealmPage />} />
              <Route path="/more" element={<MorePage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Layout>
        } />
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
