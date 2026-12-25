import { describe, expect, it } from 'vitest';
import { diaryText } from './diary';
import { actionBody, buildingName } from './actions';
import { reserveText } from './items';
import { translate, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';

const t = (key: string, params?: Record<string, string | number | undefined>) => translate({ ru: ru as Dict }, 'ru', key, params);

describe('последние дела, названия построек, запасы', () => {
  it('строка дела: предметы, имена, список', () => {
    const base = { at: '2026-12-23T10:00:00Z', params: {}, keys: {}, names: {}, lists: {} };
    expect(diaryText(t, { ...base, key: 'diary.gather', params: { n: 3 }, keys: { item: 'item.berries' } })).toBe('добыл: 🫐 Ягоды ×3');
    expect(diaryText(t, { ...base, key: 'diary.trade', names: { with: 'Буль' } })).toBe('обменялся со слаймом Буль');
    expect(diaryText(t, { ...base, key: 'diary.banditry', keys: { kind: 'building.storage' }, lists: { list: [{ typeKey: 'berries', quantity: 2 }] } })).toContain('🫐 Ягоды ×2');
  });
  it('название постройки — только если есть', () => {
    expect(buildingName(t, 'hut', null)).toBe(t('building.hut'));
    expect(buildingName(t, 'hut', 'Норка')).toBe(`${t('building.hut')} «Норка»`);
  });
  it('запас — примерное число; кончился — без числа', () => {
    expect(reserveText(t, 'berries', 'low', { amount: 40, max: 120 })).toBe('🫐 Ягоды — мало, ≈40 из 120');
    expect(reserveText(t, 'berries', 'out_of_season', null)).toContain(t('world.level_out_of_season'));
  });
  it('тела действий: выселить и назвать', () => {
    expect(actionBody({ name: 'evict', id: 5, residentId: 9, residentName: 'Буль' }, 1)).toEqual({ slimeId: 1, id: 5, residentId: 9 });
    expect(actionBody({ name: 'building_name', id: 5, newName: 'Норка' }, 1)).toEqual({ slimeId: 1, id: 5, name: 'Норка' });
  });
});
