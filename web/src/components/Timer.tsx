import { useEffect, useState } from 'react';
import { countdown } from '../lib/time';

/** Обратный отсчёт до endsAt, тикает раз в секунду на клиенте; onDone — когда дошло до нуля (один раз). */
export function Timer({ endsAt, onDone }: { endsAt: string; onDone?: () => void }) {
  const [text, setText] = useState(() => countdown(endsAt));
  useEffect(() => {
    let fired = false;
    const tick = () => {
      const now = new Date();
      setText(countdown(endsAt, now));
      if (!fired && new Date(endsAt).getTime() <= now.getTime()) { fired = true; onDone?.(); }
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [endsAt, onDone]);
  return <span className="timer" data-testid="timer">{text}</span>;
}
