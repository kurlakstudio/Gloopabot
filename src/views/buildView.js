'use strict';

// Режим стройки на карте (docs/tech/web-client-v2.md §5, этап D): каталог видов построек и клетки
// куска, где выбранный вид можно заложить, — той же проверкой, что закладка (landService.siteCheck,
// GDD §3.9.1, §3.9.4, §3.9.6). Закладывает слайм, стоя на клетке: клетка слайма помечена here.

const hex = require('../sim/hex');
const { isPassable } = require('../sim/terrain');
const coords = require('../sim/coords');
const neighbourhood = require('../repositories/neighbourhood');
const landService = require('../services/landService');
const { BUILDINGS } = require('../constants/buildings');
const { resolveSlime, unlockedFor, tutorialOf, buildingGroup, BUILDING_GROUPS } = require('./common');

/** Радиус поиска клеток для подсветки: 127 клеток — вокруг камеры. */
const BUILD_RADIUS = 6;

/** Каталог: что можно закладывать вообще — земля (усадьба, шалаш) и постройки; с ценой и строителем. */
function catalog() {
  const out = [];
  for (const [kind, def] of Object.entries(BUILDINGS)) {
    if (def.disabled || def.upgradeOf) continue;
    out.push({
      kind, cost: def.cost, builder: def.builder, group: buildingGroup(def),
      claims: Boolean(def.claims), claimless: Boolean(def.claimless), townHall: Boolean(def.townHall), quarter: landService.quarterKind(kind)
    });
  }
  return out.sort((a, b) => BUILDING_GROUPS.indexOf(a.group) - BUILDING_GROUPS.indexOf(b.group));
}

/** Клетки-кандидаты по владельцу территории: заведомо невозможные не проверяем. */
function candidate(kind, cell, houseId) {
  const def = BUILDINGS[kind];
  const owner = cell.owner_house_id == null ? null : Number(cell.owner_house_id);
  if (!cell.territory_id) return false;
  if (cell.terrain && !isPassable(cell.terrain)) return false; // стройку закладывают, стоя на клетке
  if (def.claimless) return !owner || owner === Number(houseId);
  if (cell.is_starter_zone) return false;
  if (def.claims) return !owner || owner === Number(houseId);
  return owner === Number(houseId);
}

/**
 * Модель режима стройки для игрока: каталог и (если выбран вид kind) клетки вокруг (q, r), где
 * его можно заложить, с меткой клетки слайма. Причины отказа — счётчиком по кодам LandError.
 */
async function buildView(db, { user, house }, { slimeId, kind = null, q, r }) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  const unlocked = unlockedFor(user);
  if (!unlocked('land')) return { locked: tutorialOf(user), kinds: [], kind: null, cells: [], reasons: {}, limits: {} };
  const kinds = catalog();
  if (!kind) return { locked: null, kinds, kind: null, cells: [], reasons: {}, limits: {} };
  if (!BUILDINGS[kind] || BUILDINGS[kind].disabled || BUILDINGS[kind].upgradeOf) return { locked: null, kinds, kind: null, cells: [], reasons: { unknown: 1 }, limits: {} };
  const center = { q: Number.isInteger(Number(q)) ? Number(q) : slime.q, r: Number.isInteger(Number(r)) ? Number(r) : slime.r };
  const cells = await neighbourhood.listCellsAround(db, center.q, center.r, BUILD_RADIUS);
  const owners = cells.length ? Object.fromEntries((await db.query(
    'SELECT id, owner_house_id FROM territories WHERE id = ANY($1::int[])', [[...new Set(cells.map((c) => c.territory_id).filter((x) => x != null))]]
  )).rows.map((t) => [t.id, t.owner_house_id])) : {};
  const ok = [];
  const reasons = {};
  const limits = {}; // пределы из ошибок (шалашей у рода, построек на территории) — для текста причины
  for (const c of cells) {
    const cell = { ...c, owner_house_id: owners[c.territory_id] ?? null };
    if (!candidate(kind, cell, house.id)) continue;
    try {
      const res = await landService.siteCheck(db, slime, kind, { q: c.q, r: c.r });
      ok.push({ q: c.q, r: c.r, xy: coords.display(c.q, c.r), here: c.q === slime.q && c.r === slime.r, quarter: res.mode === 'quarter', steps: hex.distance(slime, c) });
    } catch (err) {
      if (!(err instanceof landService.LandError)) throw err;
      reasons[err.code] = (reasons[err.code] || 0) + 1;
      if (err.details?.max != null) limits[err.code] = err.details.max;
    }
  }
  return { locked: null, kinds, kind, center, radius: BUILD_RADIUS, slime: { id: slime.id, q: slime.q, r: slime.r, free: slime.state !== 'dead' && (!slime.activity || slime.activity.type === 'move') }, cells: ok, reasons, limits };
}

module.exports = { buildView, catalog, candidate, BUILD_RADIUS };
