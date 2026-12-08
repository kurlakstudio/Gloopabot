const auction = require('../../src/services/auctionService');
const { subtrees } = require('../../src/repositories/realm');

describe('аукцион: оплата ровно днями вдохновения (слой 9a)', () => {
  test('подбор предметов ровно на сумму; нельзя — null', () => {
    expect(auction.exactPayment(38, { inspiration_30d: 1, inspiration_7d: 1, inspiration_1d: 5 }))
      .toEqual({ inspiration_30d: 1, inspiration_7d: 1, inspiration_1d: 1 });
    expect(auction.exactPayment(14, { inspiration_30d: 1, inspiration_7d: 2 })).toEqual({ inspiration_30d: 0, inspiration_7d: 2, inspiration_1d: 0 });
    expect(auction.exactPayment(10, { inspiration_7d: 1, inspiration_1d: 2 })).toBeNull();
  });

  test('выплата дроблением вниз', () => {
    expect(auction.decompose(45)).toEqual({ inspiration_30d: 1, inspiration_7d: 2, inspiration_1d: 1 });
  });
});

describe('страна: поддеревья вассалов', () => {
  test('господин включает всех вассалов вниз по пирамиде', () => {
    const t = subtrees([{ id: 1, liege_house_id: null }, { id: 2, liege_house_id: 1 }, { id: 3, liege_house_id: 2 }, { id: 4, liege_house_id: null }]);
    expect([...t.get(1)].sort()).toEqual([1, 2, 3]);
    expect([...t.get(2)].sort()).toEqual([2, 3]);
    expect([...t.get(4)]).toEqual([4]);
  });
});
