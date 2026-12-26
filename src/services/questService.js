'use strict';

// Квесты от игроков (GDD §6.5; техдизайн слоя 8, §3). Доска объявлений — постройка; квест
// вешают, берут и сдают, стоя у доски. Награда (монеты) — в эскроу до выполнения; сданные
// вещи и возвращённая награда — в ящике заказчика при доске. Функции — в транзакции вызывающего.

const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const players = require('../repositories/players');
const events = require('../repositories/events');
const trades = require('../repositories/trades');
const gathering = require('../sim/gathering');
const landService = require('./landService');
const houseService = require('./houseService');
const { practice } = require('./practice');
const { QUESTS, MARKET } = require('../constants/buildings');
const { GATHERABLES } = require('../constants/gathering');
const { MONSTERS } = require('../constants/monsters');
const { RECIPES } = require('../constants/recipes');
const { ITEM_TYPES } = require('../constants/items');

const ESCROW = 'quest';
const BOX = 'board_box';
const EXPIRE_EVENT = 'quest.expire';
const DAY = 24 * 60 * 60 * 1000;

class QuestError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_board | no_access | bad_params | no_coins | not_open | own_quest | limit | not_taker | not_complete | no_room | not_giver | empty
    this.details = details;
  }
}

/** Что можно заказать по шаблону. */
const TARGETS = Object.freeze({
  deliver: Object.keys(ITEM_TYPES).filter((k) => !['gear', 'book', 'coin'].includes(ITEM_TYPES[k].kind)), // монета — не вещь (GDD §4.4.1)
  gather: Object.keys(GATHERABLES),
  hunt: Object.keys(MONSTERS).filter((k) => !MONSTERS[k].raid && !MONSTERS[k].pollution),
  craft: [...new Set(Object.values(RECIPES).map((r) => r.output))]
});

function validParams(template, p) {
  if (!QUESTS.templates.includes(template)) return false;
  if (template === 'bounty') return Number.isInteger(p.target) && p.n === 1;
  if (template === 'escort') return Number.isInteger(p.territory) && p.n === 1;
  const target = template === 'hunt' ? p.monster : p.item;
  if (!TARGETS[template].includes(target)) return false;
  if (!(p.n >= 1 && p.n <= 100)) return false;
  return template !== 'craft' || (p.quality >= 1 && p.quality <= 5);
}

/** Доска объявлений на клетке слайма. */
async function boardHere(db, slime) {
  const here = await landService.buildingHere(db, slime, 'quest_board');
  if (!here) throw new QuestError('no_board');
  if (!here.usable) throw new QuestError('no_access');
  return here;
}

function boardFee(board) {
  return { coin: board.state?.fee_coin || QUESTS.feeCoin, amount: Number(board.state?.fee ?? QUESTS.fee) };
}

