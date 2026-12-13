'use strict';

// Read-модели торга и страны (GDD §6.1, §6.5, §7.1.1, §3.8, §3.12.4, §6.3; §13.8): действия по месту,
// занятости, владению и пути новичка. Без БД.

const { tradeActions } = require('../../src/views/tradeView');
const { realmActions } = require('../../src/views/realmView');
const { unlockedFor } = require('../../src/views/common');

const all = () => true;
const free = { id: 1, house_id: 10, state: 'alive', activity: null, q: 0, r: 0 };
const names = (list) => list.map((a) => a.name);

describe('tradeActions', () => {
  const market = {
    denied: false, own: true, commission: 5, limit: 10, account: [{ coin: 'coin_copper', amount: 3 }],
    lots: [{ id: 1, typeKey: 'wood', quality: 3, quantity: 4, price: 2, coin: 'coin_copper' }],
    mine: [{ id: 2, typeKey: 'berries', quality: 1, expired: true }], sell: { inventory: [{ id: 9 }] }
  };
  const auction = { lots: [{ id: 5, own: false, minBid: 8, buyoutDays: null, hasBids: false }, { id: 6, own: true, hasBids: false }, { id: 7, own: true, hasBids: true }], sellable: { territories: [{ id: 1 }], slimes: [] } };
  const trade = { current: null, nearby: [{ id: 3, name: 'Сосед' }], inventory: [], inspiration: [{ typeKey: 'inspiration_1d', quantity: 1 }] };
  const quests = { perTaker: 3, mine: [{ id: 20, boardId: 1, template: 'gather' }, { id: 21, boardId: 2, template: 'escort' }], board: { id: 1, denied: false, own: true, open: [{ id: 30 }], posted: [{ id: 31, status: 'open' }, { id: 32, status: 'taken' }], box: [{ typeKey: 'coin_copper', quantity: 2 }], fee: { coin: 'coin_copper', amount: 2 } } };

  test('рынок: купить чужие лоты, выручка, забрать свои, выставить, комиссия владельцу; закрытая земля — ничего', () => {
    const a = tradeActions(free, { market, auction: null, trade: null, quests: null }, all);
    expect(a).toEqual([
      { name: 'market_buy', lotId: 1, typeKey: 'wood', quality: 3, price: 2, coin: 'coin_copper', max: 4 }, { name: 'market_collect' },
      { name: 'market_take', lotId: 2, typeKey: 'berries', quality: 1, expired: true }, { name: 'market_list' }, { name: 'market_commission', pct: 5 }
    ]);
    expect(tradeActions(free, { market: { denied: true }, auction: null, trade: null, quests: null }, all)).toEqual([]);
    expect(names(tradeActions(free, { market: { ...market, own: false, mine: new Array(10).fill(market.mine[0]) }, auction: null, trade: null, quests: null }, all))).not.toContain('market_list');
  });

  test('аукцион: ставка на чужой, снять свой без ставок, выставить при наличии земли', () => {
    expect(tradeActions(free, { market: null, auction, trade: null, quests: null }, all)).toEqual([
      { name: 'auction_bid', lotId: 5, minBid: 8, buyoutDays: null }, { name: 'auction_cancel', lotId: 6 }, { name: 'auction_list' }
    ]);
  });

  test('обмен: без сделки — предложить соседу и на расстоянии; в сделке — положить, вдохновение, забрать, подтвердить, отменить', () => {
    expect(tradeActions(free, { market: null, auction: null, trade, quests: null }, all)).toEqual([{ name: 'trade_open', targetId: 3, targetName: 'Сосед' }, { name: 'trade_open_remote' }]);
    const current = { id: 4, status: 'open', remote: false, myOk: false, mine: [{ id: 50, typeKey: 'wood', quality: 3 }] };
    const inTrade = tradeActions(free, { market: null, auction: null, trade: { ...trade, current, inventory: [{ id: 9, typeKey: 'berries', quality: 1, quantity: 2 }] }, quests: null }, all);
    expect(inTrade).toEqual([
      { name: 'trade_put', tradeId: 4, itemId: 9, typeKey: 'berries', quality: 1, max: 2 }, { name: 'trade_put_inspiration', tradeId: 4, typeKey: 'inspiration_1d', quantity: 1 },
      { name: 'trade_take_back', tradeId: 4, itemId: 50, typeKey: 'wood', quality: 3 }, { name: 'trade_confirm', tradeId: 4 }, { name: 'trade_cancel', tradeId: 4 }
    ]);
    const remote = tradeActions(free, { market: null, auction: null, trade: { ...trade, current: { ...current, remote: true, myOk: true } }, quests: null }, all);
    expect(names(remote)).toEqual(['trade_put_inspiration', 'trade_take_back', 'trade_cancel']);
  });

  test('квесты: взять до лимита, сдать свои у этой доски и сопровождение где угодно, снять открытое, ящик, повесить, сбор владельцу', () => {
    const a = tradeActions(free, { market: null, auction: null, trade: null, quests }, all);
    expect(a).toEqual([
      { name: 'quest_take', id: 30 }, { name: 'quest_hand_in', id: 20 }, { name: 'quest_cancel', id: 31 }, { name: 'quest_pickup' }, { name: 'quest_post' },
      { name: 'quest_fee', coin: 'coin_copper', amount: 2 }, { name: 'quest_hand_in', id: 21 }
    ]);
    const away = tradeActions(free, { market: null, auction: null, trade: null, quests: { ...quests, board: null } }, all);
    expect(away).toEqual([{ name: 'quest_hand_in', id: 21 }]);
    const full = tradeActions(free, { market: null, auction: null, trade: null, quests: { ...quests, mine: [1, 2, 3].map((id) => ({ id, boardId: 9, template: 'gather' })) } }, all);
    expect(names(full)).not.toContain('quest_take');
  });

  test('путь новичка: до конца пути — ничего', () => {
    expect(tradeActions(free, { market, auction, trade, quests }, unlockedFor({ tutorial: { steps: {} } }))).toEqual([]);
  });
});

