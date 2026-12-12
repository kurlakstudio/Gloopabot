/** Остаток до iso «м:сс» или «ч:мм:сс» (как clockText в боте); прошло — «0:00». */
export function countdown(iso: string, now: Date = new Date()): string {
  const total = Math.max(0, Math.round((new Date(iso).getTime() - now.getTime()) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}
