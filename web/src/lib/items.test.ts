import { bonusText, durText, filterCategories, sortItems } from './items';
import type { ItemCategory } from './api';
import { translate, type Dict, type Params } from './i18n';
import ru from '../../../src/locales/ru.json';

const t = (key: string, params?: Params) => translate({ ru: ru as Dict }, 'ru', key, params);
const it = (id: number, typeKey: string, category: ItemCategory, quality: number | null = null) => ({ id, typeKey, category, quality });

describe('вещи: порядок, фильтр, подписи — как у бота', () => {
  test('категория → название → качество', () => {
    const list = [it(1, 'stone', 'raw', 1), it(2, 'wood', 'raw', 1), it(3, 'wood', 'raw', 4), it(4, 'club', 'gear'), it(5, 'berries', 'food', 2)];
    expect(sortItems(t, 'ru', list).map((i) => i.id)).toEqual([5, 4, 3, 2, 1]);
  });
  test('фильтр — только у длинного списка', () => {
    const wood = Array.from({ length: 8 }, (_, i) => it(i, 'wood', 'raw'));
    expect(filterCategories(wood)).toEqual([]);
    expect(filterCategories([...wood, it(9, 'club', 'gear')])).toEqual(['gear', 'raw']);
  });
  test('прочность и бонус инструмента', () => {
    expect(durText(t, 36, 40)).toBe('36/40');
    expect(durText(t, 0, 40)).toBe('💔 сломано, не действует');
    expect(bonusText(t, { damage: {}, armor: 0, tool: 'mining', toolSlow: 2, gatherSpeed: {} })).toContain('без него время ×2');
    expect(bonusText(t, { damage: { melee: 3.75 }, armor: 0, tool: null, toolSlow: null, gatherSpeed: {} })).toContain('3,75');
  });
});
