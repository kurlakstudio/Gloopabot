'use strict';

// Война (GDD §3.8.5, §3.12.6; техдизайн слоя 9, §3). Только с поводом; цель — территория
// защитника. Бои — ПК между сторонами (без «преступника»); осада — урон прочности усадьбы, пока
// на территории нет слаймов защитника. Исходы: усадьба разрушена (захват на срок закрепления),
// армия выбита (24 ч без нападающих на цели), мир (обе стороны), истощение (не оплачен день).
// Функции — в транзакции вызывающего.

const events = require('../repositories/events');
const land = require('../repositories/land');
const realm = require('../repositories/realm');
const realmService = require('./realmService');
const treasury = require('../repositories/treasury');
const worldFeed = require('./worldFeedService');
const { WAR } = require('../constants/war');
const { SCIENCE } = require('../constants/science');

const TICK_EVENT = 'war.tick';
const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

class WarError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.code = code; // no_casus | bad_target | at_war | no_money | not_side | not_pending | not_main | not_target | no_manor | defenders
    this.details = details;
  }
}

/** Стоимость дня войны (день 1 — base, дальше +50 % в день). */
function dayCost(day) {
  return Math.floor(WAR.cost.base * WAR.cost.growth ** (day - 1));
}

async function getWar(db, id, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM wars WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  return rows[0] || null;
}

async function sideOf(db, warId, houseId) {
  const { rows } = await db.query('SELECT side FROM war_participants WHERE war_id = $1 AND house_id = $2', [warId, houseId]);
  return rows[0]?.side || null;
}

/** Воюют ли роды друг с другом (на разных сторонах активной войны). */
async function atWar(db, houseA, houseB) {
  const { rows } = await db.query(
    `SELECT 1 FROM war_participants a JOIN war_participants b ON b.war_id = a.war_id JOIN wars w ON w.id = a.war_id
      WHERE w.status = 'active' AND a.house_id = $1 AND b.house_id = $2 AND a.side <> b.side LIMIT 1`,
    [houseA, houseB]
  );
  return rows.length > 0;
}

async function activeWarsOf(db, houseId) {
  const { rows } = await db.query(
    `SELECT w.*, p.side, p.role FROM wars w JOIN war_participants p ON p.war_id = w.id
      WHERE p.house_id = $1 AND w.status = 'active' ORDER BY w.id`,
    [houseId]
  );
  return rows;
}

/**
 * Поводы для войны рода: разбой и отказ от службы против него (записаны), мятеж против своего
 * господина, спор о титуле с держателем, отказ признать титул — владельцу в своей единице.
 * @returns {{ casus, againstHouseId, casusId? }[]}
 */