async function getQuest(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM quests WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

/** Повесить квест. Сбор — владельцу доски; награда за все повторы — в эскроу. */
async function post(db, slime, { template, params: rawParams, rewardCoin, rewardAmount, days, repeats = 1, now }) {
  let params = rawParams;
  const here = await boardHere(db, slime);
  if (!validParams(template, params) || !MARKET.coins.includes(rewardCoin) || !(rewardAmount > 0)
    || !QUESTS.days.includes(days) || !QUESTS.repeats.includes(repeats)) throw new QuestError('bad_params');
  if (template === 'bounty') {
    // Награда за голову: цель — слайм другого рода; имя — в условия (для доски и журнала).
    const target = await players.getSlime(db, params.target);
    if (!target || target.house_id === slime.house_id || repeats !== 1) throw new QuestError('bad_params');
    params = { ...params, name: target.name };
  }
  if (template === 'escort') {
    // Сопровождение: охранять слайма заказчика (того, кто вешает квест) до территории.
    const { rows: [t] } = await db.query('SELECT name_ru, name_en, is_starter_zone FROM territories WHERE id = $1', [params.territory]);
    if (!t || repeats !== 1) throw new QuestError('bad_params');
    params = { ...params, slimeId: slime.id, name: slime.name, place: t.name_ru, place_en: t.name_en };
  }
  const fee = here.building.house_id === slime.house_id ? { coin: rewardCoin, amount: 0 } : boardFee(here.building);
  const escrow = rewardAmount * repeats;
  const counts = await items.spendable(db, slime.id);
  const needSame = fee.coin === rewardCoin ? fee.amount + escrow : escrow;
  if ((counts[rewardCoin] || 0) < needSame || (fee.coin !== rewardCoin && (counts[fee.coin] || 0) < fee.amount)) {
    throw new QuestError('no_coins', { coin: rewardCoin, amount: escrow, fee: fee.amount, feeCoin: fee.coin });
  }
  if (here.toll) await landService.payToll(db, slime, here.toll);
  if (fee.amount) {
    await items.takeFromInventory(db, slime.id, fee.coin, fee.amount);
    await houseService.income(db, here.building.house_id, here.building.territory_id, fee.coin, fee.amount);
  }
  await items.takeFromInventory(db, slime.id, rewardCoin, escrow);
  const { rows: [q] } = await db.query(
    `INSERT INTO quests (board_id, giver_house_id, giver_slime_id, template, params, reward_coin, reward_amount, repeat_left, deadline, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
    [here.building.id, slime.house_id, slime.id, template, JSON.stringify(params), rewardCoin, rewardAmount, repeats, new Date(now.getTime() + days * DAY), now]
  );
  await db.query('INSERT INTO items (type_key, quantity, container_type, container_id) VALUES ($1, $2, $3, $4)', [rewardCoin, escrow, ESCROW, q.id]);
  await events.scheduleEvent(db, { type: EXPIRE_EVENT, dueAt: q.deadline, payload: { questId: Number(q.id) } });
  return { quest: q, fee: fee.amount };
}

/** Открытые квесты доски. */
async function openQuests(db, boardId, now) {
  const { rows } = await db.query(
    "SELECT * FROM quests WHERE board_id = $1 AND status = 'open' AND deadline > $2 ORDER BY id",
    [boardId, now]
  );
  return rows;
}

async function takenBy(db, slimeId) {
  const { rows } = await db.query("SELECT * FROM quests WHERE taker_slime_id = $1 AND status = 'taken' ORDER BY id", [slimeId]);
  return rows;
}

async function postedBy(db, houseId, boardId) {
  const { rows } = await db.query(
    "SELECT * FROM quests WHERE giver_house_id = $1 AND board_id = $2 AND status IN ('open', 'taken') ORDER BY id",
    [houseId, boardId]
  );
  return rows;
}

async function isMastered(db, slimeId, questId) {
  const { rows } = await db.query('SELECT 1 FROM quest_mastery WHERE slime_id = $1 AND quest_id = $2', [slimeId, questId]);
  return rows.length > 0;
}

/** Взять квест у его доски. */
async function take(db, slime, questId, now) {
  const here = await boardHere(db, slime);
  const q = await getQuest(db, questId, { forUpdate: true });
  if (!q || q.board_id !== here.building.id || q.status !== 'open' || new Date(q.deadline) <= now) throw new QuestError('not_open');
  if (q.giver_house_id === slime.house_id) throw new QuestError('own_quest');
  if ((await takenBy(db, slime.id)).length >= QUESTS.perTaker) throw new QuestError('limit', { max: QUESTS.perTaker });
  await db.query("UPDATE quests SET status = 'taken', taker_slime_id = $2, taken_at = $3 WHERE id = $1", [q.id, slime.id, now]);
  return q;
}

/** Прогресс «Добычи» и «Охоты»: по журналу исполнителя с момента взятия. */
async function progress(db, q) {
  if (q.template === 'gather') {
    const { rows } = await db.query(
      `SELECT COALESCE(SUM((params->>'quantity')::int), 0)::int AS n FROM journal_entries
        WHERE slime_id = $1 AND type = 'gather.success' AND params->>'resource' = $2 AND created_at >= $3`,
      [q.taker_slime_id, q.params.item, q.taken_at]
    );
    return rows[0].n;
  }
  if (q.template === 'hunt') {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM journal_entries
        WHERE slime_id = $1 AND type = 'fight.win' AND params->>'monster' = $2 AND created_at >= $3`,
      [q.taker_slime_id, q.params.monster, q.taken_at]
    );
    return rows[0].n;
  }
  if (q.template === 'bounty') {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM journal_entries
        WHERE slime_id = $1 AND type = 'pvp.kill' AND (params->>'victimId')::int = $2 AND created_at >= $3`,
      [q.taker_slime_id, q.params.target, q.taken_at]
    );
    return rows[0].n;
  }
  return null;
}

/** Сопровождение выполнено: охраняемый жив, на целевой территории и в одном отряде с исполнителем. */
async function escortDone(db, q, taker) {
  const { rows: [s] } = await db.query(
    `SELECT s.state, c.territory_id, gm.party_id AS gp, tm.party_id AS tp
       FROM slimes s JOIN cells c ON c.q = s.q AND c.r = s.r
       LEFT JOIN party_members gm ON gm.slime_id = s.id LEFT JOIN party_members tm ON tm.slime_id = $2
      WHERE s.id = $1`,
    [q.params.slimeId, taker.id]
  );
  return Boolean(s) && s.state !== 'dead' && s.territory_id === q.params.territory && s.gp && s.gp === s.tp;
}

/**
 * Кого можно заказать «Наградой за голову»: действующие преступники и те, кто нападал на
 * слаймов рода заказчика за последние 7 дней.
 */
async function bountyTargets(db, houseId, now) {
  const { rows } = await db.query(
    `SELECT s.id, s.name FROM slimes s WHERE s.house_id <> $1 AND (
        s.id IN (SELECT slime_id FROM outlaws WHERE until > $2)
        OR s.id IN (SELECT (params->>'withId')::int FROM journal_entries
                     WHERE house_id = $1 AND type = 'pvp.was_attacked' AND created_at > $3))
      ORDER BY s.name LIMIT 20`,
    [houseId, now, new Date(now.getTime() - 7 * DAY)]
  );
  return rows;
}

/** Вещи, которые исполнитель сдаёт: строки сумки, подходящие под квест (на n штук). */
async function goodsToHandIn(db, slimeId, q) {
  const inv = (await items.listInventory(db, slimeId)).filter((i) => i.type_key === q.params.item
    && (q.template !== 'craft' || Number(i.quality) >= q.params.quality));
  const total = inv.reduce((s, i) => s + i.quantity, 0);
  return total >= q.params.n ? inv : null;
}

/** Сдать квест у доски: проверка условия, вещи — в ящик заказчика, награда — исполнителю. */
async function handIn(db, slime, questId, now) {
  const q = await getQuest(db, questId, { forUpdate: true });
  // Сопровождение сдаётся там, куда дошли, — не у доски.
  if (q?.template !== 'escort') await boardHere(db, slime);
  if (!q || q.status !== 'taken' || q.taker_slime_id !== slime.id) throw new QuestError('not_taker');
  if (q.template === 'escort' && !(await escortDone(db, q, slime))) throw new QuestError('not_complete', { done: 0, n: 1 });
  if (q.template === 'escort') {
    // Проверено выше: охраняемый на месте и в отряде с исполнителем — вещей не сдают.
  } else if (['gather', 'hunt', 'bounty'].includes(q.template)) {
    const done = await progress(db, q);
    if (done < q.params.n) throw new QuestError('not_complete', { done, n: q.params.n });
  } else {
    const goods = await goodsToHandIn(db, slime.id, q);
    if (!goods) throw new QuestError('not_complete', { done: 0, n: q.params.n });
    let left = q.params.n;
    for (const g of goods) {
      if (left <= 0) break;
      const n = Math.min(left, g.quantity);
      await trades.moveItem(db, g, n, BOX, q.id);
      left -= n;
    }
  }
  // Награда за одно выполнение — в казну рода исполнителя (GDD §4.4.1), место в сумке не нужно.
  // Из эскроу — ровно одна награда (строка с остатком 0 удаляется: в items quantity > 0).
  const { rows: [esc] } = await db.query('SELECT id, quantity FROM items WHERE container_type = $1 AND container_id = $2 FOR UPDATE', [ESCROW, q.id]);
  if (Number(esc.quantity) <= q.reward_amount) await db.query('DELETE FROM items WHERE id = $1', [esc.id]);
  else await db.query('UPDATE items SET quantity = quantity - $2 WHERE id = $1', [esc.id, q.reward_amount]);
  await items.addToInventory(db, slime.id, { typeKey: q.reward_coin, quantity: q.reward_amount });

  const left = q.repeat_left - 1;
  await db.query(
    `UPDATE quests SET repeat_left = $2, status = $3, taker_slime_id = NULL, taken_at = NULL WHERE id = $1`,
    [q.id, left, left > 0 ? 'open' : 'done']
  );
  // Освоение квеста — от ручного выполнения (дальше его можно делать в АФК).
  if (!slime.afk) await db.query('INSERT INTO quest_mastery (slime_id, quest_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [slime.id, q.id]);
  await practice(db, slime, 'questing', { manual: !require('../sim/autoplay').isAuto(slime), now });
  const giver = await players.getSlime(db, q.giver_slime_id);
  if (giver) await practice(db, giver, 'persuasion', { manual: true, now });
  const giverOwner = await players.getSlimeOwner(db, q.giver_slime_id);
  const takerOwner = await players.getSlimeOwner(db, slime.id);
  await events.addJournalEntry(db, { houseId: takerOwner.house_id, slimeId: slime.id, type: 'quest.done', params: { quest: Number(q.id), template: q.template, reward: q.reward_amount, coin: q.reward_coin } });
  await events.enqueueMessage(db, {
    chatId: giverOwner.user_id,
    payload: { key: 'quest.done_giver', params: { name: slime.name, quest: Number(q.id), left }, buttons: [] }
  });
  return { reward: q.reward_amount, coin: q.reward_coin, left };
}

/** Вернуть остаток награды из эскроу: монеты — в казну заказчика (GDD §4.4.1), прочее — в его ящик. */
async function refundEscrow(db, q) {
  const { rows } = await db.query('SELECT * FROM items WHERE container_type = $1 AND container_id = $2 FOR UPDATE', [ESCROW, q.id]);
  for (const it of rows) {
    if (treasury.isCoin(it.type_key)) {
      await treasury.add(db, q.giver_house_id, it.type_key, Number(it.quantity));
      await db.query('DELETE FROM items WHERE id = $1', [it.id]);
    } else await db.query('UPDATE items SET container_type = $2 WHERE id = $1', [it.id, BOX]);
  }
}

/** Снять своё объявление (пока его никто не взял). */
async function cancel(db, slime, questId) {
  const q = await getQuest(db, questId, { forUpdate: true });
  if (!q || q.giver_house_id !== slime.house_id) throw new QuestError('not_giver');
  if (q.status !== 'open') throw new QuestError('not_open');
  await refundEscrow(db, q);
  await db.query("UPDATE quests SET status = 'cancelled' WHERE id = $1", [q.id]);
}

/** Ящик заказчика при доске: сданное и возвращённое по его квестам этой доски. */
async function boxOf(db, houseId, boardId) {
  const { rows } = await db.query(
    `SELECT i.* FROM items i JOIN quests q ON q.id = i.container_id
      WHERE i.container_type = $1 AND q.giver_house_id = $2 AND q.board_id = $3 ORDER BY i.id`,
    [BOX, houseId, boardId]
  );
  return rows.map((r) => ({ ...r, quantity: Number(r.quantity) }));
}

/** Забрать всё из своего ящика при доске (что влезет в сумку). */
async function pickup(db, slime) {
  const here = await boardHere(db, slime);
  const box = await boxOf(db, slime.house_id, here.building.id);
  if (!box.length) throw new QuestError('empty');
  const limits = await items.inventoryLimits(db, slime.id);
  const inv = await items.listInventory(db, slime.id);
  let got = 0;
  for (const it of box) {
    // Монеты (из старых возвратов) — в казну, место в сумке не нужно (GDD §4.4.1).
    if (!treasury.isCoin(it.type_key) && gathering.inventoryFits(inv, it.type_key, it.quantity, limits)) continue;
    await trades.deliver(db, it, { slimeId: slime.id, houseId: slime.house_id });
    inv.push({ type_key: it.type_key, quantity: it.quantity });
    got++;
  }
  if (!got) throw new QuestError('no_room');
  return got;
}

async function setFee(db, slime, boardId, { coin, amount }) {
  const { rows: [b] } = await db.query('SELECT * FROM buildings WHERE id = $1 FOR UPDATE', [boardId]);
  if (!b || b.kind !== 'quest_board' || b.house_id !== slime.house_id) throw new QuestError('no_access');
  await db.query('UPDATE buildings SET state = state || $2 WHERE id = $1', [b.id, JSON.stringify({ fee_coin: coin, fee: amount })]);
}

/** Обработчик `quest.expire`: срок вышел — остаток награды в ящик заказчика. */
async function handleExpireEvent(db, event) {
  const q = await getQuest(db, event.payload.questId, { forUpdate: true });
  if (!q || !['open', 'taken'].includes(q.status)) return 'stale';
  await refundEscrow(db, q);
  await db.query("UPDATE quests SET status = 'expired' WHERE id = $1", [q.id]);
  const giver = await players.getSlimeOwner(db, q.giver_slime_id);
  await events.enqueueMessage(db, { chatId: giver.user_id, payload: { key: 'quest.expired_giver', params: { quest: Number(q.id) } } });
  if (q.taker_slime_id) {
    const taker = await players.getSlimeOwner(db, q.taker_slime_id);
    await events.enqueueMessage(db, { chatId: taker.user_id, payload: { key: 'quest.expired_taker', params: { quest: Number(q.id) } } });
  }
  return 'done';
}

module.exports = {
  QuestError, TARGETS, EXPIRE_EVENT, bountyTargets, boardHere, boardFee, getQuest, post, openQuests, takenBy, postedBy, isMastered,
  take, progress, handIn, cancel, boxOf, pickup, setFee, handleExpireEvent
};
