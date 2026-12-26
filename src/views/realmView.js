'use strict';

// Read-модель экрана «🏳 Страна» (GDD §3.8.3–3.8.5, §3.11, §3.12.4, §6.3, §13.8): страна рода (господин,
// правитель, титулы, вассалы и рыцари, налоги, предложения, союзники), наука страны, войны и поводы,
// отряд слайма, ПК (на кого напасть на клетке, разбой, текущий бой слайма со слаймом). Числа и ключи —
// без текста; имена территорий — данные мира ({ ru, en }).

const players = require('../repositories/players');
const realm = require('../repositories/realm');
const land = require('../repositories/land');
const world = require('../repositories/world');
const realmService = require('../services/realmService');
const knowledgeService = require('../services/knowledgeService');
const houseService = require('../services/houseService');
const war = require('../services/warService');
const politics = require('../services/politicsService');
const party = require('../services/partyService');
const { TAX } = require('../constants/realm');
const { WAR, PARTY } = require('../constants/war');
const { KNOWLEDGE, SCIENCE } = require('../constants/science');
const { COMBAT } = require('../constants/monsters');
const { peaceAt } = require('../services/realmPeace');
const renames = require('../services/renameService');
const seatService = require('../services/seatService');
const { resolveSlime, unlockedFor, tutorialOf, slimeCore, freeForWork } = require('./common');

const named = (ru, en) => ({ ru: ru ?? null, en: en ?? null });
const iso = (d) => (d ? new Date(d).toISOString() : null);

/** Род для экрана: id и имя (null — безфамильный). */
async function houseOf(db, id) {
  if (id == null) return null;
  const h = await realm.getHouse(db, id);
  return h ? { id: Number(h.id), name: h.name || null } : null;
}

// ── Страна (GDD §3.8.3–3.8.4) ──────────────────────────────────────────────────

/** «Выкуп земель» (GDD §3.9.3a) для сайта; null — нет ни титула, ни замка. */
function buyoutView(b) {
  return b && {
    ...b, nextAt: iso(b.nextAt),
    lands: b.lands.map((x) => ({ id: Number(x.id), name: named(x.name_ru, x.name_en), district: named(x.district_ru, x.district_en) }))
  };
}

async function realmOf(db, houseId, now = new Date()) {
  const h = await realm.getHouse(db, houseId);
  const hasRealm = await realm.hasRealm(db, houseId);
  const chain = await realm.liegeChain(db, houseId);
  const pending = [];
  for (const inv of await realmService.pendingFor(db, houseId)) {
    const from = ['oath', 'alliance'].includes(inv.kind) ? inv.vassal_house_id : inv.liege_house_id;
    pending.push({ id: Number(inv.id), kind: inv.kind, from: await houseOf(db, from) });
  }
  const out = {
    hasRealm, knight: hasRealm && await realm.isKnight(db, houseId), hasTitle: hasRealm && await realm.hasTitle(db, houseId),
    country: hasRealm ? await realm.realmName(db, houseId) : null, ruler: !h.liege_house_id,
    liege: chain.length ? { ...(await houseOf(db, chain[0].id)), rate: Number(h.tax_rate) || 0 } : null,
    top: chain.length ? await houseOf(db, chain[chain.length - 1].id) : null,
    pending, nameRules: await renames.rules(db, houseId, 0)
  };
  if (!hasRealm) return { ...out, titles: [], vassals: [], allies: [], taxRates: [], buyout: null };
  // Титулы от старшего, с ценой нового имени владения (GDD §4.2).
  const titles = (await renames.lands(db, houseId)).map((u) => ({ kind: u.kind, id: u.id, name: named(u.name_ru, u.name_en), price: u.price }));
  const vassals = [];
  for (const v of await realm.directVassals(db, houseId)) {
    vassals.push({ ...(await houseOf(db, v.id)), knight: !(await realm.ownsLand(db, v.id)), rate: Number(v.tax_rate) || 0 });
  }
  const allies = (await politics.alliancesOf(db, houseId)).map((a) => ({ id: a.id, name: a.name, endingAt: iso(a.endingAt) }));
  const max = (await knowledgeService.has(db, houseId, 'tax_law')) ? SCIENCE.effects.taxMax.tax_law : SCIENCE.effects.taxMax.base;
  return { ...out, titles, vassals, allies, taxRates: TAX.rates.filter((r) => r <= max), buyout: buyoutView(await seatService.buyoutOf(db, houseId, now)) };
}

// ── Наука (слой 9c) ───────────────────────────────────────────────────────────

