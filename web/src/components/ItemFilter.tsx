import { useState } from 'react';
import type { ItemCategory } from '../lib/api';
import { filterCategories, sortItems } from '../lib/items';
import { useLocale } from '../lib/locale';

interface Entry { id: number; typeKey: string; quality: number | null; category: ItemCategory }

/** Список в едином порядке и ряд кнопок категорий (GDD §3.13.2): bar — кнопки, shown — что показать. */
export function useItemFilter<I extends Entry>(list: I[]) {
  const { t, lang } = useLocale();
  const [picked, setPicked] = useState<ItemCategory | null>(null);
  const cats = filterCategories(list);
  const cat = picked && cats.includes(picked) ? picked : null;
  const shown = sortItems(t, lang, list).filter((it) => !cat || it.category === cat);
  const bar = cats.length > 0 && (
    <div className="chips" role="group" aria-label={t('web.filter_label')}>
      {[null, ...cats].map((c) => (
        <button key={c ?? 'all'} type="button" className={`btn small ${c === cat ? 'on' : ''}`} aria-pressed={c === cat} onClick={() => setPicked(c)}>{t(`inventory.cat_${c ?? 'all'}`)}</button>
      ))}
    </div>
  );
  return { shown, bar };
}
