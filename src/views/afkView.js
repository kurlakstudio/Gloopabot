'use strict';

// Read-модель экрана «🧠 АФК» (GDD §3.5, §13.8): состояние АФК и вдохновения, сценарии с шагами и
// уточнениями, реакции, справочники мастера шага (куда идти, что добывать, рецепты, товары, стройки,
// квесты, варианты «до какого момента»), доступные действия. Числа и ключи — без текста; имена
// территорий и меток — данные мира ({ ru, en }).

const behaviorSim = require('../sim/behavior');
const inspirationSim = require('../sim/inspiration');
const gatheringSim = require('../sim/gathering');
const coords = require('../sim/coords');
const items = require('../repositories/items');
const world = require('../repositories/world');
const waypoints = require('../services/waypointService');
const knowledgeService = require('../services/knowledgeService');
const { questTitle } = require('../handlers/quest-view');
const { translate } = require('../locales');
const { PRESETS, SHARED_SCENARIOS_MAX, SHARE_COST, STEP_CHOICES, STOCK_CHOICES, TACTICS, HP_THRESHOLDS, STOP_HP_CHOICES, BAD_FOOD, BED } = require('../constants/afk');
const { sleepPlace } = require('../sim/bed');
const { GATHERABLES } = require('../constants/gathering');
const { RECIPES } = require('../constants/recipes');
const { SEASONS } = require('../constants/world');
const { MARKET } = require('../constants/buildings');
const { SETTLEMENT } = require('../constants/settlement');
const { TRADE_GOODS, STORE_FOODS } = require('../sim/behaviorSteps');
const { gotoTargetsOf } = require('./mapView');
const treasury = require('../repositories/treasury');
const sharedScenarios = require('../services/sharedScenarioService');
const { resolveSlime, unlockedFor, tutorialOf, slimeCore } = require('./common');

/** Навыки, нужные шагам каждого вида мастера (как typeSkills в afk-handlers). */
const TYPE_SKILLS = Object.freeze({
  gather: [...new Set(Object.values(GATHERABLES).map((g) => g.skill))],
  cook: ['cooking'],
  craft: [...new Set(Object.values(RECIPES).filter((r) => r.skill !== 'cooking').map((r) => r.skill))],
  hunt: ['hunting'], market: ['trading'], site: ['construction'], siege: ['siege'], research: ['scholarship'],
  city_sweeper: [SETTLEMENT.roles.sweeper.skill], city_healer: [SETTLEMENT.roles.healer.skill], city_guard: [SETTLEMENT.roles.guard.skill]
});

/** Вдохновение (GDD §7.1): test | trial | active | none и до когда. */
function inspirationOf(slime, now) {
  if (inspirationSim.testMode()) return { mode: 'test', until: null };
  if (!inspirationSim.isActive(slime, now)) return { mode: 'none', until: null };
  return { mode: slime.inspiration_source === 'trial' ? 'trial' : 'active', until: new Date(slime.inspired_until).toISOString() };
}

/** Что собирать в заготовке «Собирать»: ресурс клетки, сначала по освоенному навыку; иначе ягоды. */
function forageResource(cell, mastered) {
  const here = cell ? gatheringSim.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled }) : [];
  return here.find((r) => mastered.has(GATHERABLES[r].skill)) || here[0] || 'berries';
}

/** Имена целей шагов «Идти» — данные мира для подписи шага (как territoryNames у бота). */
async function goTargetNames(db, scenarios, houseId) {
  const names = {};
  const marks = null;
  for (const sc of scenarios) {
    for (const step of sc.steps || []) {
      if (step.type !== 'go' || !['building', 'territory', 'waypoint'].includes(step.target?.kind)) continue;
      const key = `${step.target.kind}:${step.target.id}`;
      if (names[key] !== undefined) continue;
      if (step.target.kind === 'building') {
        const { rows } = await db.query('SELECT kind, q, r, status FROM buildings WHERE id = $1', [step.target.id]);
        names[key] = rows[0] ? { buildingKind: rows[0].kind, status: rows[0].status, xy: coords.display(rows[0].q, rows[0].r) } : null;
      } else if (step.target.kind === 'territory') {
        const { rows } = await db.query('SELECT name_ru, name_en FROM territories WHERE id = $1', [step.target.id]);
        const c = await world.getTerritoryCenterCell(db, step.target.id);
        names[key] = rows[0] ? { territory: { ru: rows[0].name_ru, en: rows[0].name_en }, xy: c ? coords.display(c.q, c.r) : null } : null;
      } else {
        const list = marks || await waypoints.list(db, houseId);
        const w = list.find((x) => Number(x.id) === Number(step.target.id));
        names[key] = w ? { name: w.name || null, terrain: w.terrain || null, territory: { ru: w.name_ru, en: w.name_en }, xy: coords.display(w.q, w.r) } : null;
      }
    }
  }
  return names;
}

function stepView(step, names, mastered) {
  const skill = behaviorSim.stepSkill(step);
  const out = { ...step, skill, locked: Boolean(skill && !mastered.has(skill)) };
  if (step.type === 'go' && ['building', 'territory', 'waypoint'].includes(step.target?.kind)) out.targetInfo = names[`${step.target.kind}:${step.target.id}`] ?? null;
  return out;
}

