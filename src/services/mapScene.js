'use strict';

// Сцена картинки «окрестность слайма» (GDD §15.5): клетка слайма и всё в радиусе вида (MAP_VIEWS:
// бот — 2, живая карта сайта — 4).
// Чистая сборка — без БД и canvas: на входе данные из репозиториев, на выходе экранные координаты,
// порядок отрисовки и ключи ассетов (docs/art/map-assets.md). Рисует её mapRenderer.

const hex = require('../sim/hex');
const { slimeAsset, slimeRelation } = require('../sim/relation');
const worldSim = require('../sim/world');
const gathering = require('../sim/gathering');
const combatSim = require('../sim/combat');
const { TERRAINS } = require('../constants/terrain');
const { GATHERABLES } = require('../constants/gathering');
const { RUINS } = require('../constants/ruins');
const { GAME } = require('../constants/world');
const { MONSTERS } = require('../constants/monsters');
const { translate } = require('../locales');
const { shownKind, seatLevel } = require('../sim/building');
const { realmColor } = require('./biomeMap');
const {
  MAP_RENDER, TERRAIN_ELEVATION, TERRAIN_SIDE, DECOR, OBJECT_SIZE, SLOTS, MAX_SLIMES_SHOWN, DECOR_JITTER, MOUND,
  TOWN_HALL_SCALE, REALM_BORDER, REALM_LABEL, MAP_VIEWS
} = require('../constants/map-render');

const SQRT3 = Math.sqrt(3);
const TOWN_HALL_BY_LEVEL = { 1: 'town_hall', 2: 'town_hall_town', 3: 'town_hall_city', 4: 'town_hall_capital' };
// Вершины гекса с острой вершиной вверх, углы в градусах (y вниз).
const VERTEX_ANGLES = [-90, -30, 30, 90, 150, 210];
// Ребро к соседу: пара вершин.
const EDGE_OF_DIR = { ne: [0, 1], e: [1, 2], se: [2, 3], sw: [3, 4], w: [4, 5], nw: [5, 0] };

/** Детерминированный хеш клетки (декор и выбор монстра не «прыгают» между открытиями). */
function cellHash(q, r, salt = 0) {
  let h = (Math.imul(q, 73856093) ^ Math.imul(r, 19349663) ^ Math.imul(salt + 1, 83492791)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822507) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489909) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Клетки в радиусе от центра (осевые координаты). */
function cellsInRadius(center, radius) {
  const out = [];
  for (let dq = -radius; dq <= radius; dq++) {
    for (let dr = Math.max(-radius, -dq - radius); dr <= Math.min(radius, -dq + radius); dr++) {
      out.push({ q: center.q + dq, r: center.r + dr });
    }
  }
  return out;
}

/** Экранный центр верха плитки. */
function screenOf(center, q, r, terrain, view = MAP_VIEWS.bot) {
  const s = MAP_RENDER.hexSize;
  const dq = q - center.q;
  const dr = r - center.r;
  return {
    x: view.width / 2 + s * SQRT3 * (dq + dr / 2),
    y: view.originY + s * 1.5 * dr * MAP_RENDER.squash - (TERRAIN_ELEVATION[terrain] || 0)
  };
}

function vertex(tile, i) {
  const a = (VERTEX_ANGLES[i] * Math.PI) / 180;
  const s = MAP_RENDER.hexSize;
  return { x: tile.x + s * Math.cos(a), y: tile.y + s * Math.sin(a) * MAP_RENDER.squash };
}

/** Подъём точки (dx, dy от центра клетки) на холме: в середине — height, к краю клетки — 0 (купол). */
function moundLift(m, dx, dy) {
  const e = (dx / (MAP_RENDER.hexSize * 0.85)) ** 2 + (dy / (MAP_RENDER.hexSize * MAP_RENDER.squash * 0.85)) ** 2;
  return m.height * Math.max(0, 1 - e);
}

/** Ключ PNG постройки по статусу; null — не рисуется. */
function buildingAssets(b) {
  if (b.upgrade_of) return null;
  // Стройка — недострой своего здания (buildings/site/<kind>); нет картинки — общие леса _site.
  if (b.status === 'site') return { asset: `buildings/site/${b.kind}`, fallback: 'buildings/_site', overlay: null };
  const kind = b.kind === 'town_hall' ? TOWN_HALL_BY_LEVEL[Number(b.state?.level) || 1] || 'town_hall' : shownKind(b); // усадьба — и замок, цитадель, дворец
  // Заброшенная (данж) — руины своего здания (buildings/ruins/<kind>, ратуша — по размеру); нет — общие _ruins.
  if (b.status === 'abandoned') return { asset: `buildings/ruins/${kind}`, fallback: 'buildings/_ruins', overlay: null };
  if (b.status !== 'active' && b.status !== 'neglected') return null;
  return { asset: `buildings/${kind}`, overlay: b.status === 'neglected' ? 'buildings/_neglected' : null };
}

