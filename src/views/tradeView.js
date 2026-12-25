'use strict';

// Read-модель экрана «💰 Торг» (GDD §6.1, §6.5, §7.1.1, §13.8): рынок на клетке (лоты, выручка,
// свои лоты, выставить), мировой аукцион земли и слаймов, прямой обмен (сделка слайма, с кем можно,
// что положить), квесты (доска на клетке, мои квесты с прогрессом, мастер объявления). Числа и ключи —
// без текста; имена территорий — данные мира ({ ru, en }).

const players = require('../repositories/players');
const items = require('../repositories/items');
const inspirationRepo = require('../repositories/inspiration');
const marketService = require('../services/marketService');
const auction = require('../services/auctionService');
const questService = require('../services/questService');
const settlementService = require('../services/settlementService');
const { tradable } = require('../services/tradeService');
const { questTitle } = require('../handlers/quest-view');
const { translate } = require('../locales');
const { MARKET, QUESTS } = require('../constants/buildings');
const { AUCTION } = require('../constants/realm');
const { GEAR } = require('../constants/equipment');
const { shownDurability } = require('../sim/equipment');
const { categoryOf } = require('../sim/itemOrder');
const { resolveSlime, unlockedFor, tutorialOf, slimeCore, freeForWork } = require('./common');

const named = (ru, en) => ({ ru: ru ?? null, en: en ?? null });
const iso = (d) => (d ? new Date(d).toISOString() : null);

function stackOf(it) {
  return {
    id: Number(it.id), typeKey: it.type_key, category: categoryOf(it.type_key), quantity: Number(it.quantity), quality: it.quality ?? null, makerName: it.maker_name || null,
    durability: GEAR[it.type_key] && it.durability != null ? shownDurability(it.durability) : null
  };
}

// ── Рынок (GDD §6.1) ───────────────────────────────────────────────────────────

/** Рынок на клетке: null — рынка нет; { denied: true } — есть, но земля закрыта. */
async function marketOf(db, slime, now) {
  let here;
  try {
    here = await marketService.marketHere(db, slime);
  } catch (err) {
    if (!(err instanceof marketService.MarketError)) throw err;
    return err.code === 'no_access' ? { denied: true } : null;
  }
  const m = here.building;
  const lots = (await marketService.openLots(db, m.id, now)).map((l) => ({
    id: Number(l.id), typeKey: l.type_key, quality: l.quality ?? null, quantity: l.quantity, price: Number(l.price), coin: l.coin,
    expiresAt: iso(l.expires_at), own: Number(l.seller_house_id) === Number(slime.house_id)
  }));
  const mine = (await marketService.houseLots(db, m.id, slime.house_id)).map((l) => ({
    id: Number(l.id), typeKey: l.type_key, quality: l.quality ?? null, quantity: l.quantity, price: Number(l.price), coin: l.coin,
    expiresAt: iso(l.expires_at), expired: new Date(l.expires_at) <= now
  }));
  const size = await settlementService.sizeOf(db, m.territory_id);
  return {
    id: Number(m.id), own: Number(m.house_id) === Number(slime.house_id), commission: marketService.commission(m), denied: false,
    lots: lots.filter((l) => !l.own), mine, limit: MARKET.lotsPerHouse,
    account: (await marketService.account(db, m.id, slime.house_id)).map((a) => ({ coin: a.coin, amount: Number(a.amount) })),
    sell: { inventory: (await items.listInventory(db, slime.id)).filter(tradable).map(stackOf), settlementSize: size },
    rules: { lotDays: MARKET.lotDays, listingFeePct: MARKET.listingFee * 100, coins: [...MARKET.coins], prices: [...MARKET.prices], commissions: [...MARKET.commissions], quantities: [1, 5, 10] },
    fees: Object.fromEntries(MARKET.prices.map((p) => [p, marketService.listingFee(1, p, size)]))
  };
}

// ── Аукцион (GDD §7.1.1) ───────────────────────────────────────────────────────

async function auctionOf(db, slime, now) {
  const lots = (await auction.openLots(db, now)).map((l) => ({
    id: Number(l.id), kind: l.kind, name: l.kind === 'territory' ? named(l.name_ru, l.name_en) : null, slimeName: l.slime_name || null,
    startDays: Number(l.start_days), bestDays: l.best_days == null ? null : Number(l.best_days), buyoutDays: l.buyout_days == null ? null : Number(l.buyout_days),
    endsAt: iso(l.ends_at), own: Number(l.seller_house_id) === Number(slime.house_id), hasBids: Boolean(l.best_house_id), minBid: auction.minBid(l),
    myBest: Number(l.best_house_id) === Number(slime.house_id)
  }));
  const { rows: terr } = await db.query('SELECT id, name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id', [slime.house_id]);
  const slimes = await players.listSlimesOfHouse(db, slime.house_id);
  return {
    lots, stock: await auction.stockCounts(db, slime.house_id),
    sellable: {
      territories: terr.map((t) => ({ id: Number(t.id), name: named(t.name_ru, t.name_en) })),
      slimes: slimes.length > 1 ? slimes.map((s) => ({ id: Number(s.id), name: s.name, emoji: s.emoji || null })) : []
    },
    rules: { feePct: AUCTION.fee * 100, days: [...AUCTION.days], starts: [...AUCTION.starts], buyouts: [...AUCTION.buyouts], steps: [...AUCTION.steps] }
  };
}

