'use strict';

// Страны и титулы (GDD §3.8.3–3.8.4; техдизайн слоя 9, §2). Титулы — производные от контроля
// земли: держатель контролирует больше половины территорий единицы (свои + вассальные).

const { translate } = require('../locales');
const { escapeHtml } = require('../utils/html');

const TITLE_UNITS = Object.freeze([
  { kind: 'county', column: 'district_id' },   // графство — район
  { kind: 'duchy', column: 'region_id' },      // герцогство — регион
  { kind: 'kingdom', column: 'biome_id' }      // королевство — биом
]);

async function houseRows(db) {
  const { rows } = await db.query('SELECT id, liege_house_id FROM houses');
  return rows;
}

/** Род и все его вассалы вниз по пирамиде: houseId → Set(id). */
function subtrees(houses) {
  const children = new Map();
  for (const h of houses) {
    if (!h.liege_house_id) continue;
    if (!children.has(h.liege_house_id)) children.set(h.liege_house_id, []);
    children.get(h.liege_house_id).push(h.id);
  }
  const memo = new Map();
  const walk = (id, seen = new Set()) => {
    if (memo.has(id)) return memo.get(id);
    const out = new Set([id]);
    if (seen.has(id)) return out; // защита от цикла (не должен возникать)
    seen.add(id);
    for (const c of children.get(id) || []) for (const x of walk(c, seen)) out.add(x);
    memo.set(id, out);
    return out;
  };
  for (const h of houses) walk(h.id);
  return memo;
}

/**
 * Пересчитать все титулы. Кандидаты — роды, контролирующие > 50 % территорий единицы (стартовая
 * зона не считается); титул — у самого «нижнего» из них (вассал держит графство, господин —
 * герцогство над ним).
 */
async function recomputeTitles(db) {
  const houses = await houseRows(db);
  const trees = subtrees(houses);
  const { rows: terr } = await db.query(
    `SELECT t.id, t.owner_house_id, t.district_id, d.region_id, r.biome_id
       FROM territories t JOIN districts d ON d.id = t.district_id JOIN regions r ON r.id = d.region_id
      WHERE NOT t.is_starter_zone`
  );
  const next = [];
  for (const unit of TITLE_UNITS) {
    const byUnit = new Map();
    for (const t of terr) {
      const k = t[unit.column];
      if (!byUnit.has(k)) byUnit.set(k, []);
      byUnit.get(k).push(t);
    }
    for (const [unitId, list] of byUnit) {
      let holder = null;
      for (const [houseId, tree] of trees) {
        const controlled = list.filter((t) => t.owner_house_id && tree.has(t.owner_house_id)).length;
        if (controlled * 2 <= list.length) continue;
        if (!holder || trees.get(holder).has(houseId)) holder = houseId; // глубже — вассал внутри поддерева
      }
      if (holder) next.push({ kind: unit.kind, unitId: Number(unitId), houseId: holder });
    }
  }
  const { rows: cur } = await db.query('SELECT kind, unit_id, house_id FROM titles');
  const key = (x) => `${x.kind}:${x.unitId ?? x.unit_id}`;
  const curMap = new Map(cur.map((c) => [key(c), c.house_id]));
  const nextMap = new Map(next.map((n) => [key(n), n.houseId]));
  for (const c of cur) if (!nextMap.has(key(c))) await db.query('DELETE FROM titles WHERE kind = $1 AND unit_id = $2', [c.kind, c.unit_id]);
  for (const n of next) {
    if (curMap.get(key(n)) === n.houseId) continue;
    await db.query(
      `INSERT INTO titles (kind, unit_id, house_id, since) VALUES ($1, $2, $3, now())
       ON CONFLICT (kind, unit_id) DO UPDATE SET house_id = EXCLUDED.house_id, since = now()`,
      [n.kind, n.unitId, n.houseId]
    );
  }
  return next;
}

/** Титулы рода; others — наоборот, всех остальных родов (houseId = null — вообще все). */
async function titlesOf(db, houseId, { others = false } = {}) {
  const { rows } = await db.query(
    `SELECT ti.kind, ti.unit_id, ti.house_id,
            COALESCE(d.name_ru, g.name_ru, b.name_ru) AS name_ru, COALESCE(d.name_en, g.name_en, b.name_en) AS name_en
       FROM titles ti
       LEFT JOIN districts d ON ti.kind = 'county' AND d.id = ti.unit_id
       LEFT JOIN regions g ON ti.kind = 'duchy' AND g.id = ti.unit_id
       LEFT JOIN biomes b ON ti.kind = 'kingdom' AND b.id = ti.unit_id
      WHERE ${others ? 'ti.house_id IS DISTINCT FROM $1' : 'ti.house_id = $1'} ORDER BY ti.kind, ti.unit_id`,
    [houseId]
  );
  return rows;
}

