import { act, render } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GuestPage } from './GuestPage';

// Баг 2026-12-14: окно «Войти с Telegram» закрывалось, а входа не было. Колбэк виджета удалялся при
// повторном рендере (новый объект useMutation → cleanup эффекта), виджету после входа нечего было вызвать.
vi.mock('../lib/locale', () => ({ useLocale: () => ({ t: (k: string) => k, lang: 'ru', setLang: () => {}, ready: true }) }));

describe('GuestPage: вход через виджет Telegram', () => {
  test('колбэк onTelegramAuth жив после загрузки и повторных рендеров и шлёт данные на /api/auth/telegram', async () => {
    const calls: { url: string; body?: string }[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body as string | undefined });
      if (url.startsWith('/api/config')) return { ok: true, json: async () => ({ botUsername: 'Gloopabot', devLogin: false, localeVersion: 'x' }) };
      if (url.startsWith('/api/auth/telegram')) return { ok: true, json: async () => ({ user: { id: 1 } }) };
      return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };   // карта биома гостю в этом тесте не нужна
    }));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(<QueryClientProvider client={qc}><GuestPage /></QueryClientProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    rerender(<QueryClientProvider client={qc}><GuestPage /></QueryClientProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(typeof window.onTelegramAuth).toBe('function');
    await act(async () => { window.onTelegramAuth!({ id: 1, first_name: 'M', auth_date: 1, hash: 'h' }); await new Promise((r) => setTimeout(r, 10)); });
    const auth = calls.find((c) => c.url.startsWith('/api/auth/telegram'));
    expect(auth && JSON.parse(auth.body!)).toMatchObject({ id: 1, hash: 'h' });
    vi.unstubAllGlobals();
  });
});

describe('GuestPage: первый экран — сплеш-арт входа', () => {
  test('широкий и высокий арт, кнопка Telegram в пульсирующем кольце, направляющие с двух сторон', () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({ error: 'not_found' }) })));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(<QueryClientProvider client={qc}><GuestPage /></QueryClientProvider>);
    expect(container.querySelector('.login-art img')?.getAttribute('src')).toMatch(/^\/login\/slime-wide\.jpg/);
    expect(container.querySelector('.login-art source')?.getAttribute('srcset')).toMatch(/^\/login\/slime-tall\.jpg/);
    expect(container.querySelector('.tg-ring .tg-widget')).not.toBeNull();
    expect(container.querySelectorAll('.login-guide')).toHaveLength(2);
    vi.unstubAllGlobals();
  });
});