function scenarioView(sc, index, names, mastered, afkState) {
  const refine = sc.refine || {};
  const stock = (refine.start_if || []).find((c) => c.field === 'stock_count') || null;
  const seasons = (refine.start_if || []).find((c) => c.field === 'season')?.seasons || null;
  return {
    id: sc.id, index, name: sc.name, enabled: Boolean(sc.enabled),
    steps: (sc.steps || []).map((s) => stepView(s, names, mastered)),
    repeat: Boolean(refine.repeat),
    stopHp: (refine.stop_if || []).find((c) => c.field === 'hp_pct')?.n || 0,
    seasons,
    stock: stock ? { item: stock.item, op: stock.op, n: stock.n } : null,
    missing: behaviorSim.missingMastery(sc, mastered),
    current: afkState?.scenario_id === sc.id ? { step: afkState.step ?? null } : null
  };
}

/** Общие сценарии рода (GDD §3.5.10): шаги и кому подойдут. */
async function sharedOf(db, houseId) {
  const list = await sharedScenarios.list(db, houseId);
  const names = await goTargetNames(db, list, houseId);
  const fits = await sharedScenarios.previewAll(db, houseId, list);
  return {
    max: SHARED_SCENARIOS_MAX, cost: SHARE_COST.amount, coin: SHARE_COST.coin, have: await treasury.count(db, houseId, SHARE_COST.coin),
    list: list.map((sc) => ({
      id: sc.id, name: sc.name, repeat: Boolean(sc.refine?.repeat),
      steps: sc.steps.map((s) => ({ ...stepView(s, names, new Set()), locked: false })),
      slimes: fits.get(sc.id).map((x) => ({ id: Number(x.slime.id), name: x.slime.name, emoji: x.slime.emoji || null, status: x.status, max: x.max ?? null, missing: x.missing }))
    }))
  };
}

/** Справочники мастера шага: списки и варианты — те же, что у кнопок бота. */
async function editorOf(db, slime, cell, mastered) {
  const goTargets = await gotoTargetsOf(db, slime, cell);
  const { rows: markets } = await db.query(
    `SELECT b.id, b.q, b.r FROM buildings b JOIN territories t ON t.id = b.territory_id
      WHERE t.district_id = $1 AND b.kind = 'market' AND b.status = 'active' AND b.house_id <> $2 ORDER BY b.id LIMIT 6`,
    [cell?.district_id ?? null, slime.house_id]
  );
  const { rows: stockRows } = await db.query(
    `SELECT DISTINCT i.type_key FROM items i LEFT JOIN buildings b ON i.container_type = 'storage' AND b.id = i.container_id
      WHERE (i.container_type = 'storage' AND b.house_id = $1 AND b.status IN ('active', 'neglected'))
         OR (i.container_type = 'slime' AND i.container_id = $2)
      ORDER BY i.type_key LIMIT 24`,
    [slime.house_id, slime.id]
  );
  const { rows: questRows } = await db.query(
    `SELECT q.* FROM quest_mastery m JOIN quests q ON q.id = m.quest_id WHERE m.slime_id = $1 AND q.status IN ('open', 'taken') ORDER BY q.id`,
    [slime.id]
  );
  const sites = (await waypoints.houseBuildings(db, slime.house_id)).filter((b) => b.status === 'site');
  return {
    goTargets: [
      ...goTargets.filter((g) => g.kind !== 'exit').map((g) => (g.kind === 'start' ? { ...g, key: 'starter', kind: 'starter' } : g)),
      { key: 'origin', kind: 'origin' }, { key: 'shelter', kind: 'shelter' }, { key: 'storage', kind: 'storage' },
      ...markets.map((b) => ({ key: `b${b.id}`, kind: 'building', buildingKind: 'market', status: 'active', q: b.q, r: b.r, xy: coords.display(b.q, b.r), foreign: true }))
    ],
    gatherables: Object.keys(GATHERABLES).map((resource) => ({ resource, skill: GATHERABLES[resource].skill, mastered: mastered.has(GATHERABLES[resource].skill) })),
    recipes: Object.keys(RECIPES).map((key) => ({ key, output: RECIPES[key].output, quantity: RECIPES[key].quantity || 1, skill: RECIPES[key].skill, cooking: RECIPES[key].skill === 'cooking', mastered: mastered.has(RECIPES[key].skill) })),
    tradeGoods: [...TRADE_GOODS],
    storeFoods: [...STORE_FOODS],
    stockItems: stockRows.map((r) => r.type_key),
    sites: sites.map((b) => ({ id: b.id, kind: b.kind, q: b.q, r: b.r, xy: coords.display(b.q, b.r) })),
    quests: questRows.map((q) => ({ id: q.id, template: q.template, title: { ru: questTitle((k, p) => translate('ru', k, p), q), en: questTitle((k, p) => translate('en', k, p), q) } })),
    types: Object.fromEntries(Object.entries(TYPE_SKILLS).map(([type, skills]) => [type, skills.some((s) => mastered.has(s))])),
    choices: { ...STEP_CHOICES, stock: STOCK_CHOICES, tactics: [...TACTICS], stopHp: [...STOP_HP_CHOICES], hpThresholds: [...HP_THRESHOLDS], badFood: [...BAD_FOOD.order], sleepPlace: [...BED.places], seasons: [...SEASONS], coins: [...MARKET.coins], prices: [...MARKET.prices], cityRoles: Object.keys(SETTLEMENT.roles) }
  };
}