async function getHouse(db, houseId, { forUpdate = false } = {}) {
  const { rows } = await db.query(`SELECT * FROM houses WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [houseId]);
  return rows[0] || null;
}

/** Цепочка господ вверх: [господин, его господин, …, правитель]. */
async function liegeChain(db, houseId) {
  const chain = [];
  let cur = await getHouse(db, houseId);
  while (cur?.liege_house_id && chain.length < 50) {
    cur = await getHouse(db, cur.liege_house_id);
    chain.push(cur);
  }
  return chain;
}

async function directVassals(db, houseId) {
  const { rows } = await db.query('SELECT * FROM houses WHERE liege_house_id = $1 ORDER BY id', [houseId]);
  return rows;
}

/** Ключ подписи рода без имени — «безфамильный» (GDD §3.7). */
const NAMELESS_KEY = 'common.house_nameless';

async function houseName(db, houseId) {
  const { rows } = await db.query('SELECT name FROM houses WHERE id = $1', [houseId]);
  return rows[0] ? (rows[0].name || null) : undefined;
}

/** Подпись рода на языке lang: имя рода; у рода без имени — «безфамильный» (GDD §3.7). */
async function houseLabel(db, houseId, lang = 'ru') {
  const name = await houseName(db, houseId);
  if (name === undefined) return '?';
  return name || translate(lang, NAMELESS_KEY);
}

/**
 * Подпись рода для отложенного сообщения (язык получателя ещё неизвестен): имя рода строкой
 * (html — экранированное) или { key } — его переведёт sender.
 */
async function houseLabelParam(db, houseId, { html = false } = {}) {
  const name = await houseName(db, houseId);
  if (name === undefined) return '?';
  if (!name) return { key: NAMELESS_KEY };
  return html ? escapeHtml(name) : name;
}

/**
 * Род по его подписи (как houseLabel), без учёта регистра: имя рода, у рода без имени — имя
 * его первого слайма. Имя рода в приоритете; нет такого — null.
 */
async function houseByLabel(db, label) {
  const { rows } = await db.query(
    `SELECT h.id FROM houses h
      WHERE lower(h.name) = lower($1)
         OR (h.name IS NULL AND lower((SELECT s.name FROM slimes s WHERE s.house_id = h.id ORDER BY s.ordinal LIMIT 1)) = lower($1))
      ORDER BY (h.name IS NULL), h.id LIMIT 1`,
    [String(label).trim()]
  );
  return rows[0]?.id || null;
}

/** Название страны рода — у её правителя (или null). */
async function realmName(db, houseId) {
  const chain = await liegeChain(db, houseId);
  const rulerId = chain.length ? chain[chain.length - 1].id : houseId;
  const { rows: [r] } = await db.query('SELECT realm_name FROM houses WHERE id = $1', [rulerId]);
  return r?.realm_name || null;
}

/**
 * Есть ли у рода страна (GDD §3.8.4: страна начинается с земли): род — вассал или у его
 * пирамиды (сам и вассалы вниз) есть хоть одна территория. Безземельный независимый род — нет.
 */
async function hasRealm(db, houseId) {
  const { rows: [r] } = await db.query(
    `WITH RECURSIVE tree AS (
       SELECT id FROM houses WHERE id = $1
       UNION SELECT h.id FROM houses h JOIN tree ON h.liege_house_id = tree.id
     )
     SELECT (SELECT liege_house_id IS NOT NULL FROM houses WHERE id = $1)
         OR EXISTS (SELECT 1 FROM territories WHERE owner_house_id IN (SELECT id FROM tree)) AS ok`,
    [houseId]
  );
  return Boolean(r?.ok);
}

/** Есть ли у рода своя территория (баронство, GDD §3.8.3). */
async function ownsLand(db, houseId) {
  const { rows: [r] } = await db.query('SELECT EXISTS (SELECT 1 FROM territories WHERE owner_house_id = $1) AS ok', [houseId]);
  return Boolean(r?.ok);
}

/**
 * Титул барона или выше (GDD §3.8.3): своя территория или титул по контролю. Только такому роду
 * можно присягнуть и только такой зовёт вассалов — рыцарь (вассал без земли) вассалов не держит.
 */
async function hasTitle(db, houseId) {
  const { rows: [r] } = await db.query(
    `SELECT EXISTS (SELECT 1 FROM territories WHERE owner_house_id = $1)
         OR EXISTS (SELECT 1 FROM titles WHERE house_id = $1) AS ok`,
    [houseId]
  );
  return Boolean(r?.ok);
}

/** Рыцарь (GDD §3.8.3): вассал без своей территории — безземельный титул, держится присягой. */
async function isKnight(db, houseId) {
  const h = await getHouse(db, houseId);
  return Boolean(h?.liege_house_id) && !(await ownsLand(db, houseId));
}

/** Назвать страну (правитель). @returns {boolean} false — название занято */
async function setRealmName(db, houseId, name) {
  try {
    await db.query('UPDATE houses SET realm_name = $2 WHERE id = $1', [houseId, name]);
    return true;
  } catch (err) {
    if (err.code === '23505') return false;
    throw err;
  }
}

module.exports = { hasRealm, ownsLand, hasTitle, isKnight, realmName, setRealmName, TITLE_UNITS, recomputeTitles, titlesOf, getHouse, liegeChain, directVassals, houseLabel, houseLabelParam, houseByLabel, NAMELESS_KEY, subtrees };
