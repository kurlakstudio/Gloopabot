'use strict';

// Страны (GDD §3.8.2–3.8.4; техдизайн слоя 9, §2): присяга и приглашение в страну, налог,
// передача земли, конфискация господину. Функции — в транзакции вызывающего.

const realm = require('../repositories/realm');
const land = require('../repositories/land');
const events = require('../repositories/events');
const { TAX, ALLIANCE } = require('../constants/realm');
const { SCIENCE } = require('../constants/science');

class RealmError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // not_found | self | has_liege | cycle | not_pending | not_yours | not_vassal | bad_rate | already_sent | already_allied | not_allied | already_ending | common_war | no_realm | target_no_realm
  }
}

/** extra — прочие части сообщения (localized, lines…). */
async function notifyHouse(db, houseId, key, params = {}, extra = {}) {
  const { rows: [h] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [houseId]);
  if (h) await events.enqueueMessage(db, { chatId: h.user_id, payload: { key, params, buttons: [{ key: 'realm.btn_open', data: 'rl:o' }], ...extra } });
}

/**
 * Предложить вассалитет. kind: oath — род from просит принять его вассалом рода to;
 * invite — род from зовёт род to к себе в вассалы.
 */
async function propose(db, fromHouseId, toHouseId, kind) {
  if (!toHouseId) throw new RealmError('not_found');
  if (fromHouseId === toHouseId) throw new RealmError('self');
  // Союз хранится как присяга: предложивший — в vassal_house_id, адресат (кто отвечает) — в
  // liege_house_id; так его читают respond, pendingFor и экран страны. Баг 2026-12-23: союз
  // записывался как приглашение — «Принять» видел сам предложивший и заключал союз за другого.
  const asks = kind === 'oath' || kind === 'alliance';
  const vassal = asks ? fromHouseId : toHouseId;
  const liege = asks ? toHouseId : fromHouseId;
  // Союз (слой 9b) — не вассалитет: проверки пирамиды не нужны.
  if (kind !== 'alliance') await check(db, vassal, liege);
  // Страна начинается с земли (GDD §3.8.4): союз — только со страной у обоих.
  if (kind === 'alliance' && !(await realm.hasRealm(db, fromHouseId))) throw new RealmError('no_realm');
  if (kind === 'alliance' && !(await realm.hasRealm(db, toHouseId))) throw new RealmError('target_no_realm');
  // Присягают только барону или выше, и только барон или выше зовёт вассалов (GDD §3.8.3–3.8.4):
  // рыцарь и безземельный род вассалов не держат.
  if (kind === 'invite' && !(await realm.hasTitle(db, fromHouseId))) throw new RealmError('no_title');
  if (kind === 'oath' && !(await realm.hasTitle(db, toHouseId))) throw new RealmError('target_no_title');
  if (kind === 'alliance') {
    const a = await allianceOf(db, fromHouseId, toHouseId);
    if (a && !a.ending_at) throw new RealmError('already_allied');
  }
  // То же предложение уже ждёт ответа — второе письмо адресату не нужно.
  const { rows: same } = await db.query(
    "SELECT 1 FROM realm_invites WHERE status = 'pending' AND kind = $3 AND vassal_house_id = $1 AND liege_house_id = $2 LIMIT 1", [vassal, liege, kind]
  );
  if (same.length) throw new RealmError('already_sent');
  const { rows: [inv] } = await db.query(
    'INSERT INTO realm_invites (vassal_house_id, liege_house_id, kind) VALUES ($1, $2, $3) RETURNING *',
    [vassal, liege, kind]
  );
  await notifyHouse(db, toHouseId, `realm.${kind}_offer`, { from: await realm.houseLabelParam(db, fromHouseId) });
  return inv;
}

