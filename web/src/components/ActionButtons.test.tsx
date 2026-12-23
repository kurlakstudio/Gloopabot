import { fireEvent, render, screen } from '@testing-library/react';
import { ActionButtons } from './ActionButtons';
import { ApiError, type Action } from '../lib/api';
import { actionBody, actionErrorText, actionLabel } from '../lib/actions';
import { translate, stripTags, type Dict } from '../lib/i18n';
import ru from '../../../src/locales/ru.json';

// Подписи и ошибки — настоящая русская локаль бота: кнопки сайта совпадают с кнопками Telegram.
const t = (key: string, params?: Record<string, string | number | undefined>) => stripTags(translate({ ru: ru as Dict }, 'ru', key, params));
vi.mock('../lib/locale', () => ({ useLocale: () => ({ t, lang: 'ru', setLang: () => {}, ready: true }) }));

const actions: Action[] = [
  { name: 'stop' },
  { name: 'gather', resource: 'berries', minutes: 2, chance: 70, inSeason: false, depleted: false },
  { name: 'sleep', shelter: true, kind: 'hut', hasShelter: true },
  { name: 'eat', itemId: 7, typeKey: 'berries', quality: 3 },
  { name: 'repair', itemId: 9, typeKey: 'club', material: 'wood', cost: 2 },
  { name: 'craft', recipe: 'club', output: 'club', quantity: 1, minutes: 10 }
];

describe('ActionButtons', () => {
  test('подписи как у бота; нажатие отдаёт действие; «только» фильтрует', () => {
    const onAct = vi.fn();
    render(<ActionButtons actions={actions} onAct={onAct} only={['gather', 'sleep', 'stop']} />);
    expect(screen.getByText('🫐 Ягоды · 2 мин · 70 % 🍂')).toBeInTheDocument();
    expect(screen.getByText('🛏 Поспать в убежище (Шалаш)')).toBeInTheDocument();
    expect(screen.queryByText(/Съесть/)).toBeNull();
    fireEvent.click(screen.getByText('⏹ Остановить'));
    expect(onAct).toHaveBeenCalledWith({ name: 'stop' });
  });

  test('ошибка сервиса — текст алерта бота; путь новичка — шаг; снаряжение — gear.cannot; пока идёт запрос — кнопки выключены', () => {
    const { rerender } = render(<ActionButtons actions={actions} onAct={() => {}} error={new ApiError(409, 'not_tired')} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Слайм бодр — спать не хочется.');
    rerender(<ActionButtons actions={actions} onAct={() => {}} error={new ApiError(409, 'too_early', { step: 'master', n: 4, total: 8 })} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Шаг 4 из 8');
    expect(actionErrorText(t, 'gear_cannot')).toBe('Сейчас нельзя.');
    expect(actionErrorText(t, 'toll_unpaid', { amount: 3, coin: 'coin_copper' })).toContain('3 ×');
    expect(actionErrorText(t, 'weird_code')).toContain('weird_code');
    rerender(<ActionButtons actions={actions} onAct={() => {}} pendingKey="gather:berries" />);
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
  });

  test('тело запроса — параметры действия и слайм; подписи еды, починки, ремесла', () => {
    expect(actionBody(actions[1], 5)).toEqual({ slimeId: 5, resource: 'berries' });
    expect(actionBody(actions[3], null)).toEqual({ itemId: 7 });
    expect(actionBody({ name: 'unequip', slot: 'hat', itemId: 1, typeKey: 'reed_hat' }, 2)).toEqual({ slimeId: 2, slot: 'hat' });
    expect(actionLabel(t, actions[3])).toBe('🍽 Съесть: 🫐 Ягоды 🔵');
    expect(actionLabel(t, actions[4])).toBe('🔧 Починить: 🏏 Дубина (🪵 Древесина ×2)');
    expect(actionLabel(t, actions[5])).toBe('Сделать: 🏏 Дубина');
  });
});
