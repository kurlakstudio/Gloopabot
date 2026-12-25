'use strict';

// Карточки рода и страны, рейтинги (GDD §3.8.6; пожелания игроков R1, R3 2026-12-25). Только чтение:
// одни данные для бота и сайта. Имена — как в базе (null — безфамильный), слова подставляет экран.

const realm = require('../repositories/realm');
const { relationData } = require('../repositories/relations');
const { houseRelation, rulerOf } = require('../sim/relation');
const warService = require('./warService');

const TITLE_RANK = Object.freeze({ kingdom: 4, duchy: 3, county: 2, barony: 1 });
const byRank = (a, b) => TITLE_RANK[b.kind] - TITLE_RANK[a.kind];

/** Роды, земли и титулы мира одним заходом: по ним считаются и карточки, и рейтинги. */
async function load(db) {
  const { rows: houses } = await db.query('SELECT id, name, realm_name, liege_house_id FROM houses ORDER BY id');
  const { rows: lands } = await db.query('SELECT id, name_ru, name_en, owner_house_id FROM territories WHERE owner_house_id IS NOT NULL ORDER BY id');
  const titles = await realm.titlesOf(db, null, { others: true });
  const group = (rows, key) => rows.reduce((m, x) => m.set(Number(x[key]), [...(m.get(Number(x[key])) || []), x]), new Map());
  const landsOf = group(lands, 'owner_house_id');
  const titlesOf = group(titles, 'house_id');
  const liege = new Map(houses.map((h) => [Number(h.id), h.liege_house_id ? Number(h.liege_house_id) : null]));
  return {
    byId: new Map(houses.map((h) => [Number(h.id), h])), liege,
    lands: (id) => landsOf.get(id) || [],
    /** Титулы рода по старшинству; баронства — сами земли — отдельно, в lands. */
    titles: (id) => (titlesOf.get(id) || []).map((t) => ({ kind: t.kind, name: { ru: t.name_ru, en: t.name_en } })).sort(byRank),
    members: (ruler) => houses.map((h) => Number(h.id)).filter((id) => rulerOf(liege, id) === ruler)
  };
}

const ref = (d, id) => (d.byId.has(id) ? { id, name: d.byId.get(id).name || null } : null);

/** Страна рода: правитель и название; земли нет ни у кого в пирамиде — null (GDD §3.8.4). */
function realmRef(d, id) {
  const ruler = rulerOf(d.liege, id);
  if (!d.members(ruler).some((x) => d.lands(x).length)) return null;
  return { rulerId: ruler, name: d.byId.get(ruler).realm_name || null, ruler: ref(d, ruler) };
}

/**
 * Что род viewer может предложить роду id прямо из карточки. Правила — те же, что проверяет
 * realmService.propose; здесь они решают, какие кнопки показать.
 */
async function offersOf(db, d, viewer, id, allied) {
  const me = d.byId.get(viewer);
  const it = d.byId.get(id);
  const has = (x) => Boolean(realmRef(d, x));
  const noble = (x) => d.lands(x).length > 0 || d.titles(x).length > 0;
  const under = (top, x) => { for (let c = x; c; c = d.liege.get(c)) if (c === top) return true; return false; };
  const { rows: sent } = await db.query(
    `SELECT kind FROM realm_invites WHERE status = 'pending'
        AND ((kind IN ('oath', 'alliance') AND vassal_house_id = $1 AND liege_house_id = $2) OR (kind = 'invite' AND liege_house_id = $1 AND vassal_house_id = $2))`,
    [viewer, id]
  );
  const knight = me.liege_house_id && !d.lands(viewer).length;
  const kinds = [];
  if (!knight && has(viewer) && has(id) && rulerOf(d.liege, viewer) !== rulerOf(d.liege, id) && (!allied || allied.endingAt)) kinds.push('alliance');
  if (!me.liege_house_id && noble(id) && !under(viewer, id)) kinds.push('oath');
  if (noble(viewer) && !it.liege_house_id && !under(id, viewer)) kinds.push('invite');
  const waiting = sent.map((x) => x.kind);
  return { offers: kinds.filter((k) => !waiting.includes(k)), sent: kinds.filter((k) => waiting.includes(k)) };
}

