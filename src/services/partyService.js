'use strict';

// Отряд (GDD §3.12.4; техдизайн слоя 9, §3): до 5 слаймов, можно разных родов. Командир ведёт —
// участники на его клетке идут следом. Охранник отряда перехватывает нападение на соседа.
// Функции — в транзакции вызывающего.

const players = require('../repositories/players');
const events = require('../repositories/events');
const { PARTY } = require('../constants/war');

class PartyError extends Error {
  constructor(code) {
    super(code);
    this.code = code; // not_found | in_party | full | not_leader | not_pending | not_yours | no_party
  }
}

async function membershipOf(db, slimeId) {
  const { rows } = await db.query('SELECT * FROM party_members WHERE slime_id = $1', [slimeId]);
  return rows[0] || null;
}

async function membersOf(db, partyId) {
  const { rows } = await db.query(
    'SELECT m.*, s.name, s.house_id, s.q, s.r, s.state, s.activity FROM party_members m JOIN slimes s ON s.id = m.slime_id WHERE m.party_id = $1 ORDER BY m.joined_at',
    [partyId]
  );
  return rows;
}

async function getParty(db, partyId) {
  const { rows } = await db.query('SELECT * FROM parties WHERE id = $1', [partyId]);
  return rows[0] || null;
}

/** Создать отряд (слайм — командир) или вернуть свой. */
async function ensureParty(db, slime) {
  const m = await membershipOf(db, slime.id);
  if (m) return getParty(db, m.party_id);
  const { rows: [p] } = await db.query('INSERT INTO parties (leader_slime_id) VALUES ($1) RETURNING *', [slime.id]);
  await db.query('INSERT INTO party_members (slime_id, party_id) VALUES ($1, $2)', [slime.id, p.id]);
  return p;
}

/** Позвать слайма в отряд (зовёт командир). */
async function invite(db, leader, targetSlimeId) {
  const target = await players.getSlime(db, targetSlimeId);
  if (!target) throw new PartyError('not_found');
  if (await membershipOf(db, target.id)) throw new PartyError('in_party');
  const p = await ensureParty(db, leader);
  if (p.leader_slime_id !== leader.id) throw new PartyError('not_leader');
  if ((await membersOf(db, p.id)).length >= PARTY.maxSize) throw new PartyError('full');
  const { rows: [inv] } = await db.query('INSERT INTO party_invites (party_id, slime_id) VALUES ($1, $2) RETURNING *', [p.id, target.id]);
  const owner = await players.getSlimeOwner(db, target.id);
  await events.enqueueMessage(db, {
    chatId: owner.user_id,
    payload: { key: 'party.invited', slimeId: target.id, params: { name: target.name, leader: leader.name }, buttons: [{ key: 'party.btn_open', data: 'pt:o' }] }
  });
  return inv;
}

/** Ответить на приглашение — род слайма, которого позвали. */
async function respond(db, houseId, inviteId, accept) {
  const { rows: [inv] } = await db.query('SELECT * FROM party_invites WHERE id = $1 FOR UPDATE', [inviteId]);
  if (!inv || inv.status !== 'pending') throw new PartyError('not_pending');
  const s = await players.getSlime(db, inv.slime_id);
  if (s.house_id !== houseId) throw new PartyError('not_yours');
  if (!accept) {
    await db.query("UPDATE party_invites SET status = 'declined' WHERE id = $1", [inv.id]);
    return false;
  }
  if (await membershipOf(db, s.id)) throw new PartyError('in_party');
  if ((await membersOf(db, inv.party_id)).length >= PARTY.maxSize) throw new PartyError('full');
  await db.query('INSERT INTO party_members (slime_id, party_id) VALUES ($1, $2)', [s.id, inv.party_id]);
  await db.query("UPDATE party_invites SET status = 'accepted' WHERE id = $1", [inv.id]);
  return true;
}

async function pendingForHouse(db, houseId) {
  const { rows } = await db.query(
    `SELECT i.*, s.name AS slime_name, l.name AS leader_name FROM party_invites i
       JOIN slimes s ON s.id = i.slime_id JOIN parties p ON p.id = i.party_id JOIN slimes l ON l.id = p.leader_slime_id
      WHERE i.status = 'pending' AND s.house_id = $1 ORDER BY i.id`,
    [houseId]
  );
  return rows;
}

/** Выйти из отряда; командир уходит — отряд распускается. */
async function leave(db, slime) {
  const m = await membershipOf(db, slime.id);
  if (!m) throw new PartyError('no_party');
  const p = await getParty(db, m.party_id);
  if (p.leader_slime_id === slime.id) {
    await db.query('DELETE FROM party_members WHERE party_id = $1', [p.id]);
    await db.query("UPDATE party_invites SET status = 'declined' WHERE party_id = $1 AND status = 'pending'", [p.id]);
  } else {
    await db.query('DELETE FROM party_members WHERE slime_id = $1', [slime.id]);
  }
}

async function toggleGuard(db, slime) {
  const m = await membershipOf(db, slime.id);
  if (!m) throw new PartyError('no_party');
  await db.query('UPDATE party_members SET guard = NOT guard WHERE slime_id = $1', [slime.id]);
  return !m.guard;
}

/** Участники отряда командира на его клетке, свободные (стоят или идут) — идут следом. */
async function followers(db, leader) {
  const m = await membershipOf(db, leader.id);
  if (!m) return [];
  const p = await getParty(db, m.party_id);
  if (p.leader_slime_id !== leader.id) return [];
  return (await membersOf(db, p.id)).filter((x) => x.slime_id !== leader.id && x.q === leader.q && x.r === leader.r
    && x.state !== 'dead' && (!x.activity || x.activity.type === 'move'));
}

/**
 * Охранник, который примет бой вместо жертвы: охранник того же отряда на той же клетке,
 * свободный, не из рода нападающего. @returns {object|null} слайм-охранник
 */
async function interceptor(db, victim, attackerHouseId) {
  const m = await membershipOf(db, victim.id);
  if (!m) return null;
  const guard = (await membersOf(db, m.party_id)).find((x) => x.guard && x.slime_id !== victim.id && x.q === victim.q && x.r === victim.r
    && x.state !== 'dead' && (!x.activity || x.activity.type === 'move') && x.house_id !== attackerHouseId);
  return guard ? players.getSlime(db, guard.slime_id) : null;
}

module.exports = { PartyError, membershipOf, membersOf, getParty, ensureParty, invite, respond, pendingForHouse, leave, toggleGuard, followers, interceptor };
