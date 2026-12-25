import { registerRecipeOutputs, stepText } from './afkText';
import { translate, stripTags, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';

// Текст шага сценария — та же русская локаль, что у бота (stepText в afk-view.js).
const t = (key: string, params?: Record<string, string | number | undefined>) => stripTags(translate({ ru: ru as Dict }, 'ru', key, params));

describe('stepText', () => {
  test('идти, добывать, готовить, охотиться, склад, рынок — как в боте', () => {
    registerRecipeOutputs([{ key: 'flatbread', output: 'flatbread' }]);
    expect(stepText(t, 'ru', { type: 'go', target: { kind: 'starter' }, skill: null, locked: false })).toBe('🚶 Идти: центр стартовой зоны');
    expect(stepText(t, 'ru', { type: 'go', target: { kind: 'building', id: 3 }, skill: null, locked: false, targetInfo: { buildingKind: 'hut', xy: { x: 2, y: 5 } } })).toBe('🚶 Идти: 🏠 Шалаш (2, 5)');
    expect(stepText(t, 'ru', { type: 'go', target: { kind: 'waypoint', id: 1 }, skill: null, locked: false, targetInfo: { name: 'Дом', xy: { x: 1, y: 1 } } })).toBe('🚶 Идти: 📍 Дом (1, 1)');
    expect(stepText(t, 'ru', { type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 }, skill: 'foraging', locked: false })).toBe('🧺 Добывать: 🫐 Ягоды — пока в инвентаре меньше 20');
    expect(stepText(t, 'ru', { type: 'craft', recipe: 'flatbread', until: { kind: 'materials' }, skill: 'cooking', locked: false })).toBe('🍳 Готовить: 🫓 Лепёшка — пока хватает материалов');
    expect(stepText(t, 'ru', { type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'melee', skill: 'hunting', locked: true })).toBe('🏹 Охотиться — 3 побед · всегда натиск');
    expect(stepText(t, 'ru', { type: 'eat_store', food: 'any', minQuality: 1, slots: 3, skill: null, locked: false })).toBe('🍲 Поесть со склада: любая еда, занять слотов — 3');
    expect(stepText(t, 'ru', { type: 'eat_store', food: 'flatbread', minQuality: 2, slots: 1, skill: null, locked: false })).toBe('🍲 Поесть со склада: 🫓 Лепёшка, не хуже 🟢');
    expect(stepText(t, 'ru', { type: 'store', resource: 'all', skill: null, locked: false })).toBe('📦 На склад: всё, кроме еды');
    expect(stepText(t, 'ru', { type: 'sell', resource: 'berries', n: 10, coin: 'coin_copper', price: 2, skill: 'trading', locked: false })).toBe('🏪 На рынок: 🫐 Ягоды ×10 по 2 × 🪙 Медная монета');
    expect(stepText(t, 'ru', { type: 'city', role: 'guard', skill: 'guarding', locked: false })).toBe('🛡 Стеречь в ратуше — 1 раз');
  });
});
