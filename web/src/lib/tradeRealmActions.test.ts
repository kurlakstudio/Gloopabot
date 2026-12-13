import { actionBody, actionErrorText, actionKey, actionLabel } from './actions';
import type { Action } from './api';
import { translate, stripTags, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';

// Этап 6: подписи, тела и ошибки действий торга и страны — настоящая локаль бота.
const t = (key: string, params?: Record<string, string | number | undefined>) => stripTags(translate({ ru: ru as Dict }, 'ru', key, params));

describe('действия торга и страны', () => {
  test('подписи — кнопки бота: купить, ставка и выкуп, обмен, квест, присяга, налог, ход в бою', () => {
    expect(actionLabel(t, { name: 'market_buy', lotId: 1, typeKey: 'wood', quality: 3, price: 2, coin: 'coin_copper', max: 4 })).toBe('🛒 🪵 Древесина 🔵 ×4 — 8');
    expect(actionLabel(t, { name: 'market_buy', lotId: 1, typeKey: 'wood', quality: 3, price: 2, coin: 'coin_copper', max: 4, quantity: 1 })).toBe('🛒 🪵 Древесина 🔵 ×1 — 2');
    expect(actionLabel(t, { name: 'auction_bid', lotId: 1, minBid: 8, buyoutDays: 20, days: 20 })).toBe('💰 Выкупить за 20 дн.');
    expect(actionLabel(t, { name: 'auction_bid', lotId: 1, minBid: 8, buyoutDays: 20 })).toBe('Ставка 8 дн.');
    expect(actionLabel(t, { name: 'trade_open', targetId: 3, targetName: 'Сосед' })).toBe('🤝 Обмен: Сосед');
    expect(actionLabel(t, { name: 'trade_put_inspiration', tradeId: 1, typeKey: 'inspiration_1d', quantity: 2 })).toBe('✨ 1 день (в запасе ×2)');
    expect(actionLabel(t, { name: 'quest_take', id: 7 })).toBe('✋ Взять №7');
    expect(actionLabel(t, { name: 'realm_propose', kind: 'oath' })).toBe('🤝 Присягнуть роду');
    expect(actionLabel(t, { name: 'realm_tax', houseId: 2, houseName: 'Соседи', rate: 10 })).toBe('Налог «Соседи»: 10 %');
    expect(actionLabel(t, { name: 'realm_release', houseId: 2, houseName: null })).toBe('🚪 Отпустить «безфамильный»');
    expect(actionLabel(t, { name: 'pvp_turn', action: 'melee' })).toBe('💥 Натиск');
    expect(actionLabel(t, { name: 'pvp_attack', targetId: 1, targetName: 'Враг', outlaw: true })).toBe('☠️ ⚔️ Враг');
    expect(actionLabel(t, { name: 'banditry', buildingId: 1, kind: 'storage' })).toBe('🗡 Разграбить: Склад рода');
  });

  test('тела запросов: лот с количеством, выставить, ставка днями, квест с целью, присяга с именем, ход', () => {
    expect(actionBody({ name: 'market_buy', lotId: 5, typeKey: 'wood', quality: 3, price: 2, coin: 'coin_copper', max: 4, quantity: null }, 9)).toEqual({ slimeId: 9, lotId: 5, quantity: null });
    expect(actionBody({ name: 'market_list', itemId: 1, quantity: 2, coin: 'coin_copper', price: 5 }, null)).toEqual({ itemId: 1, quantity: 2, coin: 'coin_copper', price: 5 });
    expect(actionBody({ name: 'auction_bid', lotId: 5, minBid: 8, buyoutDays: null }, null)).toEqual({ lotId: 5, days: 8 });
    expect(actionBody({ name: 'auction_list', kind: 'slime', id: 3, startDays: 7, days: 3 }, null)).toEqual({ kind: 'slime', id: 3, startDays: 7, buyoutMul: 0, days: 3 });
    expect(actionBody({ name: 'quest_post', template: 'gather', target: 'berries', n: 5, coin: 'coin_copper', amount: 2, days: 1, repeats: 1 }, null)).toMatchObject({ template: 'gather', target: 'berries', n: 5, amount: 2 });
    expect(actionBody({ name: 'realm_propose', kind: 'invite', house: 'Соседи' }, null)).toEqual({ kind: 'invite', house: 'Соседи' });
    expect(actionBody({ name: 'realm_respond', id: 4, kind: 'oath' }, null)).toEqual({ id: 4, accept: true });
    expect(actionBody({ name: 'war_call', id: 4, join: false }, null)).toEqual({ id: 4, join: false });
    expect(actionBody({ name: 'pvp_turn', action: 'flee' }, null)).toEqual({ action: 'flee' });
  });

  test('ключи различают лоты, ответы и ходы', () => {
    const keys = ([
      { name: 'market_buy', lotId: 1, typeKey: 'wood', quality: 3, price: 2, coin: 'c', max: 4 }, { name: 'market_take', lotId: 1, typeKey: 'wood', quality: 3, expired: false },
      { name: 'realm_respond', id: 1, kind: 'oath', accept: true }, { name: 'realm_respond', id: 1, kind: 'oath', accept: false },
      { name: 'pvp_turn', action: 'melee' }, { name: 'pvp_turn', action: 'block' }
    ] as Action[]).map(actionKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('ошибки — ключами сервера: рынок, аукцион, квест, отряд, ПК', () => {
    expect(actionErrorText(t, 'no_coins', { key: 'market.error_no_coins', amount: 5, coin: 'coin_copper' })).toContain('5');
    expect(actionErrorText(t, 'low_bid', { key: 'auction.error_low_bid', min: 9 })).toContain('9');
    expect(actionErrorText(t, 'limit', { key: 'quest.error_limit', max: 3 })).toContain('3');
    expect(actionErrorText(t, 'full', { key: 'party.error_full', max: 5 })).toContain('5');
    expect(actionErrorText(t, 'starter_zone', { key: 'pvp.error_starter_zone' })).toBe(t('pvp.error_starter_zone'));
  });
});