async function availableCasus(db, houseId) {
  const out = [];
  const { rows: cb } = await db.query(
    'SELECT id, reason, against_house_id FROM casus_belli WHERE house_id = $1 AND used_at IS NULL ORDER BY id',
    [houseId]
  );
  for (const c of cb) out.push({ casus: c.reason === 'banditry' ? 'banditry' : 'service', againstHouseId: c.against_house_id, casusId: Number(c.id) });
  const me = await realm.getHouse(db, houseId);
  // Мятеж — у вассала с землёй; рыцарь (без земли) разрывает присягу свободно (GDD §3.8.4).
  if (me?.liege_house_id && await realm.ownsLand(db, houseId)) out.push({ casus: 'rebellion', againstHouseId: me.liege_house_id });
  const { rows: holders } = await db.query('SELECT DISTINCT house_id FROM titles WHERE house_id <> $1', [houseId]);
  for (const h of holders) out.push({ casus: 'title', againstHouseId: h.house_id });
  const tree = realm.subtrees(await db.query('SELECT id, liege_house_id FROM houses').then((r) => r.rows)).get(houseId) || new Set([houseId]);
  const { rows: refusers } = await db.query(
    `SELECT DISTINCT t.owner_house_id FROM titles ti
       JOIN territories t ON (ti.kind = 'county' AND t.district_id = ti.unit_id)
                          OR (ti.kind = 'duchy' AND t.district_id IN (SELECT id FROM districts WHERE region_id = ti.unit_id))
                          OR (ti.kind = 'kingdom')
      WHERE ti.house_id = $1 AND t.owner_house_id IS NOT NULL`,
    [houseId]
  );
  for (const r of refusers) if (!tree.has(r.owner_house_id)) out.push({ casus: 'refuse_title', againstHouseId: r.owner_house_id });
  // Знание «Завоевание» (слой 9c): соседям по границе земли своей страны.
  const knowledge = require('./knowledgeService');
  if (await knowledge.has(db, houseId, 'conquest')) {
    const ruler = await knowledge.rulerOf(db, houseId);
    const all = await db.query('SELECT id, liege_house_id FROM houses').then((r) => r.rows);
    const country = [...(realm.subtrees(all).get(ruler) || new Set([ruler]))];
    const { rows: border } = await db.query(
      `SELECT DISTINCT t2.owner_house_id FROM cells c1
         JOIN territories t1 ON t1.id = c1.territory_id
         JOIN cells c2 ON (c2.q - c1.q, c2.r - c1.r) IN ((1,0),(1,-1),(0,-1),(-1,0),(-1,1),(0,1))
         JOIN territories t2 ON t2.id = c2.territory_id
        WHERE t1.owner_house_id = ANY($1::int[]) AND t2.owner_house_id IS NOT NULL AND NOT (t2.owner_house_id = ANY($1::int[]))`,
      [country]
    );
    for (const b of border) out.push({ casus: 'conquest', againstHouseId: b.owner_house_id });
  }
  // Один повод на пару «вид — противник».
  const seen = new Set();
  return out.filter((c) => (seen.has(`${c.casus}:${c.againstHouseId}`) ? false : seen.add(`${c.casus}:${c.againstHouseId}`)));
}

/** Объявить войну: повод, защитник, территория-цель. Оплачивается первый день. */
async function declare(db, attackerId, { casus, defenderId, territoryId }, now) {
  const option = (await availableCasus(db, attackerId)).find((c) => c.casus === casus && c.againstHouseId === defenderId);
  if (!option) throw new WarError('no_casus');
  const t = await land.getTerritory(db, territoryId, { forUpdate: true });
  if (!t || t.owner_house_id !== defenderId || t.is_starter_zone) throw new WarError('bad_target');
  if (await atWar(db, attackerId, defenderId)) throw new WarError('at_war');
  // Война платится из казны нападающего (GDD §4.4.1; раньше — только с постройки «Склад»).
  if (!(await treasury.take(db, attackerId, WAR.cost.coin, dayCost(1)))) {
    throw new WarError('no_money', { coin: WAR.cost.coin, amount: dayCost(1) });
  }
  const { rows: [war] } = await db.query(
    `INSERT INTO wars (attacker_house_id, defender_house_id, casus, target_territory_id, day, last_presence_at, started_at)
     VALUES ($1, $2, $3, $4, 1, $5, $5) RETURNING *`,
    [attackerId, defenderId, casus, territoryId, now]
  );
  await db.query("INSERT INTO war_participants (war_id, house_id, side, role) VALUES ($1, $2, 'attacker', 'main'), ($1, $3, 'defender', 'main')", [war.id, attackerId, defenderId]);
  if (option.casusId) await db.query('UPDATE casus_belli SET used_at = $2 WHERE id = $1', [option.casusId, now]);
  // Призыв: вассалы главных сторон (обязаны) и союзники (добровольно).
  for (const [main, side] of [[attackerId, 'attacker'], [defenderId, 'defender']]) {
    for (const v of await realm.directVassals(db, main)) {
      if ([attackerId, defenderId].includes(v.id)) continue;
      await db.query('INSERT INTO war_calls (war_id, house_id, side, kind, due_at) VALUES ($1, $2, $3, $4, $5)', [war.id, v.id, side, 'vassal', new Date(now.getTime() + WAR.callHours * HOUR)]);
      await realmService.notifyHouse(db, v.id, 'war.called_vassal', { war: Number(war.id) });
    }
    const { rows: allies } = await db.query(
      'SELECT CASE WHEN a_house_id = $1 THEN b_house_id ELSE a_house_id END AS id FROM alliances WHERE a_house_id = $1 OR b_house_id = $1',
      [main]
    );
    for (const a of allies) {
      if ([attackerId, defenderId].includes(a.id)) continue;
      await db.query('INSERT INTO war_calls (war_id, house_id, side, kind, due_at) VALUES ($1, $2, $3, $4, $5)', [war.id, a.id, side, 'ally', new Date(now.getTime() + WAR.callHours * HOUR)]);
      await realmService.notifyHouse(db, a.id, 'war.called_ally', { war: Number(war.id) });
    }
  }
  await events.scheduleEvent(db, { type: TICK_EVENT, dueAt: new Date(now.getTime() + WAR.tickMinutes * 60 * 1000), payload: { warId: Number(war.id) } });
  await realmService.notifyHouse(db, defenderId, 'war.declared_on_you', { war: Number(war.id), territory: t.name_ru });
  await worldFeed.onWarDeclared(db, war, t);
  return war;
}