describe('realmActions', () => {
  const base = { free: true, realm: null, war: null, party: null, pvp: null };

  test('страна: без земли — присяга; рыцарь — уйти; правитель — название, присяга, звать, союз, налог/отпустить вассалам', () => {
    const noRealm = { hasRealm: false, pending: [{ id: 1, kind: 'invite' }], vassals: [] };
    expect(realmActions(free, { ...base, realm: noRealm }, all)).toEqual([{ name: 'realm_respond', id: 1, kind: 'invite' }, { name: 'realm_propose', kind: 'oath' }]);
    expect(realmActions(free, { ...base, realm: { hasRealm: true, knight: true, pending: [], vassals: [] } }, all)).toEqual([{ name: 'realm_leave' }]);
    const ruler = { hasRealm: true, knight: false, ruler: true, hasTitle: true, pending: [], vassals: [{ id: 5, name: 'Рыцари', knight: true }, { id: 6, name: null, knight: false, rate: 10 }] };
    expect(realmActions(free, { ...base, realm: ruler }, all)).toEqual([
      { name: 'realm_name' }, { name: 'realm_propose', kind: 'oath' }, { name: 'realm_propose', kind: 'invite' }, { name: 'realm_propose', kind: 'alliance' },
      { name: 'realm_release', houseId: 5, houseName: 'Рыцари' }, { name: 'realm_tax', houseId: 6, houseName: null, rate: 10 }
    ]);
    const vassal = { ...ruler, ruler: false, hasTitle: false, vassals: [] };
    expect(names(realmActions(free, { ...base, realm: vassal }, all))).toEqual(['realm_propose']);
  });

  test('война: призывы, мир главному, объявить при поводах и стране, осада на месте свободному', () => {
    const war = { calls: [{ id: 2 }], wars: [{ id: 3, role: 'main' }, { id: 4, role: 'ally' }], casus: [{ casus: 'title' }], siegeHere: true };
    const realm = { hasRealm: true, knight: false, ruler: true, hasTitle: true, pending: [], vassals: [] };
    const a = realmActions(free, { ...base, realm, war }, all).filter((x) => x.name.startsWith('war') || x.name === 'siege');
    expect(a).toEqual([{ name: 'war_call', id: 2 }, { name: 'war_peace', warId: 3 }, { name: 'war_declare' }, { name: 'siege' }]);
    expect(names(realmActions({ ...free, activity: { type: 'gather' } }, { ...base, free: false, realm, war }, all))).not.toContain('siege');
    expect(names(realmActions(free, { ...base, realm: { ...realm, hasRealm: false }, war }, all))).not.toContain('war_declare');
  });

  test('отряд и ПК: приглашения, охранник, выйти, позвать; напасть на свободных чужих не в стартовой зоне, отрядом — с отрядом, разбой; ход в бою', () => {
    const party = { current: { guard: false, leader: true }, pending: [{ id: 7 }] };
    const pvp = { starterZone: false, targets: [{ id: 8, name: 'Враг', busy: false, outlaw: true }, { id: 9, name: 'Занят', busy: true }], lootable: [{ id: 11, kind: 'storage' }], fight: null };
    const a = realmActions(free, { ...base, party, pvp }, all);
    expect(a).toEqual([
      { name: 'party_respond', id: 7 }, { name: 'party_guard', guard: false }, { name: 'party_leave', leader: true }, { name: 'party_invite' },
      { name: 'pvp_attack', targetId: 8, targetName: 'Враг', outlaw: true }, { name: 'party_attack' }, { name: 'banditry', buildingId: 11, kind: 'storage' }
    ]);
    expect(names(realmActions(free, { ...base, pvp: { ...pvp, starterZone: true } }, all))).toEqual([]);
    const fighting = realmActions({ ...free, activity: { type: 'pvp' } }, { ...base, free: false, pvp: { ...pvp, fight: { outcome: null, myAction: null } } }, all);
    expect(fighting.map((x) => x.action)).toEqual(['melee', 'ranged', 'block', 'flee']);
    expect(names(realmActions({ ...free, activity: { type: 'pvp' } }, { ...base, free: false, pvp: { ...pvp, fight: { outcome: null, myAction: 'melee' } } }, all))).toEqual([]);
  });
});
