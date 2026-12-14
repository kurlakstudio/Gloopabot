import { useState } from 'react';

// Значок интерфейса из набора docs/art/ui-assets.md: /ui/<группа>/<ключ>.png (web/public/ui). Нет
// файла — эмодзи (ассеты добавляются по одному, интерфейс без них не ломается).

/** Адреса, которых нет: второй раз не просим (меньше 404 в консоли). */
const missing = new Set<string>();

export function uiSrc(group: string, key: string): string {
  return `/ui/${group}/${key}.png`;
}

export function UiIcon({ group, name, emoji, size = 24, className = '' }: { group: string; name: string; emoji: string; size?: number; className?: string }) {
  const src = uiSrc(group, name);
  const [failed, setFailed] = useState(() => missing.has(src));
  if (failed) return <span className={`ui-emoji ${className}`} style={{ fontSize: Math.round(size * 0.85) }} aria-hidden="true">{emoji}</span>;
  return (
    <img className={`ui-icon ${className}`} src={src} width={size} height={size} alt="" aria-hidden="true" draggable={false}
      onError={() => { missing.add(src); setFailed(true); }} />
  );
}
