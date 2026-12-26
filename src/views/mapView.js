'use strict';

// Read-модель экрана «🗺 Карта» (GDD §13.8, §15.5; docs/tech/web-client.md §3.5): геометрия сцены
// окрестности (та же, что рисует бот — mapScene) для наложения в браузере, стрелки шага, кто рядом,
// цели «Идти к…», метки, доступные действия. Сама картинка — JPEG тем же рендерером
// (GET /api/map/image), подпись сцены — в scene.signature для кеша. Живая карта сайта берёт слои
// земли и верха (?layer=ground|top), а объекты рисует сама — спрайты по scene.objects, ход слайма
// анимирует по motion.

const { shownKind } = require('../sim/building');
const crypto = require('crypto');
const hex = require('../sim/hex');
const worldSim = require('../sim/world');
const coords = require('../sim/coords');
const { isPassable } = require('../sim/terrain');
const { stepDurationMs } = require('../sim/movement');
const { roadFactor } = require('../sim/roads');
const roadsRepo = require('../repositories/roads');
const { remainingRoute } = require('../services/biomeMap');
const mapScene = require('../services/mapScene');
const world = require('../repositories/world');
const players = require('../repositories/players');
const { withRelations } = require('../repositories/relations');
const items = require('../repositories/items');
const land = require('../repositories/land');
const waypoints = require('../services/waypointService');
const { starterExit } = require('../services/starterExitService');
const { MAP_RENDER, MAP_VIEWS } = require('../constants/map-render');
const { spriteQuery } = require('../services/mapSprites');
const { frameTint } = require('../services/mapAtmosphere');
const { describeNeighbourhood } = require('../handlers/map-describe');
const { translate } = require('../locales');
const { resolveSlime, unlockedFor, tutorialOf, slimeCore, stoppable } = require('./common');

const DIRS = ['nw', 'ne', 'w', 'e', 'sw', 'se'];

/**
 * Стрелки шага: куда ведёт каждое из шести направлений — ландшафт соседа, проходимость, разлив и
 * время шага с учётом сезона, погоды и перегруза (та же формула, что у подписи стрелки бота).
 * @returns {Promise<{dir, q, r, terrain, passable, flooded, stepMs}[]>}
 */
async function arrowsOf(db, slime, now, slow = 1) {
  const fx = worldSim.effectsAt(now);
  const raw = await world.loadTerrainMap(db);
  const terrainAt = worldSim.seasonalTerrain(raw, fx.flooded);
  const roads = await roadsRepo.activeRoadsAt(db, slime);
  return DIRS.map((dir) => {
    const to = hex.neighbor(slime.q, slime.r, dir);
    const terrain = raw(to.q, to.r) || null;
    const passable = Boolean(terrain) && isPassable(terrain);
    const flooded = passable && terrainAt(to.q, to.r) !== terrain;
    return { dir, q: to.q, r: to.r, xy: coords.display(to.q, to.r), terrain, passable, flooded, stepMs: passable ? stepDurationMs(terrainAt(to.q, to.r), fx.stepMultiplier * slow * roadFactor(roads, slime, to)) : null };
  });
}

