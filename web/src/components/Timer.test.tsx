import { act, render, screen } from '@testing-library/react';
import { Timer } from './Timer';
import { countdown } from '../lib/time';

describe('Timer', () => {
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-12T10:00:00Z')); });
  afterEach(() => { vi.useRealTimers(); });

  test('тикает раз в секунду и зовёт onDone по нулю', () => {
    const onDone = vi.fn();
    render(<Timer endsAt="2026-12-12T10:00:03.000Z" onDone={onDone} />);
    expect(screen.getByTestId('timer')).toHaveTextContent('0:03');
    act(() => { vi.advanceTimersByTime(1000); });
    expect(screen.getByTestId('timer')).toHaveTextContent('0:02');
    act(() => { vi.advanceTimersByTime(2000); });
    expect(screen.getByTestId('timer')).toHaveTextContent('0:00');
    expect(onDone).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  test('countdown: часы — «ч:мм:сс», минуты — «м:сс», прошлое — 0:00', () => {
    const now = new Date('2026-12-12T10:00:00Z');
    expect(countdown('2026-12-12T11:05:09Z', now)).toBe('1:05:09');
    expect(countdown('2026-12-12T10:05:09Z', now)).toBe('5:09');
    expect(countdown('2026-12-12T09:00:00Z', now)).toBe('0:00');
  });
});
