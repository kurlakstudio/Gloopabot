import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';

// Какой слайм рода открыт на сайте: общий для экранов 🟢 Слайм, 🔨 Дела, 🎒 Вещи.
// null — выбранный в боте (сервер подставляет его сам).

interface SelectedSlime { slimeId: number | null; setSlimeId: (id: number | null) => void }

const Ctx = createContext<SelectedSlime | null>(null);

export function SelectedSlimeProvider({ children }: { children: ReactNode }) {
  const [slimeId, setSlimeId] = useState<number | null>(null);
  const value = useMemo(() => ({ slimeId, setSlimeId }), [slimeId]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelectedSlime(): SelectedSlime {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSelectedSlime вне SelectedSlimeProvider');
  return v;
}

/** Путь read-модели экрана для выбранного слайма: /slime, /slime/12, /work/12… */
export function screenPath(screen: 'slime' | 'work' | 'items' | 'map' | 'afk' | 'house' | 'trade' | 'realm' | 'profile', slimeId: number | null): string {
  return slimeId ? `/${screen}/${slimeId}` : `/${screen}`;
}