/** Союзы рода: с кем, с какого дня, когда кончится (null — бессрочно). */
async function alliancesOf(db, houseId) {
  const { rows } = await db.query(
    `SELECT h.id, h.name, a.since, a.ending_at FROM alliances a
       JOIN houses h ON h.id = CASE WHEN a.a_house_id = $1 THEN a.b_house_id ELSE a.a_house_id END
      WHERE $1 IN (a.a_house_id, a.b_house_id) ORDER BY a.since, h.id`, [houseId]
  );
  return rows.map((r) => ({ id: Number(r.id), name: r.name || null, since: r.since, endingAt: r.ending_at }));
}

/** Карточка рода глазами рода viewer; рода нет — null. */
async function houseCard(db, viewer, id) {
  [viewer, id] = [Number(viewer), Number(id)];
  const d = await load(db);
  if (!d.byId.has(id)) return null;
  const own = viewer === id;
  const allies = await alliancesOf(db, id);
  const allied = allies.find((a) => a.id === viewer) || null;
  const { rows: slimes } = await db.query('SELECT name FROM slimes WHERE house_id = $1 ORDER BY ordinal', [id]);
  const wars = [];
  for (const w of await warService.activeWarsOf(db, id)) {
    wars.push({ side: w.side, enemy: ref(d, Number(w.side === 'attacker' ? w.defender_house_id : w.attacker_house_id)) });
  }
  const liege = d.liege.get(id);
  const lands = d.lands(id);
  const canWar = !own && lands.length > 0 && realmRef(d, viewer) && !(await warService.atWar(db, viewer, id));
  return {
    ...ref(d, id), own, relation: houseRelation(viewer, id, await relationData(db, viewer)),
    realm: realmRef(d, id), liege: liege ? ref(d, liege) : null, knight: Boolean(liege) && !lands.length,
    titles: d.titles(id), lands: lands.map((t) => ({ id: Number(t.id), name: { ru: t.name_ru, en: t.name_en } })),
    slimes: slimes.map((s) => s.name), allies: allies.map(({ id: a, name }) => ({ id: a, name })), wars,
    alliance: allied && { endingAt: allied.endingAt },
    ...(own ? { offers: [], sent: [] } : await offersOf(db, d, viewer, id, allied)),
    casus: canWar ? (await warService.availableCasus(db, viewer)).filter((c) => Number(c.againstHouseId) === id).map((c) => c.casus) : []
  };
}

/** Карточка страны, где состоит род id: правитель, земли, титулы, роды; страны нет — null. */
async function countryCard(db, viewer, id) {
  const d = await load(db);
  const r = d.byId.has(Number(id)) ? realmRef(d, Number(id)) : null;
  if (!r) return null;
  const members = d.members(r.rulerId);
  return {
    ...r, own: rulerOf(d.liege, Number(viewer)) === r.rulerId,
    relation: houseRelation(viewer, r.rulerId, await relationData(db, viewer)),
    lands: members.reduce((n, x) => n + d.lands(x).length, 0),
    titles: members.flatMap((x) => d.titles(x).map((t) => ({ ...t, house: ref(d, x) }))).sort(byRank),
    houses: members.map((x) => ({ ...ref(d, x), lands: d.lands(x).length, ruler: x === r.rulerId }))
      .sort((a, b) => b.ruler - a.ruler || b.lands - a.lands || a.id - b.id)
  };
}

/**
 * Рейтинги (GDD §3.8.6): страны — по числу земель; роды — по старшему титулу, затем по числу земель.
 * Без земли и без титула в рейтинге рода нет.
 */
async function ratings(db, viewer) {
  const d = await load(db);
  const mine = Number(viewer);
  const countries = new Map();
  const houses = [];
  for (const id of d.byId.keys()) {
    const lands = d.lands(id).length;
    const title = d.titles(id)[0]?.kind || (lands ? 'barony' : null);
    if (title) houses.push({ ...ref(d, id), title, lands, own: id === mine });
    if (!lands) continue;
    const ruler = rulerOf(d.liege, id);
    const c = countries.get(ruler) || { rulerId: ruler, name: d.byId.get(ruler).realm_name || null, ruler: ref(d, ruler), lands: 0, own: ruler === rulerOf(d.liege, mine) };
    c.lands += lands;
    countries.set(ruler, c);
  }
  return {
    countries: [...countries.values()].sort((a, b) => b.lands - a.lands || a.rulerId - b.rulerId),
    houses: houses.sort((a, b) => TITLE_RANK[b.title] - TITLE_RANK[a.title] || b.lands - a.lands || a.id - b.id)
  };
}

module.exports = { houseCard, countryCard, ratings, alliancesOf };