/** Вассал независим, а господин — не в его поддереве (иначе цикл). */
async function check(db, vassalId, liegeId) {
  const v = await realm.getHouse(db, vassalId, { forUpdate: true });
  if (!v) throw new RealmError('not_found');
  if (v.liege_house_id) throw new RealmError('has_liege'); // выйти из страны можно только войной (9b)
  const chain = await realm.liegeChain(db, liegeId);
  if (liegeId === vassalId || chain.some((h) => h.id === vassalId)) throw new RealmError('cycle');
}

/** Ответить на предложение (отвечает тот, кому оно пришло). */
async function respond(db, houseId, inviteId, accept) {
  const { rows: [inv] } = await db.query('SELECT * FROM realm_invites WHERE id = $1 FOR UPDATE', [inviteId]);
  if (!inv || inv.status !== 'pending') throw new RealmError('not_pending');
  const addressee = ['oath', 'alliance'].includes(inv.kind) ? inv.liege_house_id : inv.vassal_house_id;
  if (addressee !== houseId) throw new RealmError('not_yours');
  if (!accept) {
    await db.query("UPDATE realm_invites SET status = 'declined' WHERE id = $1", [inv.id]);
    return false;
  }
  if (inv.kind === 'alliance') {
    const [x, y] = [inv.vassal_house_id, inv.liege_house_id].sort((m, n) => m - n);
    // Союз на расторжении по обоюдному согласию остаётся в силе.
    await db.query('INSERT INTO alliances (a_house_id, b_house_id) VALUES ($1, $2) ON CONFLICT (a_house_id, b_house_id) DO UPDATE SET ending_at = NULL', [x, y]);
    await db.query("UPDATE realm_invites SET status = 'accepted' WHERE id = $1", [inv.id]);
    await notifyHouse(db, inv.vassal_house_id, 'realm.alliance_made', { by: await realm.houseLabelParam(db, houseId) });
    await require('./worldFeedService').onAlliance(db, inv.vassal_house_id, inv.liege_house_id);
    return true;
  }
  await check(db, inv.vassal_house_id, inv.liege_house_id);
  // Пока ждали ответа, господин мог потерять титул — присягают только барону или выше.
  if (!(await realm.hasTitle(db, inv.liege_house_id))) {
    throw new RealmError(inv.kind === 'oath' ? 'no_title' : 'target_no_title');
  }
  const knight = !(await realm.ownsLand(db, inv.vassal_house_id)); // без земли — рыцарь (GDD §3.8.3)
  await db.query('UPDATE houses SET liege_house_id = $2, tax_rate = 0 WHERE id = $1', [inv.vassal_house_id, inv.liege_house_id]);
  // Знания рода добавляются стране (слой 9c): вассал был правителем своей «страны».
  const knowledge = require('./knowledgeService');
  await knowledge.mergeInto(db, inv.vassal_house_id, await knowledge.rulerOf(db, inv.liege_house_id));
  await db.query("UPDATE realm_invites SET status = 'accepted' WHERE id = $1", [inv.id]);
  await realm.recomputeTitles(db);
  const feed = require('./worldFeedService');
  await feed.onOath(db, inv.vassal_house_id, inv.liege_house_id, { knight });
  await feed.announceTitles(db);
  const other = inv.kind === 'oath' ? inv.vassal_house_id : inv.liege_house_id;
  await notifyHouse(db, other, 'realm.accepted', { by: await realm.houseLabelParam(db, houseId) });
  return true;
}

const ALLIANCE_END_EVENT = 'realm.alliance_end';
const HOUR = 60 * 60 * 1000;

