import { act, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toasts } from '../pages/GamePage';

// Этап C: всплывают только новые сообщения ленты — бывшие при открытии сайта молчат.
vi.mock('../lib/locale', () => ({ useLocale: () => ({ t: (k: string) => k, lang: 'ru', setLang: () => {}, ready: true }) }));

const feed = (messages: { id: number; kind?: string; text: string }[]) => ({ lang: 'ru', messages: messages.map((m) => ({ kind: 'text', status: 'sent', at: '2026-01-01T00:00:00Z', slimeId: null, ...m })) });

describe('Toasts', () => {
  test('первая выборка — без тостов; новое сообщение — тост с разметкой; клик — открыть ленту', async () => {
    let body = feed([{ id: 5, text: 'старое' }]);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => body })));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onOpen = vi.fn();
    render(<QueryClientProvider client={qc}><Toasts onOpen={onOpen} lang="ru" /></QueryClientProvider>);
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.queryByText('старое')).toBeNull();

    body = feed([{ id: 7, text: '🏆 <b>Буль</b> победил' }, { id: 6, kind: 'digest', text: 'Сводка\nдлинная' }, { id: 5, text: 'старое' }]);
    await act(async () => { await qc.invalidateQueries({ queryKey: ['feed'] }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByText('Буль').tagName).toBe('B');
    expect(screen.getByText('Сводка')).toBeInTheDocument();
    expect(screen.queryByText('длинная')).toBeNull(); // сводка — первой строкой
    expect(screen.queryByText('старое')).toBeNull();
    fireEvent.click(screen.getByText('Сводка'));
    expect(onOpen).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
