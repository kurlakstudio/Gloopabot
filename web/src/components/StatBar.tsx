/** Полоса состояния: подпись, число и заливка — цвет по виду. */
export function StatBar({ label, value, max, kind }: { label: string; value: number; max: number; kind: 'hp' | 'stamina' | 'fatigue' | 'food' }) {
  const share = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <div className={`stat stat-${kind}`}>
      <div className="stat-head"><span>{label}</span><span className="stat-num">{value}/{max}</span></div>
      <div className="stat-track"><div className="stat-fill" style={{ width: `${share * 100}%` }} /></div>
    </div>
  );
}