async function scienceOf(db, houseId) {
  const known = [];
  for (const k of await knowledgeService.knownOf(db, houseId)) known.push({ key: k.knowledge, by: await houseOf(db, k.opened_by_house_id), at: iso(k.at) });
  const progress = await knowledgeService.progressOf(db, houseId);
  return {
    known,
    available: (await knowledgeService.available(db, houseId)).map((key) => ({ key, branch: KNOWLEDGE[key].branch, tier: KNOWLEDGE[key].tier, have: Number(progress[key]) || 0, need: SCIENCE.cost[KNOWLEDGE[key].tier] })),
    all: Object.entries(KNOWLEDGE).map(([key, k]) => ({ key, branch: k.branch, tier: k.tier }))
  };
}

// ── Война (GDD §3.8.5) ────────────────────────────────────────────────────────

async function territoryNamed(db, id) {
  const t = await land.getTerritory(db, id);
  return t ? { id: Number(t.id), name: named(t.name_ru, t.name_en) } : null;
}

async function warsOf(db, slime, now) {
  const houseId = slime.house_id;
  const wars = [];
  for (const w of await war.activeWarsOf(db, houseId)) {
    const enemy = w.side === 'attacker' ? w.defender_house_id : w.attacker_house_id;
    wars.push({
      id: Number(w.id), side: w.side, role: w.role, casus: w.casus, enemy: await houseOf(db, enemy), target: await territoryNamed(db, w.target_territory_id),
      day: Number(w.day), nextCost: war.dayCost(Number(w.day) + 1), knockedOutAt: iso(new Date(new Date(w.last_presence_at).getTime() + WAR.knockedOutHours * 3600 * 1000))
    });
  }
  const calls = [];
  for (const c of await war.pendingCalls(db, houseId)) calls.push({ id: Number(c.id), warId: Number(c.war_id), kind: c.kind, side: c.side });
  const casus = [];
  for (const o of await war.availableCasus(db, houseId)) {
    const { rows } = await db.query('SELECT id, name_ru, name_en FROM territories WHERE owner_house_id = $1 ORDER BY id', [o.againstHouseId]);
    casus.push({ casus: o.casus, against: await houseOf(db, o.againstHouseId), territories: rows.map((t) => ({ id: Number(t.id), name: named(t.name_ru, t.name_en) })) });
  }
  const siegeWar = await war.siegeWarAt(db, slime);
  return {
    wars, calls, casus, siegeHere: Boolean(siegeWar),
    rules: { holdDays: WAR.holdDays, knockedOutHours: WAR.knockedOutHours, coin: WAR.cost.coin, baseCost: WAR.cost.base, firstDayCost: war.dayCost(1) }
  };
}

// ── Отряд (GDD §3.12.4) ────────────────────────────────────────────────────────

async function partyOf(db, slime) {
  const m = await party.membershipOf(db, slime.id);
  let current = null;
  if (m) {
    const p = await party.getParty(db, m.party_id);
    current = {
      id: Number(p.id), leaderId: Number(p.leader_slime_id), leader: Number(p.leader_slime_id) === Number(slime.id), guard: Boolean(m.guard),
      members: (await party.membersOf(db, m.party_id)).map((x) => ({ id: Number(x.slime_id), name: x.name, houseId: Number(x.house_id), guard: Boolean(x.guard), here: x.q === slime.q && x.r === slime.r, state: x.state }))
    };
  }
  const pending = (await party.pendingForHouse(db, slime.house_id)).map((inv) => ({ id: Number(inv.id), slimeName: inv.slime_name, leaderName: inv.leader_name }));
  return { current, pending, max: PARTY.maxSize };
}

// ── ПК и разбой (GDD §6.3) ─────────────────────────────────────────────────────

async function pvpOf(db, slime, { pvp, now }) {
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const t = cell?.territory_id ? await land.getTerritory(db, cell.territory_id) : null;
  const { rows: outlaws } = await db.query('SELECT slime_id FROM outlaws WHERE until > $1', [now]);
  const marked = new Set(outlaws.map((o) => Number(o.slime_id)));
  const nearby = (await players.listSlimesAtCell(db, slime.q, slime.r, slime.id)).filter((s) => Number(s.house_id) !== Number(slime.house_id));
  const peace = await peaceAt(db, slime); // роды своей страны на её земле — не цели (GDD §6.3.1)
  const safe = new Set();
  const looted = cell?.is_starter_zone ? [] : (await land.buildingsAt(db, slime.q, slime.r))
    .filter((b) => Number(b.house_id) !== Number(slime.house_id) && (b.status === 'site' || (houseService.STORAGE_KINDS.includes(b.kind) && ['active', 'neglected'].includes(b.status))));
  for (const x of [...nearby, ...looted]) if (await peace(x.house_id)) safe.add(Number(x.house_id));
  const lootable = looted.filter((b) => !safe.has(Number(b.house_id)));
  const fight = pvp && slime.activity?.type === 'pvp' ? await pvp.view(slime.id) : null;
  return {
    starterZone: Boolean(cell?.is_starter_zone), pkForbidden: Boolean(t?.pk_forbidden), outlaw: marked.has(Number(slime.id)),
    targets: nearby.map((s) => ({ id: Number(s.id), name: s.name, houseName: s.house_name || null, outlaw: marked.has(Number(s.id)), busy: ['fight', 'pvp'].includes(s.activity?.type), peace: safe.has(Number(s.house_id)) })),
    lootable: lootable.map((b) => ({ id: Number(b.id), kind: b.kind, status: b.status })),
    fight, turnSeconds: COMBAT.manualTurnSeconds
  };
}