async function allianceOf(db, a, b, { forUpdate = false } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM alliances WHERE a_house_id = $1 AND b_house_id = $2${forUpdate ? ' FOR UPDATE' : ''}`, [a, b].map(Number).sort((m, n) => m - n)
  );
  return rows[0] || null;
}

/** Воюют ли роды сейчас на одной стороне одной войны. */
async function commonWar(db, a, b) {
  const { rows } = await db.query(
    `SELECT 1 FROM war_participants x JOIN war_participants y ON y.war_id = x.war_id AND y.side = x.side JOIN wars w ON w.id = x.war_id
      WHERE w.status = 'active' AND x.house_id = $1 AND y.house_id = $2 LIMIT 1`, [a, b]
  );
  return rows.length > 0;
}

/**
 * Расторгнуть союз (GDD §3.8.5, решение владельца 2026-12-25): решает одна сторона, союз кончается
 * через ALLIANCE.endHours; во время общей войны нельзя. @returns {Date} когда кончится
 */
async function breakAlliance(db, houseId, otherId, now) {
  const a = await allianceOf(db, houseId, otherId, { forUpdate: true });
  if (!a) throw new RealmError('not_allied');
  if (a.ending_at) throw new RealmError('already_ending');
  if (await commonWar(db, houseId, otherId)) throw new RealmError('common_war');
  const at = new Date(now.getTime() + ALLIANCE.endHours * HOUR);
  await db.query('UPDATE alliances SET ending_at = $3 WHERE a_house_id = $1 AND b_house_id = $2', [a.a_house_id, a.b_house_id, at]);
  await events.scheduleEvent(db, { type: ALLIANCE_END_EVENT, dueAt: at, payload: { a: a.a_house_id, b: a.b_house_id } });
  await notifyHouse(db, otherId, 'realm.alliance_ending', { by: await realm.houseLabelParam(db, houseId), hours: ALLIANCE.endHours });
  return at;
}

/** Срок расторжения вышел. Союз восстановлен — ничего; идёт общая война — ждём её конца. */
async function handleAllianceEnd(db, event, now) {
  const { a, b } = event.payload;
  const al = await allianceOf(db, a, b, { forUpdate: true });
  if (!al?.ending_at || new Date(al.ending_at) > now) return 'cancelled';
  if (await commonWar(db, a, b)) {
    await events.scheduleEvent(db, { type: ALLIANCE_END_EVENT, dueAt: new Date(now.getTime() + HOUR), payload: { a, b } });
    return 'done';
  }
  await db.query('DELETE FROM alliances WHERE a_house_id = $1 AND b_house_id = $2', [a, b]);
  await notifyHouse(db, a, 'realm.alliance_ended', { house: await realm.houseLabelParam(db, b) });
  await notifyHouse(db, b, 'realm.alliance_ended', { house: await realm.houseLabelParam(db, a) });
  return 'done';
}

/**
 * Рыцарь разрывает присягу (GDD §3.8.4): свободно, без войны — воевать за выход ему нечем.
 * Род с землёй выходит только войной.
 */
async function leave(db, houseId) {
  const h = await realm.getHouse(db, houseId, { forUpdate: true });
  if (!h?.liege_house_id) throw new RealmError('no_liege');
  if (await realm.ownsLand(db, houseId)) throw new RealmError('not_knight');
  await db.query('UPDATE houses SET liege_house_id = NULL, tax_rate = 0 WHERE id = $1', [houseId]);
  await realm.recomputeTitles(db);
  await notifyHouse(db, h.liege_house_id, 'realm.knight_left', { house: await realm.houseLabelParam(db, houseId) });
  return h.liege_house_id;
}

/** Господин отпускает рыцаря (GDD §3.8.4). Вассала с землёй отпустить нельзя — он уходит только войной. */
async function release(db, liegeId, vassalId) {
  const v = await realm.getHouse(db, vassalId, { forUpdate: true });
  if (!v || v.liege_house_id !== liegeId) throw new RealmError('not_vassal');
  if (await realm.ownsLand(db, vassalId)) throw new RealmError('not_knight');
  await db.query('UPDATE houses SET liege_house_id = NULL, tax_rate = 0 WHERE id = $1', [vassalId]);
  await realm.recomputeTitles(db);
  await notifyHouse(db, vassalId, 'realm.knight_released', { house: await realm.houseLabelParam(db, liegeId) });
}

async function pendingFor(db, houseId) {
  const { rows } = await db.query(
    `SELECT * FROM realm_invites WHERE status = 'pending'
        AND ((kind IN ('oath', 'alliance') AND liege_house_id = $1) OR (kind = 'invite' AND vassal_house_id = $1)) ORDER BY id`,
    [houseId]
  );
  return rows;
}

/** Ставка налога прямому вассалу (задаёт господин). */
async function setTax(db, liegeId, vassalId, rate) {
  if (!TAX.rates.includes(rate)) throw new RealmError('bad_rate');
  const max = (await require('./knowledgeService').has(db, liegeId, 'tax_law')) ? SCIENCE.effects.taxMax.tax_law : SCIENCE.effects.taxMax.base;
  if (rate > max) throw new RealmError('bad_rate');
  const v = await realm.getHouse(db, vassalId, { forUpdate: true });
  if (!v || v.liege_house_id !== liegeId) throw new RealmError('not_vassal');
  await db.query('UPDATE houses SET tax_rate = $2 WHERE id = $1', [vassalId, rate]);
  await notifyHouse(db, vassalId, 'realm.tax_set', { rate });
}

/**
 * Налог с добычи на земле вассала: сколько из quantity уходит господину (дробь — шансом).
 * @returns {{ liegeId, tax }|null}
 */
async function taxOn(db, territory, gathererHouseId, quantity, random) {
  if (!territory?.owner_house_id || territory.owner_house_id !== gathererHouseId) return null;
  const h = await realm.getHouse(db, gathererHouseId);
  if (!h?.liege_house_id || !h.tax_rate) return null;
  const raw = (quantity * h.tax_rate) / 100;
  const tax = Math.min(quantity, Math.floor(raw) + (random() < raw - Math.floor(raw) ? 1 : 0));
  return tax > 0 ? { liegeId: h.liege_house_id, tax } : null;
}

/** Передать территорию роду со всеми постройками (конфискация, аукцион). */
async function transferTerritory(db, territoryId, houseId, now) {
  await land.setOwner(db, territoryId, houseId, now);
  await db.query(
    // Своё название (GDD §3.9.8) давал прежний владелец — новому оно не достаётся.
    "UPDATE buildings SET name = CASE WHEN house_id = $2 THEN name END, renames = CASE WHEN house_id = $2 THEN renames ELSE 0 END, house_id = $2 WHERE territory_id = $1 AND status NOT IN ('ruined', 'cancelled') AND kind <> 'hut'",
    [territoryId, houseId]
  );
  // Усадьба и дом рода — бесплатно только своему роду; снявшие место за плату остаются до срока.
  await db.query(
    `DELETE FROM shelters sh USING buildings b, slimes s
      WHERE sh.building_id = b.id AND b.territory_id = $1 AND b.kind IN ('house_home', 'manor') AND sh.paid_until IS NULL
        AND s.id = sh.slime_id AND s.house_id <> $2`,
    [territoryId, houseId]
  );
}

/** Правитель потерял страну: его прямые вассалы становятся независимыми. */
async function releaseVassals(db, houseId) {
  const vassals = await realm.directVassals(db, houseId);
  // Распад страны: каждый бывший прямой вассал получает копию знаний (слой 9c).
  await require('./knowledgeService').collapseCopies(db, houseId, vassals.map((v) => v.id));
  await db.query('UPDATE houses SET liege_house_id = NULL, tax_rate = 0 WHERE liege_house_id = $1', [houseId]);
  for (const v of vassals) await notifyHouse(db, v.id, 'realm.independent', {});
  if (vassals.length) {
    await realm.recomputeTitles(db);
    await require('./worldFeedService').announceTitles(db);
  }
  return vassals.length;
}

module.exports = {
  allianceOf, RealmError, ALLIANCE_END_EVENT, breakAlliance, handleAllianceEnd, propose, respond, pendingFor, setTax, taxOn, transferTerritory, releaseVassals, notifyHouse, leave, release
};