/** Уровень запаса ресурса территории словами (как в natureLines на экране карты). */
function reserveLevelOf(res, territory, fx) {
  const max = worldSim.reserveMax(res, territory.counts || {});
  if (!max) return null;
  if (!fx.inSeason(res)) return 'out_of_season';
  const known = (territory.reserves || []).find((x) => x.resource === res);
  const r = known || { amount: max, max };
  return worldSim.reserveLevel(r.amount, r.max);
}

function slotPoint(tile, slot) {
  const [fx, fy] = SLOTS[slot];
  const s = MAP_RENDER.hexSize;
  return { x: tile.x + fx * s, y: tile.y + fy * s * MAP_RENDER.squash };
}

/**
 * @param {object} input
 * @param {{q,r}} input.center клетка слайма
 * @param {{id, house_id, temperament}} input.self
 * @param {object[]} input.cells клетки окрестности: q, r, terrain, territory_id, territory_ru/en,
 *   is_starter_zone, region_key
 * @param {object[]} [input.buildings] q, r, kind, status, upgrade_of, state, territory_id
 * @param {object[]} [input.slimes] слаймы в окрестности (кроме своего): id, q, r, house_id, outlaw, temperament,
 *   relation (GDD §15.5 «Цвета слаймов»)
 * @param {boolean} [input.selfOutlaw]
 * @param {Object<number, {reserves, counts, bosses}>} [input.territories]
 * @param {Object<number, {rulerId, own, name}>} [input.realms] страна территории (правитель, своя ли, название) —
 *   границы стран и подписи за островом
 * @param {{a:{q,r}, b:{q,r}, broken, building}[]} [input.roads] мощёные дороги (GDD §3.9.10)
 * @param {string} input.lang
 * @param {Date} input.now
 * @param {object} [input.view] MAP_VIEWS.bot (по умолчанию) или MAP_VIEWS.wide — радиус и лист
 * @param {Set<string>} [input.hidden] ключи клеток вне поля зрения рода (туман войны, GDD §15.6)
 */