// ── Действия ───────────────────────────────────────────────────────────────────

function realmActions(slime, m, unlocked) {
  const a = [];
  const r = m.realm;
  if (unlocked('realm') && r) {
    for (const p of r.pending) a.push({ name: 'realm_respond', id: p.id, kind: p.kind });
    if (!r.hasRealm) a.push({ name: 'realm_propose', kind: 'oath' });
    else if (r.knight) a.push({ name: 'realm_leave' });
    else {
      if (r.ruler) { a.push({ name: 'realm_name' }); a.push({ name: 'realm_propose', kind: 'oath' }); }
      for (const u of r.titles || []) a.push({ name: 'land_rename', kind: u.kind, id: u.id, price: u.price });
      const b = r.buyout;
      if (b?.active && !b.nextAt && b.have >= b.price) for (const x of b.lands) a.push({ name: 'land_buy', id: x.id });
      if (r.hasTitle) a.push({ name: 'realm_propose', kind: 'invite' });
      a.push({ name: 'realm_propose', kind: 'alliance' });
      for (const x of r.allies || []) if (!x.endingAt) a.push({ name: 'realm_break', houseId: x.id, houseName: x.name });
      for (const v of r.vassals) a.push(v.knight ? { name: 'realm_release', houseId: v.id, houseName: v.name } : { name: 'realm_tax', houseId: v.id, houseName: v.name, rate: v.rate });
    }
  }
  const w = m.war;
  if (unlocked('siege') && w) {
    for (const c of w.calls) a.push({ name: 'war_call', id: c.id });
    for (const x of w.wars) if (x.role === 'main') a.push({ name: 'war_peace', warId: x.id });
    if (r?.hasRealm && w.casus.length) a.push({ name: 'war_declare' });
    if (w.siegeHere && m.free) a.push({ name: 'siege' });
  }
  const p = m.party;
  if (unlocked('party') && p) {
    for (const inv of p.pending) a.push({ name: 'party_respond', id: inv.id });
    if (p.current) { a.push({ name: 'party_guard', guard: p.current.guard }); a.push({ name: 'party_leave', leader: p.current.leader }); }
    a.push({ name: 'party_invite' });
  }
  const pk = m.pvp;
  if (unlocked('pvp') && pk) {
    if (pk.fight && !pk.fight.outcome && !pk.fight.myAction) for (const act of ['melee', 'ranged', 'block', 'flee']) a.push({ name: 'pvp_turn', action: act });
    if (!pk.starterZone && m.free && slime.state !== 'dead') {
      for (const s of pk.targets) if (!s.busy && !s.peace) a.push({ name: 'pvp_attack', targetId: s.id, targetName: s.name, outlaw: s.outlaw });
      if (pk.targets.some((s) => !s.peace) && p?.current) a.push({ name: 'party_attack' });
      for (const b of pk.lootable) a.push({ name: 'banditry', buildingId: b.id, kind: b.kind });
    }
  }
  return a;
}

/** Модель «Страна» для слайма. pvp — pvpService (нет — бой не показывается). */
async function realmModel(db, slime, { now = new Date(), unlocked = () => true, user = null, pvp = null } = {}) {
  if (!['realm', 'siege', 'party', 'pvp'].some(unlocked)) {
    return { now: now.toISOString(), locked: tutorialOf(user) || { step: 'digest', n: 8, total: 8 }, slime: slimeCore(slime, now) };
  }
  const realmView = unlocked('realm') ? await realmOf(db, slime.house_id, now) : null;
  const m = {
    now: now.toISOString(), locked: null, slime: slimeCore(slime, now), free: freeForWork(slime),
    house: await houseOf(db, slime.house_id),
    realm: realmView,
    science: realmView?.hasRealm ? await scienceOf(db, slime.house_id) : null,
    war: unlocked('siege') ? await warsOf(db, slime, now) : null,
    party: unlocked('party') ? await partyOf(db, slime) : null,
    pvp: unlocked('pvp') ? await pvpOf(db, slime, { pvp, now }) : null
  };
  m.actions = realmActions(slime, m, unlocked);
  return m;
}

async function realmView(db, { user, house }, slimeId, { now = new Date(), pvp = null } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return realmModel(db, slime, { now, unlocked: unlockedFor(user), user, pvp });
}

module.exports = { realmView, realmModel, realmActions, realmOf, scienceOf, warsOf, partyOf, pvpOf };