// ── Обмен (GDD §6.1) ───────────────────────────────────────────────────────────

async function tradeOf(db, slime, { trade, user }) {
  if (!trade) return null;
  const openId = await trade.openTradeOf(slime.id);
  let current = null;
  if (openId) {
    const v = await trade.view(user.user_id, Number(openId.id ?? openId));
    current = {
      id: Number(v.trade.id), remote: Boolean(v.trade.remote), status: v.trade.status,
      me: { id: Number(v.me.id), name: v.me.name }, other: { id: Number(v.other.id), name: v.other.name },
      mine: v.mine.map(stackOf), theirs: v.theirs.map(stackOf), myOk: Boolean(v.myOk), theirOk: Boolean(v.theirOk)
    };
  }
  const nearby = (await players.listSlimesAtCell(db, slime.q, slime.r, slime.id)).filter((s) => Number(s.house_id) !== Number(slime.house_id));
  return {
    current,
    nearby: nearby.map((s) => ({ id: Number(s.id), name: s.name, houseName: s.house_name || null })),
    inventory: current && !current.remote && current.status === 'open' ? (await items.listInventory(db, slime.id)).filter(tradable).map(stackOf) : [],
    // Казна (GDD §4.4.1): вдохновение — отдельно от монет; монеты кладут только на одной клетке.
    inspiration: (await inspirationRepo.listStock(db, slime.house_id)).filter((s) => s.type_key.startsWith('inspiration_')).map((s) => ({ typeKey: s.type_key, quantity: Number(s.quantity) })),
    coins: current && !current.remote && current.status === 'open'
      ? Object.entries(await require('../repositories/treasury').coins(db, slime.house_id)).map(([typeKey, quantity]) => ({ typeKey, quantity }))
      : []
  };
}

// ── Квесты (GDD §6.5) ──────────────────────────────────────────────────────────

const title = (q) => ({ ru: questTitle((k, p) => translate('ru', k, p), q), en: questTitle((k, p) => translate('en', k, p), q) });

async function questView(db, q, { withProgress = false } = {}) {
  const out = {
    id: Number(q.id), template: q.template, params: q.params, title: title(q), status: q.status, boardId: Number(q.board_id),
    reward: { coin: q.reward_coin, amount: Number(q.reward_amount) }, repeatLeft: Number(q.repeat_left), deadline: iso(q.deadline), giverHouseId: Number(q.giver_house_id)
  };
  if (withProgress) {
    const done = await questService.progress(db, q);
    out.progress = done === null ? null : { done: Math.min(done, q.params.n), n: q.params.n };
  }
  return out;
}

async function questsOf(db, slime, now) {
  const mine = [];
  for (const q of await questService.takenBy(db, slime.id)) mine.push(await questView(db, q, { withProgress: true }));
  let board = null;
  try {
    const here = await questService.boardHere(db, slime);
    const b = here.building;
    const fee = questService.boardFee(b);
    const open = [];
    for (const q of await questService.openQuests(db, b.id, now)) if (Number(q.giver_house_id) !== Number(slime.house_id)) open.push(await questView(db, q));
    const posted = [];
    for (const q of await questService.postedBy(db, slime.house_id, b.id)) posted.push(await questView(db, q));
    const { rows: escort } = await db.query(
      'SELECT t.id, t.name_ru, t.name_en FROM territories t WHERE t.district_id = (SELECT district_id FROM territories WHERE id = $1) ORDER BY t.id', [b.territory_id]
    );
    board = {
      id: Number(b.id), own: Number(b.house_id) === Number(slime.house_id), fee, denied: false, open, posted,
      box: (await questService.boxOf(db, slime.house_id, b.id)).map((i) => ({ typeKey: i.type_key, quantity: i.quantity })),
      wizard: {
        templates: [...QUESTS.templates], targets: questService.TARGETS,
        bountyTargets: (await questService.bountyTargets(db, slime.house_id, now)).map((s) => ({ id: Number(s.id), name: s.name })),
        escortTerritories: escort.map((t) => ({ id: Number(t.id), name: named(t.name_ru, t.name_en) })),
        counts: [...QUESTS.counts], qualities: [...QUESTS.qualities], coins: [...MARKET.coins], rewards: [...QUESTS.rewards], days: [...QUESTS.days], repeats: [...QUESTS.repeats],
        fees: [...QUESTS.fees], perTaker: QUESTS.perTaker
      }
    };
  } catch (err) {
    if (!(err instanceof questService.QuestError)) throw err;
    if (err.code === 'no_access') board = { denied: true };
  }
  return { mine, board, perTaker: QUESTS.perTaker };
}

