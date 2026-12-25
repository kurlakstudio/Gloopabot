import { useLocale } from '../lib/locale';

export interface PickRow { id: number; name: string; emoji: string | null; disabled?: boolean; note?: string }

/** Выбор нескольких слаймов рода: отметки, «выбрать всех / снять», у недоступных — причина. */
export function SlimePicker({ rows, picked, onChange }: { rows: PickRow[]; picked: number[]; onChange: (ids: number[]) => void }) {
  const { t } = useLocale();
  const able = rows.filter((r) => !r.disabled).map((r) => r.id);
  const all = able.length > 0 && able.every((id) => picked.includes(id));
  return (
    <>
      <ul className="items">
        {rows.map((r) => (
          <li key={r.id}>
            <label>
              <input type="checkbox" checked={picked.includes(r.id)} disabled={r.disabled}
                onChange={(e) => onChange(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />{' '}
              {r.emoji ? `${r.emoji} ` : ''}{r.name}
            </label>
            {r.note && <span className="muted"> — {r.note}</span>}
          </li>
        ))}
      </ul>
      {able.length > 1 && <button type="button" className="btn small" onClick={() => onChange(all ? [] : able)}>{t(all ? 'afk.btn_pick_none' : 'afk.btn_pick_all')}</button>}
    </>
  );
}