/**
 * Действия экрана АФК. Включение — с шага «afk» пути новичка, сценарии — с шага «scenario», реакции,
 * порог здоровья, сезоны и склад — после пути (sim/tutorial.js UNLOCK). Выключение — всегда.
 */
function afkActions(slime, { scenarios, limits, presets, shared = null }, unlocked) {
  const actions = [];
  if (slime.afk) actions.push({ name: 'afk_off' });
  else if (unlocked('afk_on')) actions.push({ name: 'afk_on' });
  if (unlocked('slimes')) {
    for (const sc of scenarios) if (sc.steps.length) actions.push({ name: 'scenario_share', id: sc.id });
    for (const sc of shared?.list || []) actions.push({ name: 'shared_apply', id: sc.id }, { name: 'shared_delete', id: sc.id });
  }
  if (!unlocked('scenarios')) return actions;
  if (scenarios.length < limits.scenarios) {
    actions.push({ name: 'scenario_add', preset: null });
    for (const p of presets) actions.push({ name: 'scenario_add', preset: p.key, resource: p.resource || null });
  }
  const extras = unlocked('scenario_extras');
  for (const sc of scenarios) {
    actions.push({ name: 'scenario_toggle', id: sc.id, enabled: sc.enabled });
    if (sc.index > 0) actions.push({ name: 'scenario_up', id: sc.id });
    actions.push({ name: 'scenario_delete', id: sc.id });
    actions.push({ name: 'scenario_rename', id: sc.id });
    actions.push({ name: 'scenario_repeat', id: sc.id, repeat: sc.repeat });
    if (sc.steps.length < limits.steps) actions.push({ name: 'step_add', id: sc.id });
    sc.steps.forEach((_, index) => actions.push({ name: 'step_delete', id: sc.id, index }));
    if (extras) {
      actions.push({ name: 'scenario_stop_hp', id: sc.id });
      actions.push({ name: 'scenario_seasons', id: sc.id });
      actions.push({ name: 'scenario_stock', id: sc.id });
    }
  }
  if (unlocked('reactions')) actions.push({ name: 'reaction' });
  return actions;
}

/** Модель «АФК» для слайма. unlocked(feature) — путь новичка (бот: can(ctx, f)). */
async function afkModel(db, slime, { now = new Date(), unlocked = () => true, user = null, editor = true } = {}) {
  if (!unlocked('menu.afk')) return { now: now.toISOString(), locked: tutorialOf(user) || { step: 'scenario', n: 5, total: 8 }, slime: slimeCore(slime, now) };
  const behavior = behaviorSim.normalizeBehavior(slime.behavior);
  const skills = await items.listSkills(db, slime.id);
  const mastered = new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill));
  const limits = behaviorSim.behaviorLimits(skills, await knowledgeService.behaviorBonus(db, slime.house_id));
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  const names = await goTargetNames(db, behavior.scenarios, slime.house_id);
  const scenarios = behavior.scenarios.map((sc, i) => scenarioView(sc, i, names, mastered, slime.afk ? slime.afk_state : null));
  const forage = forageResource(cell, mastered);
  const presets = Object.entries(PRESETS).map(([key, preset]) => {
    const steps = key === 'forage_eat' ? [{ ...preset.steps[0], resource: forage }] : preset.steps;
    return { key, resource: key === 'forage_eat' ? forage : null, missing: behaviorSim.missingMastery({ steps }, mastered) };
  });
  const shared = unlocked('slimes') ? await sharedOf(db, slime.house_id) : null;
  const r = behavior.reactions;
  return {
    now: now.toISOString(),
    locked: null,
    slime: slimeCore(slime, now),
    afk: Boolean(slime.afk),
    inspiration: inspirationOf(slime, now),
    limits,
    mastered: [...mastered],
    scenarios,
    reactions: { hpLow: r.hpLow.threshold, toolBroken: r.toolBroken.action, attacked: r.attacked?.action || 'fight', badFood: r.badFood?.action || 'eat', sleepPlace: sleepPlace(r) },
    presets,
    shared,
    editor: editor ? await editorOf(db, slime, cell, mastered) : null,
    actions: afkActions(slime, { scenarios, limits, presets, shared }, unlocked)
  };
}

/** Экран «АФК» для игрока: слайм рода по slimeId. Рода без слаймов — null. */
async function afkView(db, { user, house }, slimeId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return afkModel(db, slime, { now, unlocked: unlockedFor(user), user });
}

module.exports = { afkView, afkModel, afkActions, scenarioView, stepView, forageResource, inspirationOf, TYPE_SKILLS };