// ── Действия ───────────────────────────────────────────────────────────────────

/** Действия экрана «Торг» по месту (рынок, доска), занятости и пути новичка. */
function tradeActions(slime, m, unlocked) {
  const a = [];
  const mk = m.market;
  if (unlocked('market') && mk && !mk.denied) {
    for (const l of mk.lots) a.push({ name: 'market_buy', lotId: l.id, typeKey: l.typeKey, quality: l.quality, price: l.price, coin: l.coin, max: l.quantity });
    if (mk.account.length) a.push({ name: 'market_collect' });
    for (const l of mk.mine) a.push({ name: 'market_take', lotId: l.id, typeKey: l.typeKey, quality: l.quality, expired: l.expired });
    if (mk.mine.length < mk.limit && mk.sell.inventory.length) a.push({ name: 'market_list' });
    if (mk.own) a.push({ name: 'market_commission', pct: mk.commission });
  }
  const au = m.auction;
  if (unlocked('auction') && au) {
    for (const l of au.lots) {
      if (l.own) { if (!l.hasBids) a.push({ name: 'auction_cancel', lotId: l.id }); } else a.push({ name: 'auction_bid', lotId: l.id, minBid: l.minBid, buyoutDays: l.buyoutDays });
    }
    if (au.sellable.territories.length || au.sellable.slimes.length) a.push({ name: 'auction_list' });
  }
  const tr = m.trade;
  if (unlocked('trade') && tr) {
    const cur = tr.current;
    if (!cur || cur.status !== 'open') {
      if (slime.state !== 'dead') for (const s of tr.nearby) a.push({ name: 'trade_open', targetId: s.id, targetName: s.name });
      a.push({ name: 'trade_open_remote' });
    } else {
      if (!cur.remote) for (const it of tr.inventory) a.push({ name: 'trade_put', tradeId: cur.id, itemId: it.id, typeKey: it.typeKey, quality: it.quality, max: it.quantity });
      for (const s of tr.inspiration) a.push({ name: 'trade_put_inspiration', tradeId: cur.id, typeKey: s.typeKey, quantity: s.quantity });
      for (const c of tr.coins || []) for (const n of [...new Set([1, 10, 100].filter((x) => x < c.quantity).concat(c.quantity))]) a.push({ name: 'trade_put_coins', tradeId: cur.id, typeKey: c.typeKey, quantity: n });
      for (const it of cur.mine) a.push({ name: 'trade_take_back', tradeId: cur.id, itemId: it.id, typeKey: it.typeKey, quality: it.quality });
      if (!cur.myOk) a.push({ name: 'trade_confirm', tradeId: cur.id });
      a.push({ name: 'trade_cancel', tradeId: cur.id });
    }
  }
  const qs = m.quests;
  if (qs) {
    const b = qs.board;
    if (unlocked('quest_board') && b && !b.denied) {
      if (qs.mine.length < qs.perTaker) for (const q of b.open) a.push({ name: 'quest_take', id: q.id });
      for (const q of qs.mine) if (q.boardId === b.id) a.push({ name: 'quest_hand_in', id: q.id });
      for (const q of b.posted) if (q.status === 'open') a.push({ name: 'quest_cancel', id: q.id });
      if (b.box.length) a.push({ name: 'quest_pickup' });
      a.push({ name: 'quest_post' });
      if (b.own) a.push({ name: 'quest_fee', coin: b.fee.coin, amount: b.fee.amount });
    }
    // Сопровождение сдаётся где угодно (пришли на место).
    if (unlocked('quests')) for (const q of qs.mine) if (q.template === 'escort' && !(b && !b.denied && q.boardId === b.id)) a.push({ name: 'quest_hand_in', id: q.id });
  }
  return a;
}

/** Модель «Торг» для слайма. trade — tradeService (нет — обмен не показывается). */
async function tradeModel(db, slime, { now = new Date(), unlocked = () => true, user = null, trade = null } = {}) {
  if (!['market', 'auction', 'trade', 'quests'].some(unlocked)) {
    return { now: now.toISOString(), locked: tutorialOf(user) || { step: 'digest', n: 8, total: 8 }, slime: slimeCore(slime, now) };
  }
  const m = {
    now: now.toISOString(), locked: null, slime: slimeCore(slime, now), free: freeForWork(slime),
    market: unlocked('market') ? await marketOf(db, slime, now) : null,
    auction: unlocked('auction') ? await auctionOf(db, slime, now) : null,
    trade: unlocked('trade') && user ? await tradeOf(db, slime, { trade, user }) : null,
    quests: unlocked('quests') || unlocked('quest_board') ? await questsOf(db, slime, now) : null
  };
  m.actions = tradeActions(slime, m, unlocked);
  return m;
}

async function tradeView(db, { user, house }, slimeId, { now = new Date(), trade = null } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return tradeModel(db, slime, { now, unlocked: unlockedFor(user), user, trade });
}

module.exports = { tradeView, tradeModel, tradeActions, marketOf, auctionOf, questsOf, questView, stackOf };