function buildMapScene(input) {
  const { center, self, lang = 'ru', now = new Date(), view = MAP_VIEWS.bot } = input;
  // Туман войны (GDD §15.6): клетки вне поля зрения рода — только ландшафт; чужое там не рисуется.
  // Сервис сам не отдаёт чужие постройки и слаймов с таких клеток; здесь — звери, боссы и запасы.
  const hidden = input.hidden instanceof Set ? input.hidden : new Set();
  const fx = worldSim.effectsAt(now);
  const flooded = new Set(fx.flooded || []);
  const byKey = new Map((input.cells || []).map((c) => [hex.key(c.q, c.r), c]));
  const tiles = [];
  for (const pos of cellsInRadius(center, view.radius)) {
    const cell = byKey.get(hex.key(pos.q, pos.r));
    if (!cell) continue;   // за краем мира — пусто
    const p = screenOf(center, cell.q, cell.r, cell.terrain, view);
    tiles.push({
      q: cell.q, r: cell.r, terrain: cell.terrain, territoryId: cell.territory_id ?? null,
      x: p.x, y: p.y, elevation: TERRAIN_ELEVATION[cell.terrain] || 0,
      side: TERRAIN_SIDE[cell.terrain] || 'earth', distance: hex.distance(center, cell),
      flooded: flooded.has(cell.terrain), ...(hidden.has(hex.key(cell.q, cell.r)) ? { fog: true } : {}),
      borders: [], realmBorders: [], objects: [], icons: [], _cell: cell, _free: new Set(Object.keys(SLOTS))
    });
  }
  const tileAt = new Map(tiles.map((t) => [hex.key(t.q, t.r), t]));

  function place(tile, slots, obj) {
    const slot = slots.find((s) => tile._free.has(s));
    if (!slot) return false;
    tile._free.delete(slot);
    tile.objects.push({ ...obj, slot, ...slotPoint(tile, slot) });
    return true;
  }

  // Границы территорий: ребро к видимому соседу другой территории — один раз на ребро: рисует
  // клетка выше (её край виден), на одной высоте — одна из двух по координатам. Иначе две клетки
  // рисовали встречный пунктир по одному ребру — двойная сбитая линия.
  for (const t of tiles) {
    if (t.territoryId == null) continue;
    for (const dir of hex.DIRECTION_KEYS) {
      const n = hex.neighbor(t.q, t.r, dir);
      const other = tileAt.get(hex.key(n.q, n.r));
      if (!other || other.territoryId == null || other.territoryId === t.territoryId) continue;
      if (other.elevation > t.elevation) continue;
      if (other.elevation === t.elevation && (other.r < t.r || (other.r === t.r && other.q < t.q))) continue;
      const [a, b] = EDGE_OF_DIR[dir];
      const va = vertex(t, a);
      const vb = vertex(t, b);
      t.borders.push({ x1: va.x, y1: va.y, x2: vb.x, y2: vb.y });
    }
  }

  // Границы стран (GDD §15.5): ребро, за которым другая страна или ничья земля, — линия цвета
  // страны с полупрозрачной полосой, чуть внутри своей клетки: у двух стран на одном ребре видны обе.
  // Стартовая зона — не страна; край острова — не граница.
  const realms = input.realms || {};
  const realmOf = (t) => (t.territoryId != null && !t._cell.is_starter_zone ? realms[t.territoryId] || null : null);
  for (const t of tiles) {
    const realm = realmOf(t);
    t.realm = realm ? { rulerId: realm.rulerId, own: !!realm.own } : null;
  }
  for (const t of tiles) {
    if (!t.realm) continue;
    const color = realmColor(t.realm.rulerId);
    for (const dir of hex.DIRECTION_KEYS) {
      const n = hex.neighbor(t.q, t.r, dir);
      const other = tileAt.get(hex.key(n.q, n.r));
      if (!other || other.realm?.rulerId === t.realm.rulerId) continue;
      const [a, b] = EDGE_OF_DIR[dir];
      const inset = (v) => ({ x: v.x + (t.x - v.x) * REALM_BORDER.inset, y: v.y + (t.y - v.y) * REALM_BORDER.inset });
      const va = inset(vertex(t, a));
      const vb = inset(vertex(t, b));
      t.realmBorders.push({ x1: va.x, y1: va.y, x2: vb.x, y2: vb.y, color: color.hex, band: color.fill(REALM_BORDER.bandAlpha), own: t.realm.own });
    }
  }

  // Соседи по рёбрам — для переходов между клетками (смешивание, берег, тень у подножия, кромка обрыва).
  // neighbor: null — за ребром нет видимой клетки острова.
  for (const t of tiles) {
    t.edges = hex.DIRECTION_KEYS.map((dir) => {
      const n = hex.neighbor(t.q, t.r, dir);
      const other = tileAt.get(hex.key(n.q, n.r));
      return {
        dir, vertices: EDGE_OF_DIR[dir],
        neighbor: other ? { terrain: other.terrain, elevation: other.elevation } : null
      };
    });
  }

  // Фон-карта: клетки за радиусом острова, плоские (без высоты), только видимые в кадре.
  const context = [];
  const margin = MAP_RENDER.hexSize;
  for (const pos of cellsInRadius(center, view.contextRadius)) {
    const d = hex.distance(center, pos);
    if (d <= view.radius) continue;
    const cell = byKey.get(hex.key(pos.q, pos.r));
    if (!cell) continue;
    const p = screenOf(center, cell.q, cell.r, null, view);
    if (p.x < -margin || p.x > view.width + margin || p.y < -margin || p.y > view.height + margin) continue;
    context.push({
      q: cell.q, r: cell.r, terrain: cell.terrain, territoryId: cell.territory_id ?? null, x: p.x, y: p.y, distance: d,
      flooded: flooded.has(cell.terrain)
    });
  }
  context.sort((a, b) => (a.r - b.r) || (a.q - b.q));

  // Постройки. На клетке одна основная (в центре); ратуша — крупнее с размером поселения.
  // Кварталы (quarter_of, GDD §3.9.6) — маленькие домики вокруг ратуши: клетка выглядит городом.
  // Шалаш клетку не занимает: рядом с основной постройкой — сбоку и меньше.
  const byCellBuildings = new Map();
  for (const b of input.buildings || []) {
    if (b.upgrade_of) continue;        // стройка улучшения — под самой постройкой, отдельно не рисуем
    const k = hex.key(b.q, b.r);
    if (!byCellBuildings.has(k)) byCellBuildings.set(k, []);
    byCellBuildings.get(k).push(b);
  }
  for (const [k, list] of byCellBuildings) {
    const t = tileAt.get(k);
    if (!t) continue;
    const { main, quarters, huts } = splitCellBuildings(list);
    const draw = (b, slots, size, extra = {}) => {
      const a = buildingAssets(b);
      if (!a) return;
      place(t, slots, { type: 'building', asset: a.asset, fallbackAsset: a.fallback || null, overlay: a.overlay, size, ...extra,
        ...(b.relation && b.relation !== 'own' ? { relation: b.relation } : {}) }); // флажок чужой постройки (GDD §15.5)
    };
    if (main) {
      const hall = main.kind === 'town_hall' && main.status !== 'site' && main.status !== 'abandoned';
      const seat = main.status === 'site' || main.status === 'abandoned' ? 1 : seatLevel(main); // замок крупнее усадьбы (GDD §3.9.3a)
      const scale = TOWN_HALL_SCALE[hall ? Number(main.state?.level) || 1 : seat] || 1;
      draw(main, ['center'], Math.round(OBJECT_SIZE.building * scale));
    }
    for (const q of quarters) draw(q, ['left', 'right', 'frontLeft', 'frontRight'], OBJECT_SIZE.quarter, { quarter: true });
    huts.forEach((h, i) => {
      if (!main && i === 0) draw(h, ['center'], OBJECT_SIZE.building);
      else draw(h, ['frontLeft', 'left', 'frontRight', 'right', 'front'], OBJECT_SIZE.hutBeside);
    });
  }

  // Рейд-боссы и стражи руин живут на территории; рисуются на её постоянной клетке (bossCell) —
  // не зависящей от того, где стоит слайм. Клетка вне острова — босса на этой картинке нет.
  const territories = input.territories || {};
  for (const [tid, info] of Object.entries(territories)) {
    for (const boss of info.bosses || []) {
      // Без info.cells/ruins (сервис их не дал) — только видимые клетки острова.
      const fallbackCells = tiles.filter((t) => String(t.territoryId) === String(tid)).map((t) => ({ q: t.q, r: t.r, terrain: t.terrain }));
      const ownKeys = new Set(fallbackCells.map((c) => hex.key(c.q, c.r)));
      const fallbackRuins = (input.buildings || []).filter((b) => b.status === 'abandoned' && ownKeys.has(hex.key(b.q, b.r)));
      const cell = bossCell(boss, info.cells || fallbackCells, info.ruins || fallbackRuins);
      const t = cell && tileAt.get(hex.key(cell.q, cell.r));
      if (!t || t.fog) continue;
      const key = boss.resource === RUINS.resource ? RUINS.boss : boss.boss_key;
      place(t, ['center', 'frontRight', 'right', 'left'], {
        type: 'boss', asset: `monsters/${key}`, fallbackAsset: key.endsWith('_young') ? `monsters/${key.replace(/_young$/, '')}` : null,
        young: key.endsWith('_young'), size: OBJECT_SIZE.boss, hp: boss.hp, maxHp: boss.max_hp
      });
    }
  }

  // Свой слайм.
  const selfTile = tileAt.get(hex.key(center.q, center.r));
  if (selfTile) {
    place(selfTile, ['center', 'front', 'frontLeft', 'frontRight'], {
      type: 'slime', asset: slimeAsset('own', self?.temperament), self: true, overlay: input.selfOutlaw ? 'slimes/_outlaw' : null, size: OBJECT_SIZE.self
    });
  }

  // Постройка клетки спереди-слева (sw) или спереди-справа (se) закрывает этот край: слаймы — на другом.
  const openSlots = (t) => {
    const built = (dir) => {
      const n = hex.neighbor(t.q, t.r, dir);
      return Boolean(tileAt.get(hex.key(n.q, n.r))?.objects.some((o) => o.type === 'building'));
    };
    const [sw, se] = [built('sw'), built('se')];
    if (sw && !se) return ['frontRight', 'right', 'front', 'left', 'frontLeft'];
    if (se && !sw) return ['frontLeft', 'left', 'front', 'right', 'frontRight'];
    return ['frontLeft', 'frontRight', 'left', 'right', 'front'];
  };

  // Чужие слаймы: до трёх фигурок на клетку, остальные — «+N».
  const slimesByCell = new Map();
  for (const s of input.slimes || []) {
    if (self && s.id === self.id) continue;
    const k = hex.key(s.q, s.r);
    if (!slimesByCell.has(k)) slimesByCell.set(k, []);
    slimesByCell.get(k).push(s);
  }
  for (const [k, list] of slimesByCell) {
    const t = tileAt.get(k);
    if (!t) continue;
    list.sort((a, b) => a.id - b.id);
    let shown = 0;
    const slots = openSlots(t);
    for (const s of list.slice(0, MAX_SLIMES_SHOWN)) {
      const own = self && s.house_id === self.house_id;
      const relation = own ? 'own' : s.relation || slimeRelation('stranger', s.outlaw);
      if (place(t, slots, {
        type: 'slime', asset: slimeAsset(relation, s.temperament), overlay: s.outlaw ? 'slimes/_outlaw' : null,
        size: own ? OBJECT_SIZE.mate : OBJECT_SIZE.slime
      })) shown++;
    }
    if (list.length > shown) t.more = list.length - shown;
  }

  // Монстры охоты — и на клетке с постройкой (охотиться там можно): обычный вид по хешу клетки и,
  // если здесь может встретиться редкий (MONSTERS.rarity — монетный голем), он тоже — его надо видеть.
  // Проснулся вожак стаи (дичь выбита, GDD §3.6.1) — до победы над ним обычной охоты на территории
  // нет: монстров на её клетках не рисуем, там только сам вожак.
  const packLed = new Set(Object.entries(territories)
    .filter(([, info]) => (info.bosses || []).some((b) => b.resource === GAME.resource))
    .map(([tid]) => String(tid)));
  for (const t of tiles) {
    if (!TERRAINS[t.terrain]?.passable || t.fog) continue;
    if (t.territoryId != null && packLed.has(String(t.territoryId))) continue;
    // Рейд-боссы и страж руин в monstersAt не попадают: у них пустой список ландшафтов.
    // В городе (клетка действующей ратуши, GDD §3.9.4) зверей нет.
    const kinds = combatSim.monstersAt({
      terrain: t.terrain, isStarterZone: !!t._cell.is_starter_zone, regionKey: t._cell.region_key, now,
      town: !!t._cell.is_town, pollution: t._cell.pollution
    });
    if (!kinds.length) continue;
    const rare = kinds.filter((k) => MONSTERS[k]?.rarity != null);
    const dirty = kinds.filter(combatSim.isPollution); // загрязнение (GDD §3.9.9) — рядом с обычным зверем
    const common = kinds.filter((k) => !rare.includes(k) && !dirty.includes(k));
    const shown = [];
    if (common.length) shown.push(common[cellHash(t.q, t.r, 1) % common.length]);
    if (rare.length) shown.push(rare[cellHash(t.q, t.r, 2) % rare.length]);
    shown.push(...dirty);
    // Дичь — тоже запас территории (GDD §3.6.1): плашка под монстром, как у ресурсов, и тот же
    // уровень, что в строке «Запасы территории» (нет записи — полный запас).
    const territory = t.territoryId != null ? territories[t.territoryId] : null;
    const reserve = territory ? reserveLevelOf(GAME.resource, territory, fx) : null;
    // С постройкой — перед ней (сзади её закрывает постройка), иначе — в глубине клетки.
    const built = t.objects.some((o) => o.type === 'building');
    const slots = built ? ['frontRight', 'frontLeft', 'right', 'left', 'front'] : ['backRight', 'right', 'backLeft', 'left', 'frontRight'];
    for (const kind of shown) {
      place(t, slots, {
        type: 'monster', asset: `monsters/${kind}`, size: OBJECT_SIZE.monster,
        ...(rare.includes(kind) ? { rare: true } : {}), ...(reserve && !dirty.includes(kind) ? { reserve } : {})
      });
    }
  }

  // Декор ландшафта: не в каждой клетке (DECOR.chance), слот и небольшой сдвиг — по координатам
  // клетки, чтобы не было ровной сетки одинаковых объектов; детерминированно — картинка не прыгает.
  for (const t of tiles) {
    const d = DECOR[t.terrain];
    if (!d) continue;
    if (t._cell.is_town) continue;     // город — без кустов и деревьев, только постройки
    if (d.chance != null && (cellHash(t.q, t.r, 20) % 1000) >= d.chance * 1000) continue;
    const hasBuilding = t.objects.some((o) => o.type === 'building');
    const count = hasBuilding ? Math.min(1, d.count) : d.count;
    const base = t.terrain === 'mountain' ? ['center', 'backLeft'] : ['backLeft', 'left', 'right', 'backRight', 'frontLeft'];
    const shift = t.terrain === 'mountain' ? 0 : cellHash(t.q, t.r, 30) % base.length;
    const slots = [...base.slice(shift), ...base.slice(0, shift)];
    for (let i = 0; i < count; i++) {
      const variant = (cellHash(t.q, t.r, 10 + i) % d.variants) + 1;
      const placed = place(t, slots, {
        type: 'decor', asset: `decor/${t.terrain}_${variant}`,
        size: t.terrain === 'mountain' ? OBJECT_SIZE.mountain : OBJECT_SIZE.decor
      });
      if (placed && t.terrain !== 'mountain') {
        const o = t.objects[t.objects.length - 1];
        const s = MAP_RENDER.hexSize * DECOR_JITTER;
        o.x += ((cellHash(t.q, t.r, 40 + i) % 1000) / 1000 - 0.5) * 2 * s;
        o.y += ((cellHash(t.q, t.r, 50 + i) % 1000) / 1000 - 0.5) * 2 * s * MAP_RENDER.squash;
      }
    }
  }

  // Значки ресурсов у переднего края клетки (сзади стоят монстры и декор).
  for (const t of tiles) {
    const territory = t.territoryId != null ? territories[t.territoryId] : null;
    if (!territory || t._cell.is_town || t.fog) continue;   // в городе сбора нет (GDD §3.9.4); в тумане запас не виден
    const list = gathering.gatherablesAt(t.terrain, { spoiled: t._cell.spoiled });
    const icons = list.map((res) => ({ resource: res, level: reserveLevelOf(res, territory, fx) })).filter((i) => i.level);
    const step = OBJECT_SIZE.resource + 4;
    icons.forEach((icon, i) => {
      t.icons.push({
        ...icon, asset: `resources/${icon.resource}`, size: OBJECT_SIZE.resource,
        x: t.x + (i - (icons.length - 1) / 2) * step,
        y: t.y + MAP_RENDER.hexSize * MAP_RENDER.squash * 0.64
      });
    });
  }

  // Подписи территорий: под передним краем самой ближней видимой клетки (у переднего края —
  // значки ресурсов, у заднего края следующего ряда — только декор и монстры), без наложений.
  const groups = new Map();
  for (const t of tiles) {
    if (t.territoryId == null) continue;
    if (!groups.has(t.territoryId)) groups.set(t.territoryId, []);
    groups.get(t.territoryId).push(t);
  }
  const labels = [];
  for (const [tid, list] of groups) {
    const c = list[0]._cell;
    const text = (lang === 'en' ? (c.territory_en || c.territory_ru) : (c.territory_ru || c.territory_en)) || '';
    if (!text) continue;
    const front = list.filter((t) => t.r === Math.max(...list.map((u) => u.r)));
    const x = front.reduce((sum, t) => sum + t.x, 0) / front.length;
    const y = Math.max(...front.map((t) => t.y)) + MAP_RENDER.hexSize * MAP_RENDER.squash * 1.22;
    labels.push({ territoryId: tid, text, x, y, w: text.length * 10.5 + 24, h: 26 });
  }
  // Подпись не закрывает своего слайма: пересеклась с его фигуркой — уходит под неё.
  const me = selfTile?.objects.find((o) => o.self);
  if (me) {
    const box = { x: me.x, y: me.y - me.size / 2, w: me.size * 1.2, h: me.size + 8 };
    for (const l of labels) {
      if (Math.abs(l.x - box.x) < (l.w + box.w) / 2 && Math.abs(l.y - box.y) < (l.h + box.h) / 2) {
        l.y = me.y + l.h / 2 + 10;
      }
    }
  }
  labels.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  for (let i = 0; i < labels.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = labels[j];
      const b = labels[i];
      if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2) b.y = a.y + a.h + 2;
    }
  }
  for (const l of labels) {
    l.x = Math.max(l.w / 2 + 4, Math.min(view.width - l.w / 2 - 4, l.x));
    l.y = Math.max(l.h / 2 + 4, Math.min(view.height - l.h / 2 - 4, l.y));
  }

  const realmLabels = placeRealmLabels(tiles, realms, labels, selfTile, view);

  // На холме объекты стоят на склоне купола: поднимаем по профилю купола (в центре — на вершине).
  for (const t of tiles) {
    const m = MOUND[t.terrain];
    if (!m) continue;
    // Холм — сама клетка (как в Civilization): всё, что на ней, стоит на рельефе — постройка на вершине.
    t.mound = { ...m, asset: `${m.base || `hills/${t.terrain}`}_${(cellHash(t.q, t.r, 60) % m.variants) + 1}` };
    for (const o of t.objects) o.y -= moundLift(m, o.x - t.x, o.y - t.y);
  }

  // Мощёные дороги (GDD §3.9.10): от центра клетки до середины ребра — половинами, чтобы линия
  // следовала высоте своей клетки и куполу холма; конец за островом не рисуется.
  const roads = [];
  for (const road of input.roads || []) {
    for (const [from, to] of [[road.a, road.b], [road.b, road.a]]) {
      const t = tileAt.get(hex.key(from.q, from.r));
      const dir = t && hex.directionTo(from, to);
      if (!dir) continue;
      const [a, b] = EDGE_OF_DIR[dir].map((i) => vertex(t, i));
      const end = { x: (a.x + b.x) / 2 - t.x, y: (a.y + b.y) / 2 - t.y };
      const points = [0, 0.25, 0.5, 0.75, 1].map((k) => ({
        x: t.x + end.x * k, y: t.y + end.y * k - (t.mound ? moundLift(t.mound, end.x * k, end.y * k) : 0)
      }));
      roads.push({ q: t.q, r: t.r, dir, broken: Boolean(road.broken), building: Boolean(road.building), points });
    }
  }

  const route = routeLine(tileAt, center, input.route);

  // Порядок: ряды сзади вперёд; внутри ряда — плитки слева направо, затем объекты по y.
  const rows = [];
  const rowMap = new Map();
  for (const t of [...tiles].sort((a, b) => (a.r - b.r) || (a.q - b.q))) {
    if (!rowMap.has(t.r)) { rowMap.set(t.r, { r: t.r, tiles: [], objects: [] }); rows.push(rowMap.get(t.r)); }
    rowMap.get(t.r).tiles.push(t);
  }
  for (const row of rows) {
    for (const t of row.tiles) {
      for (const o of t.objects) row.objects.push(o);
      t.objects.sort((a, b) => a.y - b.y);
    }
    row.objects.sort((a, b) => (a.y - b.y) || (a.x - b.x));
  }

  for (const t of tiles) { delete t._cell; delete t._free; }
  return {
    width: view.width, height: view.height, view: view.key, chrome: view.chrome, center: { ...center }, tiles, rows, roads, labels, realmLabels, context,
    ...(route ? { route } : {}),
    climate: climateOf(now, lang),
    climateTop: view.climateTop,                // y плашки сезона и погоды
    climateCenterY: view.originY                // середина острова — туман гуще к краям от неё
  };
}