/** Сезон, день и погода сейчас (GDD §3.11) — ключи для клиента. */
function climateOf(now) {
  const s = worldSim.seasonAt(now);
  return { season: s.key, day: Math.floor((now - s.startsAt) / worldSim.DAY) + 1, weather: worldSim.weatherAt(now).key };
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Объекты сцены для живой карты сайта — в порядке рисования рендерера (ряды сзади вперёд, в ряду по
 * y): точка опоры (ноги) в координатах сцены, адреса спрайтов фигуры и тени. self — свой слайм
 * (браузер рисует под ним кольцо и двигает его по motion); h — высота фигуры (кольцо, прыжок).
 */
function objectsOf(scene, assets) {
  const season = scene.climate?.season || null;
  const v = assets ? `&v=${encodeURIComponent(assets)}` : '';
  return scene.rows.flatMap((row) => row.objects).map((o) => ({
    type: o.type, x: round1(o.x), y: round1(o.y), h: Math.round(o.size), self: Boolean(o.self),
    sprite: `/api/map/sprite?${spriteQuery(o, season)}${v}`,
    shadow: `/api/map/sprite?${spriteQuery(o, season, 'shadow')}${v}`
  }));
}

/**
 * Текущий шаг слайма в пути (GDD §15.2) для анимации на сайте: из какой клетки, в какую, когда шаг
 * начался и когда слайм будет в следующей клетке. Начало — activity.step_at (пишет movementService);
 * у занятий без него — next_at минус время шага в эту клетку (стрелка с сезоном, погодой, перегрузом).
 * @returns {{from:{q,r}, to:{q,r}, startsAt:string, arrivesAt:string}|null}
 */
function motionOf(slime, arrows) {
  const act = slime.activity;
  if (!act || act.type !== 'move' || !act.next_at || !Array.isArray(act.path)) return null;
  const to = act.path[act.step];
  if (!to) return null;
  const arrivesAt = new Date(act.next_at);
  let startsAt = act.step_at ? new Date(act.step_at) : null;
  if (!startsAt || Number.isNaN(startsAt.getTime())) {
    const arrow = arrows.find((a) => a.q === to.q && a.r === to.r);
    if (!arrow?.stepMs) return null;
    startsAt = new Date(arrivesAt.getTime() - arrow.stepMs);
  }
  if (Number.isNaN(arrivesAt.getTime()) || startsAt >= arrivesAt) return null;
  return { from: { q: slime.q, r: slime.r }, to: { q: to.q, r: to.r }, startsAt: startsAt.toISOString(), arrivesAt: arrivesAt.toISOString() };
}

/**
 * Погода для живой карты (сайт рисует её частицами, слой top — без неё): сезон и вид погоды
 * (GDD §3.11), seed — от начала погоды и клетки (как у рендерера: картинка не прыгает при
 * перечитывании), середина острова (туман гуще к краям), верх плашки сезона (тучи над ней) и
 * адреса картинок туч и тумана (docs/art).
 */
function weatherOf(scene, assets) {
  const c = scene.climate;
  if (!c) return null;
  const v = assets ? `?v=${encodeURIComponent(assets)}` : '';
  return {
    season: c.season, kind: c.weather,
    seed: ((Math.floor((c.weatherFrom || 0) / 1000) ^ Math.imul(scene.center.q + 7, 2654435761) ^ scene.center.r) >>> 0),
    centerY: Math.round(scene.climateCenterY ?? scene.height / 2), top: Math.round(scene.climateTop ?? 120),
    // Строки плашки сезона и погоды: в широком виде (без плашки на картинке) её рисует сайт.
    lines: c.lines || [],
    images: { cloud: `/api/map/assets/weather/cloud.png${v}`, fog: `/api/map/assets/weather/fog.png${v}` }
  };
}

/**
 * Геометрия сцены для наложения в браузере: клетки с экранными координатами и что на них, объекты
 * для живой карты и цвет, которым их красит погода (tint). assets — версия ассетов (кеш спрайтов).
 */
function geometryOf(scene, lang, { assets = null } = {}) {
  // xy — координаты для игрока («x, y», sim/coords), x/y — экранные.
  const tiles = scene.tiles.map((t) => ({
    q: t.q, r: t.r, xy: coords.display(t.q, t.r), x: Math.round(t.x), y: Math.round(t.y), terrain: t.terrain, territoryId: t.territoryId, distance: t.distance,
    flooded: Boolean(t.flooded), passable: isPassable(t.terrain),
    slimes: t.objects.filter((o) => o.type === 'slime' && !o.self).length + (t.more || 0),
    buildings: t.objects.filter((o) => o.type === 'building').map((o) => o.asset.replace(/^buildings\/(site\/)?/, '')),
    monsters: t.objects.filter((o) => o.type === 'monster').map((o) => o.asset.replace(/^monsters\//, '')),
    boss: t.objects.filter((o) => o.type === 'boss').map((o) => ({ key: o.asset.replace(/^monsters\//, ''), hp: o.hp, hpMax: o.maxHp }))[0] || null,
    icons: t.icons.map((i) => ({ resource: i.resource, level: i.level })),
    realm: t.realm ? { rulerId: t.realm.rulerId, own: t.realm.own } : null,
    fog: Boolean(t.fog) // туман войны (GDD §15.6): клетка вне поля зрения рода
  }));
  return {
    signature: imageSignature(scene, lang),
    width: scene.width, height: scene.height, hex: { size: MAP_RENDER.hexSize, squash: MAP_RENDER.squash },
    view: scene.view || 'bot', chrome: scene.chrome !== false,
    tiles,
    context: scene.context.map((c) => ({ q: c.q, r: c.r, xy: coords.display(c.q, c.r), x: Math.round(c.x), y: Math.round(c.y), terrain: c.terrain, distance: c.distance, passable: isPassable(c.terrain), flooded: Boolean(c.flooded) })),
    labels: scene.labels.map((l) => ({ territoryId: l.territoryId, text: l.text, x: Math.round(l.x), y: Math.round(l.y) })),
    realmLabels: (scene.realmLabels || []).map((l) => ({ text: l.text, own: Boolean(l.own), color: l.color, x: Math.round(l.x), y: Math.round(l.y) })),
    objects: objectsOf(scene, assets),
    tint: frameTint(scene.climate),
    weather: weatherOf(scene, assets)
  };
}

/**
 * Цели «Идти к…» (GDD §15.5) — те же, что в боте (goto-targets.js) и шаге «Идти» в АФК: выход из
 * стартовой зоны (пока в ней), её центр, постройки и стройки рода, метки рода, территории района.
 * @returns {Promise<{key, kind, q, r, steps, name?, buildingKind?, status?}[]>}
 */
async function gotoTargetsOf(db, slime, cell) {
  const out = [];
  const at = (c) => ({ q: c.q, r: c.r, xy: coords.display(c.q, c.r), steps: hex.distance(slime, c) });
  const exit = await starterExit(db, slime);
  if (exit) out.push({ key: 'exit', kind: 'exit', ...at(exit) });
  const spawn = await world.getSpawnCell(db);
  if (spawn) out.push({ key: 'start', kind: 'start', ...at(spawn) });
  for (const b of await waypoints.houseBuildings(db, slime.house_id)) {
    out.push({ key: `b${b.id}`, kind: 'building', ...at(b), name: b.name || null, buildingKind: b.kind, status: b.status });
  }
  for (const w of await waypoints.list(db, slime.house_id)) {
    out.push({ key: `m${w.id}`, kind: 'waypoint', ...at(w), name: w.name || null, terrain: w.terrain || null, territory: { ru: w.name_ru, en: w.name_en } });
  }
  if (cell?.district_id != null) {
    for (const tr of await world.listTerritoriesOfDistrict(db, cell.district_id)) {
      const c = await world.getTerritoryCenterCell(db, tr.id);
      if (c) out.push({ key: `t${tr.id}`, kind: 'territory', ...at(c), territory: { ru: tr.name_ru, en: tr.name_en }, starterZone: Boolean(tr.is_starter_zone) });
    }
  }
  return out;
}

/** Метки рода (GDD §15.5): список, предел, можно ли править, куда можно поставить. */
async function waypointsOf(db, slime, cell, canEdit) {
  const list = (await waypoints.list(db, slime.house_id)).map((w) => ({
    id: w.id, q: w.q, r: w.r, xy: coords.display(w.q, w.r), name: w.name || null, terrain: w.terrain || null, territory: { ru: w.name_ru, en: w.name_en }
  }));
  const max = await waypoints.limitOf(db, slime.house_id);
  const travel = await waypoints.travel(db, slime.id);
  const mastered = Boolean(travel.mastered_at);
  const editable = canEdit && mastered;
  const hereMarked = list.some((w) => w.q === slime.q && w.r === slime.r);
  const candidates = [];
  if (editable && list.length < max) {
    if (!hereMarked) candidates.push({ q: slime.q, r: slime.r, xy: coords.display(slime.q, slime.r), terrain: cell.terrain, territory: { ru: cell.territory_ru, en: cell.territory_en }, here: true });
    for (const c of await waypoints.recentCells(db, slime)) candidates.push({ q: c.q, r: c.r, xy: coords.display(c.q, c.r), terrain: c.terrain || null, territory: { ru: c.name_ru, en: c.name_en }, here: false });
  }
  return { list, max, mastered, editable, candidates };
}

/**
 * Действия экрана «Карта». В пути — только «Стоп» (как в боте: стрелок нет). Свободный живой слайм:
 * шаг стрелкой в проходимую клетку, «идти» в любую клетку сцены (клик по карте), цели «Идти к…»,
 * правка меток. Путь новичка (sim/tutorial.js): карта с шага «eat» (map_move), «Идти к…» — goto,
 * метки — waypoints; «Стоп» — всегда.
 */
function mapActions(slime, { arrows, targets, marks }, unlocked) {
  const actions = [];
  if (stoppable(slime)) actions.push({ name: 'stop' });
  const free = slime.state !== 'dead' && !slime.activity;
  if (free && unlocked('map_move')) {
    for (const a of arrows) if (a.passable) actions.push({ name: 'step', dir: a.dir, q: a.q, r: a.r, terrain: a.terrain, flooded: a.flooded, stepMs: a.stepMs });
    actions.push({ name: 'move' });
  }
  if (free && unlocked('goto')) for (const t of targets) actions.push({ name: 'goto', target: t.key, kind: t.kind, q: t.q, r: t.r, steps: t.steps });
  if (marks.editable) {
    for (const c of marks.candidates) actions.push({ name: 'waypoint_add', q: c.q, r: c.r, here: c.here });
    for (const w of marks.list) {
      actions.push({ name: 'waypoint_rename', id: w.id });
      actions.push({ name: 'waypoint_remove', id: w.id });
    }
  }
  return actions;
}

/**
 * Модель «Карты» для слайма. mapPhoto — сервис сцены (createMapPhotoService: sceneFor); lang — язык
 * подписей сцены (названия территорий и стран — данные мира, не локаль); view — 'wide' для живой
 * карты сайта (радиус 4 под камеру, MAP_VIEWS), иначе — сцена бота.
 */
async function mapModel(db, slime, { now = new Date(), unlocked = () => true, lang = 'ru', mapPhoto, user = null, accessible = false, view = null } = {}) {
  const sceneView = MAP_VIEWS[view] || MAP_VIEWS.bot;
  if (!unlocked('menu.map')) return { now: now.toISOString(), locked: tutorialOf(user) || { step: 'eat', n: 3, total: 8 }, slime: slimeCore(slime, now) };
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const { factor: slow, load } = await items.stepFactorOf(db, slime.id); // перегруз — дольше, обувь — быстрее (GDD §3.13)
  const [scene, nearby, arrows, here, targets, marks] = await Promise.all([
    mapPhoto ? mapPhoto.sceneFor(db, slime, lang, sceneView) : null,
    players.listSlimesAtCell(db, slime.q, slime.r, slime.id),
    arrowsOf(db, slime, now, slow),
    land.buildingsAt(db, slime.q, slime.r),
    unlocked('goto') ? gotoTargetsOf(db, slime, cell) : [],
    waypointsOf(db, slime, cell, unlocked('waypoints'))
  ]);
  const owner = cell?.territory_id && !cell.is_starter_zone ? await land.ownerInfo(db, cell.territory_id) : null;
  // Режим для незрячих (GDD §8.4): окрестность текстом вместо картинки — те же строки, что у бота.
  const description = accessible
    ? await describeNeighbourhood(db, slime, { t: (key, params) => translate(lang, key, params), lang, now })
    : null;
  return {
    now: now.toISOString(),
    locked: null,
    description,
    slime: slimeCore(slime, now),
    cell: {
      q: slime.q, r: slime.r, xy: coords.display(slime.q, slime.r), terrain: cell.terrain, territoryId: cell.territory_id ?? null, starterZone: Boolean(cell.is_starter_zone),
      region: { ru: cell.region_ru, en: cell.region_en }, district: { ru: cell.district_ru, en: cell.district_en }, territory: { ru: cell.territory_ru, en: cell.territory_en },
      owner: owner?.owner_house_id ? { houseId: owner.owner_house_id, own: owner.owner_house_id === slime.house_id, houseName: owner.house_name || null, firstSlime: owner.first_slime || null, realmName: owner.realm_name || null, access: owner.access, toll: owner.access === 'toll' ? { coin: owner.toll_coin, amount: owner.toll_amount } : null } : null,
      buildings: here.filter((b) => b.status !== 'abandoned').map((b) => ({ id: b.id, kind: b.kind, look: shownKind(b), status: b.status, houseId: b.house_id, own: b.house_id === slime.house_id }))
    },
    climate: climateOf(now),
    nearby: (await withRelations(db, slime.house_id, nearby)).map((s) => ({ id: s.id, relation: s.relation, name: s.name, houseId: s.house_id, houseName: s.house_name || null, own: s.house_id === slime.house_id })),
    arrows,
    overload: load.over,
    route: remainingRoute(slime.activity),
    motion: motionOf(slime, arrows),
    scene: scene ? geometryOf(scene, lang, { assets: mapPhoto?.assetsVersion ? mapPhoto.assetsVersion() : null }) : null,
    targets,
    waypoints: marks,
    actions: mapActions(slime, { arrows, targets, marks }, unlocked)
  };
}

/** Экран «Карта» для игрока: слайм рода по slimeId (чужой или нет — свой). Рода без слаймов — null. */
async function mapView(db, { user, house }, slimeId, { now = new Date(), lang = 'ru', mapPhoto, view = null } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return mapModel(db, slime, { now, unlocked: unlockedFor(user), lang, mapPhoto, user, accessible: Boolean(user?.accessible), view });
}

/** Подпись сцены для адреса картинки (та же, что scene.signature в модели): язык и сцена. */
function imageSignature(scene, lang) {
  return crypto.createHash('sha1').update(`${lang}|${mapScene.sceneSignature(scene)}`).digest('hex').slice(0, 16);
}

module.exports = { mapView, mapModel, mapActions, arrowsOf, climateOf, geometryOf, objectsOf, motionOf, weatherOf, gotoTargetsOf, imageSignature, DIRS };
