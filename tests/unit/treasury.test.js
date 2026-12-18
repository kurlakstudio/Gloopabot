// Казна рода (GDD §4.4): монета — не вещь. «Слайм получил / заплатил монеты» = казна его рода;
// монет нет в шагах АФК, квестах «принеси», обмене из сумки. Запросы к базе — подменённые.

const treasury = require('../../src/repositories/treasury');
const items = require('../../src/repositories/items');
const { TRADE_GOODS } = require('../../src/sim/behaviorSteps');
const { TARGETS } = require('../../src/services/questService');
const { tradable } = require('../../src/services/tradeService');

/** Подменная база: казна рода 7 (слайм 11 → род 70), запись всех запросов. */
function fakeDb({ stock = {}, bag = [] } = {}) {
  const calls = [];
  const db = {
    calls,
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/SELECT house_id FROM slimes/.test(sql)) return { rows: [{ house_id: 70 }] };
      if (/container_type = \$1 AND container_id = \$2 AND type_key = \$3 FOR UPDATE/.test(sql)) {
        const n = stock[params[2]];
        return { rows: n ? [{ id: 900, quantity: n }] : [] };
      }
      if (/LIKE 'coin/.test(sql)) return { rows: Object.entries(stock).map(([type_key, quantity]) => ({ type_key, quantity })) };
      if (/GROUP BY type_key/.test(sql)) return { rows: bag };
      if (/^\s*UPDATE items SET quantity = quantity \+/.test(sql)) return { rows: [] };
      if (/INSERT INTO items/.test(sql)) return { rows: [{ id: 1 }] };
      return { rows: [] };
    }
  };
  return db;
}

describe('казна рода: монета — не вещь (GDD §4.4.1)', () => {
  test('isCoin: монеты — да, ресурсы и вдохновение — нет', () => {
    expect(treasury.isCoin('coin_copper')).toBe(true);
    expect(treasury.isCoin('coin_tin')).toBe(true);
    expect(treasury.isCoin('wood')).toBe(false);
    expect(treasury.isCoin('inspiration_7d')).toBe(false);
    expect(treasury.isCoin('nope')).toBe(false);
  });

  test('addToInventory с монетами кладёт их в казну рода слайма, не в сумку', async () => {
    const db = fakeDb();
    expect(await items.addToInventory(db, 11, { typeKey: 'coin_copper', quantity: 5 })).toBeNull();
    const insert = db.calls.find((c) => /INSERT INTO items/.test(c.sql));
    expect(insert.params).toEqual(['coin_copper', 5, 'house_stock', 70]);
    expect(db.calls.some((c) => c.params.includes('slime'))).toBe(false);
  });

  test('регрессия: addToInventory с вещью — в сумку, как раньше', async () => {
    const db = fakeDb();
    await items.addToInventory(db, 11, { typeKey: 'wood', quantity: 3 });
    expect(db.calls.some((c) => /SELECT house_id FROM slimes/.test(c.sql))).toBe(false);
    expect(db.calls.find((c) => /INSERT INTO items/.test(c.sql)).params).toEqual(['wood', 3, 3, 1, null, null, 'slime', 11]);
  });

  test('takeFromInventory с монетами списывает из казны; не хватает — false и ничего не списано', async () => {
    const rich = fakeDb({ stock: { coin_copper: 10 } });
    expect(await items.takeFromInventory(rich, 11, 'coin_copper', 4)).toEqual([{ quality: 3, rarity: 1, quantity: 4 }]);
    expect(rich.calls.find((c) => /UPDATE items SET quantity = quantity - \$2/.test(c.sql)).params).toEqual([900, 4]);

    const poor = fakeDb({ stock: { coin_copper: 3 } });
    expect(await items.takeFromInventory(poor, 11, 'coin_copper', 4)).toBe(false);
    expect(poor.calls.some((c) => /UPDATE items|DELETE FROM items/.test(c.sql))).toBe(false);
  });

  test('spendable: вещи из сумки и монеты казны вместе (проверки «хватает ли»)', async () => {
    const db = fakeDb({ stock: { coin_copper: 12 }, bag: [{ type_key: 'wood', quantity: 2 }] });
    expect(await items.spendable(db, 11)).toEqual({ wood: 2, coin_copper: 12 });
  });

  test('монет нет в шагах АФК, квестах «принеси» и обмене из сумки', () => {
    expect(TRADE_GOODS).not.toContain('coin_copper');
    expect(TRADE_GOODS).toContain('wood');
    expect(TARGETS.deliver).not.toContain('coin_copper');
    expect(TARGETS.deliver).toContain('wood');
    expect(tradable({ type_key: 'coin_copper' })).toBe(false);
    expect(tradable({ type_key: 'wood' })).toBe(true);
  });

  test('миграция 0054 переносит монеты из сумок, складов, ящиков, лотов и выручки в казну', () => {
    const sql = require('fs').readFileSync(require('path').join(__dirname, '../../sql/migrations/0054_coins_to_treasury.sql'), 'utf8');
    for (const from of ["'slime'", "'storage'", "'board_box'", "'lot'", 'market_accounts']) expect(sql).toContain(from);
    expect(sql).toContain("'house_stock'");
    expect(sql).not.toMatch(/container_type = 'quest'\b/); // эскроу квестов не трогаем
  });
});