/** Ответить на призыв (вассал или союзник). */
async function respondCall(db, houseId, callId, join) {
  const { rows: [c] } = await db.query('SELECT * FROM war_calls WHERE id = $1 FOR UPDATE', [callId]);
  if (!c || c.status !== 'pending' || c.house_id !== houseId) throw new WarError('not_pending');
  const war = await getWar(db, c.war_id);
  if (war.status !== 'active') throw new WarError('not_pending');
  if (!join) {
    await db.query('UPDATE war_calls SET status = $2 WHERE id = $1', [c.id, c.kind === 'vassal' ? 'refused' : 'declined']);
    if (c.kind === 'vassal') await refuseService(db, war, c);
    return false;
  }
  await db.query("INSERT INTO war_participants (war_id, house_id, side, role) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [c.war_id, houseId, c.side, c.kind]);
  await db.query("UPDATE war_calls SET status = 'joined' WHERE id = $1", [c.id]);
  return true;
}

/** Вассал не пришёл на службу — у господина повод «неуплата службы». */
async function refuseService(db, war, call) {
  const liege = call.side === 'attacker' ? war.attacker_house_id : war.defender_house_id;
  await db.query("INSERT INTO casus_belli (house_id, against_house_id, reason) VALUES ($1, $2, 'service')", [liege, call.house_id]);
}

async function pendingCalls(db, houseId) {
  const { rows } = await db.query("SELECT * FROM war_calls WHERE house_id = $1 AND status = 'pending' ORDER BY id", [houseId]);
  return rows;
}

/** Слаймы стороны на территории цели (живые). */
async function presence(db, war, side) {
  const { rows } = await db.query(
    `SELECT s.id FROM slimes s JOIN cells c ON c.q = s.q AND c.r = s.r
       JOIN war_participants p ON p.house_id = s.house_id AND p.war_id = $1 AND p.side = $2
      WHERE c.territory_id = $3 AND s.state <> 'dead'`,
    [war.id, side, war.target_territory_id]
  );
  return rows.length;
}

async function end(db, war, outcome, now, extra = {}) {
  await db.query("UPDATE wars SET status = 'ended', outcome = $2, ended_at = $3 WHERE id = $1", [war.id, outcome, now]);
  await db.query("UPDATE war_calls SET status = 'declined' WHERE war_id = $1 AND status = 'pending'", [war.id]);
  const winnerSide = ['captured'].includes(outcome) ? 'attacker' : outcome === 'peace' ? null : 'defender';
  for (const h of [war.attacker_house_id, war.defender_house_id]) {
    await realmService.notifyHouse(db, h, `war.end_${outcome}`, { war: Number(war.id) }, extra);
  }
  await worldFeed.onWarEnd(db, war, outcome);
  return winnerSide;
}

/** Что переходит победителю вместе с землёй: { territory, kinds: { вид: сколько } } — шалаши остаются хозяевам. */
async function spoilsOf(db, territoryId) {
  const { rows: [t] } = await db.query('SELECT name_ru, name_en FROM territories WHERE id = $1', [territoryId]);
  const { rows } = await db.query(
    `SELECT kind, count(*)::int AS n FROM buildings
      WHERE territory_id = $1 AND status IN ('active', 'neglected', 'site') AND kind <> 'hut' AND upgrade_of IS NULL GROUP BY kind ORDER BY kind`,
    [territoryId]
  );
  return { territory: { ru: t?.name_ru, en: t?.name_en }, kinds: Object.fromEntries(rows.map((r) => [r.kind, r.n])) };
}

/** Усадьба цели разрушена: территория — нападающему на срок закрепления. Обеим сторонам — что отошло. */
async function capture(db, war, now) {
  const spoils = await spoilsOf(db, war.target_territory_id);
  await realmService.transferTerritory(db, war.target_territory_id, war.attacker_house_id, now);
  await db.query('UPDATE territories SET hold_until = $2 WHERE id = $1', [war.target_territory_id, new Date(now.getTime() + WAR.holdDays * DAY)]);
  if (war.casus === 'rebellion') {
    const knowledge = require('./knowledgeService');
    const oldRuler = await knowledge.rulerOf(db, war.attacker_house_id);
    await db.query('UPDATE houses SET liege_house_id = NULL, tax_rate = 0 WHERE id = $1', [war.attacker_house_id]);
    await knowledge.rebelCopies(db, war.attacker_house_id, oldRuler);
    await realm.recomputeTitles(db);
  }
  await worldFeed.announceTitles(db); // земля перешла — титулы могли смениться
  const kinds = Object.entries(spoils.kinds);
  await end(db, war, 'captured', now, {
    localized: { territory: spoils.territory },
    lines: kinds.length ? [{ key: 'war.spoils' }, ...kinds.map(([kind, n]) => ({ key: 'war.spoils_item', params: { n }, keys: { kind: `building.${kind}` } }))] : []
  });
  return spoils;
}

/** Война на территории клетки слайма, где его род нападает. */
async function siegeWarAt(db, slime) {
  const { rows } = await db.query(
    `SELECT w.* FROM wars w JOIN war_participants p ON p.war_id = w.id AND p.house_id = $1 AND p.side = 'attacker'
       JOIN cells c ON c.territory_id = w.target_territory_id AND c.q = $2 AND c.r = $3
      WHERE w.status = 'active' LIMIT 1`,
    [slime.house_id, slime.q, slime.r]
  );
  return rows[0] || null;
}

/** Усадьба цели (её и осаждают). */
async function targetManor(db, war) {
  const { rows } = await db.query(
    "SELECT * FROM buildings WHERE territory_id = $1 AND kind = 'manor' AND status IN ('active', 'neglected') LIMIT 1",
    [war.target_territory_id]
  );
  return rows[0] || null;
}

/**
 * Удар осады (по окончании занятия «Осада»): пока на цели нет слаймов защитника.
 * @returns {{ damage, left, captured, territory? }|null}
 */
async function siegeHit(db, war, practiceValue, now) {
  if (war.status !== 'active') return null;
  if (await presence(db, war, 'defender')) return { damage: 0, left: null, captured: false, blocked: true };
  const manor = await targetManor(db, war);
  if (!manor) return null;
  const fortified = await require('./knowledgeService').has(db, manor.house_id, 'fortifications');
  const damage = Math.round((WAR.siege.base + practiceValue * WAR.siege.perPractice) * (fortified ? SCIENCE.effects.fortificationsFactor : 1));
  const left = Math.max(0, Number(manor.durability) - damage);
  if (left > 0) {
    await db.query('UPDATE buildings SET durability = $2 WHERE id = $1', [manor.id, left]);
    return { damage, left, captured: false };
  }
  await db.query("UPDATE buildings SET durability = 0, status = 'ruined' WHERE id = $1", [manor.id]);
  await require('./seatService').dropUpgrade(db, manor.id, now); // улучшение без усадьбы не строится (GDD §3.9.3a)
  const spoils = await capture(db, war, now);
  return { damage, left: 0, captured: true, territory: spoils.territory };
}

/** Мир: предлагает и подтверждает главная сторона; обе согласны — война окончена. */
async function proposePeace(db, houseId, warId, now) {
  const war = await getWar(db, warId, { forUpdate: true });
  if (!war || war.status !== 'active') throw new WarError('not_pending');
  const field = war.attacker_house_id === houseId ? 'peace_attacker' : war.defender_house_id === houseId ? 'peace_defender' : null;
  if (!field) throw new WarError('not_main');
  await db.query(`UPDATE wars SET ${field} = true WHERE id = $1`, [war.id]);
  const fresh = await getWar(db, war.id);
  if (fresh.peace_attacker && fresh.peace_defender) {
    await end(db, fresh, 'peace', now);
    return true;
  }
  const other = field === 'peace_attacker' ? war.defender_house_id : war.attacker_house_id;
  await realmService.notifyHouse(db, other, 'war.peace_offer', { war: Number(war.id) });
  return false;
}

/**
 * Ход войны раз в час (worker): присутствие нападающих, «армия выбита», оплата дня,
 * истёкшие призывы вассалов.
 */
async function handleTickEvent(db, event, now) {
  const war = await getWar(db, event.payload.warId, { forUpdate: true });
  if (!war || war.status !== 'active') return 'stale';
  if (await presence(db, war, 'attacker')) {
    await db.query('UPDATE wars SET last_presence_at = $2 WHERE id = $1', [war.id, now]);
  } else if (now.getTime() - new Date(war.last_presence_at).getTime() >= WAR.knockedOutHours * HOUR) {
    await end(db, war, 'knocked_out', now);
    return 'knocked_out';
  }
  const dueDay = Math.floor((now.getTime() - new Date(war.started_at).getTime()) / DAY) + 1;
  for (let d = war.day + 1; d <= dueDay; d++) {
    if (!(await treasury.take(db, war.attacker_house_id, WAR.cost.coin, dayCost(d)))) {
      await end(db, war, 'exhausted', now);
      return 'exhausted';
    }
    await db.query('UPDATE wars SET day = $2 WHERE id = $1', [war.id, d]);
  }
  const { rows: overdue } = await db.query("SELECT * FROM war_calls WHERE war_id = $1 AND status = 'pending' AND due_at <= $2", [war.id, now]);
  for (const c of overdue) {
    await db.query("UPDATE war_calls SET status = $2 WHERE id = $1", [c.id, c.kind === 'vassal' ? 'refused' : 'declined']);
    if (c.kind === 'vassal') await refuseService(db, war, c);
  }
  await events.scheduleEvent(db, { type: TICK_EVENT, dueAt: new Date(now.getTime() + WAR.tickMinutes * 60 * 1000), payload: { warId: Number(war.id) } });
  return 'done';
}

/** Союз двух родов (по взаимному согласию — через предложение в «👑 Страна»). */
async function makeAlliance(db, a, b) {
  const [x, y] = [a, b].sort((m, n) => m - n);
  await db.query('INSERT INTO alliances (a_house_id, b_house_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [x, y]);
}

async function alliesOf(db, houseId) {
  const { rows } = await db.query(
    'SELECT CASE WHEN a_house_id = $1 THEN b_house_id ELSE a_house_id END AS id FROM alliances WHERE a_house_id = $1 OR b_house_id = $1',
    [houseId]
  );
  return rows.map((r) => r.id);
}

module.exports = {
  WarError, TICK_EVENT, dayCost, getWar, sideOf, atWar, activeWarsOf, availableCasus, declare, respondCall, pendingCalls,
  presence, capture, siegeWarAt, targetManor, siegeHit, proposePeace, handleTickEvent, makeAlliance, alliesOf
};