/**
 * Путь слайма по окрестности (GDD §15.5): от его клетки по оставшимся клеткам пути, пока они на острове.
 * Уходит за край — последняя точка на середине ребра к следующей клетке (exit); цель на острове — флажок
 * (target). route — activity.path со следующего шага (biomeMap.remainingRoute).
 * @returns {{points: {x, y}[], target: boolean, exit: boolean}|null} null — пути нет или он весь за краем
 */
function routeLine(tileAt, center, route) {
  if (!Array.isArray(route) || !route.length) return null;
  const at = (q, r) => tileAt.get(hex.key(q, r));
  const point = (t) => ({ x: t.x, y: t.y - (t.mound ? t.mound.height : 0) });
  let prev = at(center.q, center.r);
  if (!prev) return null;
  const points = [point(prev)];
  let exit = false;
  for (const c of route) {
    if (c.q === prev.q && c.r === prev.r) continue;
    const t = at(c.q, c.r);
    if (!t) {
      const dir = hex.directionTo(prev, c);
      if (dir) {
        const [a, b] = EDGE_OF_DIR[dir].map((i) => vertex(prev, i));
        points.push({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        exit = true;
      }
      break;
    }
    points.push(point(t));
    prev = t;
  }
  if (points.length < 2) return null;
  const last = route[route.length - 1];
  return { points, target: !exit && prev.q === last.q && prev.r === last.r, exit };
}

/**
 * Подписи стран на окрестности (GDD §15.5): название — плашкой за пределами острова, со стороны,
 * где лежат клетки страны (луч от клетки слайма через середину её клеток), не на гексах, не на
 * подписях территорий, плашке сезона и друг на друге. Места нет — без подписи.
 * @returns {{text, own, color, line, x, y, w, h}[]}
 */
function placeRealmLabels(tiles, realms, territoryLabels, selfTile, view = MAP_VIEWS.bot) {
  const S = MAP_RENDER.hexSize;
  const SQ = MAP_RENDER.squash;
  const L = REALM_LABEL;
  const groups = new Map();
  for (const t of tiles) {
    if (!t.realm) continue;
    if (!groups.has(t.realm.rulerId)) groups.set(t.realm.rulerId, { realm: t.realm, tiles: [], name: realms[t.territoryId]?.name || '' });
    groups.get(t.realm.rulerId).tiles.push(t);
  }
  const c0 = selfTile || tiles[0];
  if (!c0) return [];
  const boxes = territoryLabels.map((l) => ({ x: l.x, y: l.y, w: l.w, h: l.h }));
  if (view.chrome) boxes.push({ x: view.width / 2, y: view.climateTop, w: 320, h: 90 });   // плашка сезона и погоды
  const hits = (a, b) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 4 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 4;
  const onIsland = (r) => tiles.some((t) => Math.abs(r.x - t.x) < r.w / 2 + S * 0.9
    && r.y + r.h / 2 > t.y - S * SQ - 4 && r.y - r.h / 2 < t.y + S * SQ + L.sideDepth);
  const inFrame = (r) => r.x - r.w / 2 >= L.margin && r.x + r.w / 2 <= view.width - L.margin
    && r.y - r.h / 2 >= L.margin && r.y + r.h / 2 <= view.height - L.margin;
  const out = [];
  // Своя страна — первой (лучшее место), остальные — по id правителя.
  const list = [...groups.values()].filter((g) => g.name)
    .sort((a, b) => (b.realm.own - a.realm.own) || (a.realm.rulerId - b.realm.rulerId));
  for (const g of list) {
    const gx = g.tiles.reduce((s, t) => s + t.x, 0) / g.tiles.length;
    const gy = g.tiles.reduce((s, t) => s + t.y, 0) / g.tiles.length;
    let dx = gx - c0.x;
    let dy = (gy - c0.y) / SQ;
    if (Math.hypot(dx, dy) < 1) { dx = -1; dy = 0.35; }   // страна под слаймом — слева
    const base = Math.atan2(dy, dx);
    const own = !!g.realm.own;
    const box = { w: g.name.length * (own ? L.charW.own : L.charW.other) + L.padX, h: own ? L.h.own : L.h.other };
    const color = realmColor(g.realm.rulerId);
    let placed = null;
    for (const da of L.angles) {
      const a = base + (da * Math.PI) / 180;
      for (let k = S; k < view.width; k += 6) {
        const r = { ...box, x: c0.x + Math.cos(a) * k, y: c0.y + Math.sin(a) * k * SQ };
        if (onIsland(r)) continue;
        if (inFrame(r) && !boxes.some((b) => hits(r, b))) placed = r;
        break;
      }
      if (placed) break;
    }
    if (!placed) continue;
    boxes.push(placed);
    out.push({ text: g.name, own, color: color.hex, line: color.line, ...placed });
  }
  return out;
}

/**
 * Постоянная клетка рейд-босса на карте (GDD §15.5): не зависит от положения слайма.
 * Страж руин — первая по (q, r) клетка руин территории. Остальные — середина территории (клетка,
 * ближайшая к среднему q, r, как world.getTerritoryCenterCell), если подходит по ландшафту ресурса
 * босса; иначе первая подходящая по (q, r); подходящих нет — середина.
 * @param {object} boss resource, boss_key
 * @param {{q,r,terrain}[]} cells все клетки территории
 * @param {{q,r}[]} ruins клетки руин территории
 */
function bossCell(boss, cells, ruins = []) {
  const byQR = (a, b) => (a.q - b.q) || (a.r - b.r);
  if (boss.resource === RUINS.resource) return [...ruins].sort(byQR)[0] || null;
  if (!cells.length) return null;
  const sorted = [...cells].sort(byQR);
  const mq = sorted.reduce((s, c) => s + c.q, 0) / sorted.length;
  const mr = sorted.reduce((s, c) => s + c.r, 0) / sorted.length;
  const center = sorted.reduce((best, c) => (Math.hypot(c.q - mq, c.r - mr) < Math.hypot(best.q - mq, best.r - mr) ? c : best));
  const terrains = GATHERABLES[boss.resource]?.terrains || [];
  if (!terrains.length || terrains.includes(center.terrain)) return center;
  return sorted.find((c) => terrains.includes(c.terrain)) || center;
}

/**
 * Постройки одной клетки: основная, кварталы ратуши, шалаши. Основная — ратуша, иначе первая
 * постройка не шалаш без quarter_of. Кварталы — с quarter_of; если колонку не выбрали, всё не-шалашное
 * рядом с ратушей — её кварталы (кварталы бывают только на клетке ратуши).
 */
function splitCellBuildings(list) {
  const huts = list.filter((b) => b.kind === 'hut');
  const rest = list.filter((b) => b.kind !== 'hut');
  const main = rest.find((b) => b.kind === 'town_hall' && !b.quarter_of) || rest.find((b) => !b.quarter_of) || null;
  const quarters = rest.filter((b) => b !== main);
  return { main, quarters, huts };
}

/** Без эмодзи в начале: canvas их не рисует (правило Farm-tg). */
function plain(text) {
  const s = String(text).replace(/^[^\p{L}\p{N}]+/u, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Сезон и погода для картинки: ключи для оформления и две строки плашки. */
function climateOf(now, lang) {
  const season = worldSim.seasonAt(now);
  const weather = worldSim.weatherAt(now);
  const day = Math.floor((now - season.startsAt) / worldSim.DAY) + 1;
  return {
    season: season.key,
    weather: weather.key,
    weatherFrom: weather.from.getTime(),
    day,
    lines: [
      plain(translate(lang, 'map.climate_season', { season: translate(lang, `season.${season.key}`), day })),
      plain(translate(lang, 'map.climate_weather', {
        weather: translate(lang, `weather.${weather.key}`), until: worldSim.localHm(weather.to)
      }))
    ]
  };
}

/** Подпись сцены для кеша file_id: одинаковая сцена — одна картинка. */
function sceneSignature(scene) {
  const round = (n) => Math.round(n);
  return JSON.stringify({
    t: scene.tiles.map((t) => [t.q, t.r, t.terrain, t.territoryId, t.more || 0, t.fog ? 1 : 0, t.realm ? [t.realm.rulerId, t.realm.own ? 1 : 0] : 0,
      t.objects.map((o) => [o.asset, o.overlay || '', o.slot, o.size, o.hp ?? '', o.reserve || '', o.rare ? 1 : 0, ...(o.relation ? [o.relation] : [])]),
      t.icons.map((i) => [i.resource, i.level])]),
    l: scene.labels.map((l) => [l.text, round(l.x), round(l.y)]),
    rl: (scene.realmLabels || []).map((l) => [l.text, l.own ? 1 : 0, l.color, round(l.x), round(l.y)]),
    c: (scene.context || []).map((c) => [c.q, c.r, c.terrain, c.flooded ? 1 : 0]),
    ...(scene.route ? { rt: [scene.route.points.map((p) => [round(p.x), round(p.y)]), scene.route.target ? 1 : 0] } : {}),
    ...(scene.roads?.length ? { rd: scene.roads.map((x) => [x.q, x.r, x.dir, x.building ? 2 : x.broken ? 1 : 0]) } : {}),
    v: scene.view || 'bot',
    w: scene.climate ? [scene.climate.season, scene.climate.weather, scene.climate.weatherFrom, scene.climate.lines] : null,
    f: scene.tiles.filter((t) => t.flooded).map((t) => [t.q, t.r])
  });
}

module.exports = {
  buildMapScene, sceneSignature, cellsInRadius, cellHash, buildingAssets, splitCellBuildings, bossCell, climateOf, moundLift, routeLine
};
