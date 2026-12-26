'use strict';

// Раздел 🧠 АФК: включение, сценарии (заготовки, правка мастером на кнопках), реакции
// (техдизайн слоя 3, §10). Цели шагов — только выбор из коротких списков; текстом вводится
// лишь имя сценария (GDD §3.5.6).
//
// Callback-данные: k:on | k:off | k:add | k:p:<preset|own> (own — свой сценарий с первого шага) | k:s:<id> | k:en|up|rep|hp|del|delok:<id>
//   k:ren:<id> — переименовать сценарий (имя следующим сообщением)
//   hc:* — общие сценарии рода (GDD §3.5.10): hc:o список, hc:v:<id> сценарий, hc:s|sr:<сценарий слайма> сохранить|заменить,
//   hc:a:<id>[:<отметки>] кому раздать, hc:g:<id>:<отметки> раздать, hc:d|dy:<id> удалить
//   k:sd:<id>:<i> — удалить шаг; мастер шага: k:as:<id> → k:at:<id>:<type> → k:a?:<id>:…
//   k:r | k:rh | k:rt — реакции; k:sea:<id> — сезоны сценария, k:sz:<id>:<season> — вкл/выкл сезон.

const coords = require('../sim/coords');
const { InlineKeyboard } = require('grammy');
const screens = require('./screens');
const players = require('../repositories/players');
const items = require('../repositories/items');
const treasury = require('../repositories/treasury');
const world = require('../repositories/world');
const waypoints = require('../services/waypointService');
const { gotoTargets, placeName, wayTo } = require('./goto-targets');
const behaviorSim = require('../sim/behavior');
const { sleepPlace } = require('../sim/bed');
const { AfkError } = require('../services/afkService');
const { pendingInput } = require('../services/pendingInput');
const { stepText, scenarioMark } = require('./afk-view');
const { escapeHtml } = require('../utils/html');
const { AFK, SHARED_SCENARIOS_MAX, SHARE_COST, SCENARIO_NAME_MAX, PRESETS, STEP_CHOICES, STOCK_CHOICES, TACTICS } = require('../constants/afk');
const { GATHERABLES } = require('../constants/gathering');
const gatheringSim = require('../sim/gathering');
const { RECIPES } = require('../constants/recipes');
const { SEASONS } = require('../constants/world');
const { MARKET } = require('../constants/buildings');
const { questTitle } = require('./quest-view');
const { ITEM_TYPES, QUALITY_ICON } = require('../constants/items');
const { STORE_FOODS } = require('../sim/behaviorSteps');
const shared = require('../services/sharedScenarioService');
const { slimeLabel } = require('../sim/slime-tag');
const pickMask = require('../utils/pick-mask');

// Что возят и продают сценарии (слой 7c): ресурсы, еда и монеты — без снаряжения.
const TRADE_GOODS = Object.keys(ITEM_TYPES).filter((k) => ITEM_TYPES[k].kind !== 'gear');

function registerAfkHandlers(bot, { database, afk, showSection, currentSlime }) {
  const awaitingName = pendingInput(database, 'scenario_name'); // { slimeId, id } — имя сценария текстом

  async function edit(ctx, text, kb) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  /** Выполнить правку; ошибку — всплывающим сообщением. @returns {boolean} удалось ли */
  async function attempt(ctx, fn, okKey = null) {
    try {
      await fn();
      await ctx.answerCallbackQuery(okKey ? ctx.t(okKey) : undefined);
      return true;
    } catch (err) {
      if (!(err instanceof AfkError)) throw err;
      const missing = (err.details.missing || []).map((s) => ctx.t(`skill.${s}`)).join(', ');
      await ctx.answerCallbackQuery({ text: ctx.t(`afk.error_${err.code}`, { missing, max: err.details.max, n: err.details.n }), show_alert: true });
      return false;
    }
  }

  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  // ── Включение ───────────────────────────────────────────────────────────────
  bot.callbackQuery(/^k:(on|off)$/, (ctx) => withSlime(ctx, async (slime) => {
    const on = ctx.match[1] === 'on';
    if (await attempt(ctx, () => afk.setAfk(slime.id, on), on ? (slime.hold ? 'afk.turned_on_hold' : 'afk.turned_on') : 'afk.turned_off')) {
      await showSection(ctx, 'afk', { edit: true });
    }
  }));

  // «⚓ Стоять здесь» (GDD §3.5.9): включает и выключает; АФК при этом выключается.
  bot.callbackQuery('s:hold', (ctx) => withSlime(ctx, async (slime) => {
    const { hold, afkOff } = await afk.setHold(slime.id, !slime.hold);
    await ctx.answerCallbackQuery(ctx.t(hold ? (afkOff ? 'slime.hold_on_afk' : 'slime.hold_on') : 'slime.hold_off'));
    await showSection(ctx, 'slime', { edit: true });
  }));

  // ── Заготовки ───────────────────────────────────────────────────────────────
  /** Освоенные навыки слайма. */
  async function masteredOf(slimeId) {
    return new Set((await items.listSkills(database, slimeId)).filter((s) => s.mastered_at).map((s) => s.skill));
  }

  const mark = (ok) => (ok ? '✅' : '🔒');

  /** «✅ Уже освоено: Собирательство, Кулинария» — чтобы сразу видеть, что можно доверить АФК. */
  function masteredLine(ctx, mastered) {
    if (!mastered.size) return ctx.t('afk.mastered_none');
    return ctx.t('afk.mastered_list', { list: [...mastered].map((s) => ctx.t(`skill.${s}`)).join(', ') });
  }

  /** Что собирать в «Собирать»: ресурс клетки слайма, сначала по освоенному навыку; иначе ягоды. */
  async function forageResource(slime, mastered) {
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const here = cell ? gatheringSim.gatherablesAt(cell.terrain, { town: cell.is_town, spoiled: cell.spoiled }) : [];
    return here.find((r) => mastered.has(GATHERABLES[r].skill)) || here[0] || 'berries';
  }

  /** Заготовки сценариев: { key, label, missing } — missing — каких навыков не хватает. */
  function presetsFor(ctx, mastered, forage) {
    return Object.entries(PRESETS).map(([key, preset]) => {
      const steps = key === 'forage_eat' ? [{ ...preset.steps[0], resource: forage }] : preset.steps;
      const label = key === 'forage_eat' ? ctx.t('afk.preset_forage_res', { resource: ctx.t(`item.${forage}`) }) : ctx.t(`afk.preset_${key}`);
      return { key, label, missing: behaviorSim.missingMastery({ steps }, mastered) };
    });
  }

  // «🔒 Ещё не открыто» (GDD §3.5.6): заготовки, для которых не освоен навык, — и какой.
  bot.callbackQuery('k:addl', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const mastered = await masteredOf(slime.id);
    const lines = [ctx.t('afk.presets_locked_title'), ''];
    for (const p of presetsFor(ctx, mastered, await forageResource(slime, mastered)).filter((x) => x.missing.length)) {
      lines.push(ctx.t('afk.preset_locked_line', { name: p.label, skills: p.missing.map((s) => ctx.t(`skill.${s}`)).join(', ') }));
    }
    await edit(ctx, lines.join('\n'), new InlineKeyboard().text(ctx.t('common.back'), 'k:add'));
  }));

  // ➕: свой сценарий с первого шага — или заготовка (её потом можно править).
  bot.callbackQuery('k:add', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const mastered = await masteredOf(slime.id);
    const forage = await forageResource(slime, mastered);
    const kb = new InlineKeyboard().text(ctx.t('afk.btn_own_scenario'), 'k:p:own').row();
    const list = presetsFor(ctx, mastered, forage);
    for (const p of list.filter((x) => !x.missing.length)) kb.text(`✅ ${p.label}`, `k:p:${p.key}`).row();
    const locked = list.filter((x) => x.missing.length).length;
    if (locked) kb.text(ctx.t('afk.btn_presets_locked', { n: locked }), 'k:addl').row();
    kb.text(ctx.t('common.back'), 'm:afk');
    await edit(ctx, [ctx.t('afk.presets_title'), '', masteredLine(ctx, mastered), ctx.t('afk.legend')].join('\n'), kb);
  }));

  bot.callbackQuery(/^k:p:([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const key = ctx.match[1];
    let id;
    if (key === 'own') {
      // Пустой сценарий — и сразу выбор первого шага.
      const n = behaviorSim.normalizeBehavior(slime.behavior).scenarios.length + 1;
      if (await attempt(ctx, async () => { id = await afk.addPreset(slime.id, null, ctx.t('afk.own_name', { n })); })) {
        await showStepWizard(ctx, slime, id);
      }
      return;
    }
    const mastered = await masteredOf(slime.id);
    const resource = key === 'forage_eat' ? await forageResource(slime, mastered) : null;
    const name = resource ? ctx.t('afk.preset_forage_res', { resource: ctx.t(`item.${resource}`) }) : ctx.t(`afk.preset_${key}`);
    if (await attempt(ctx, async () => { id = await afk.addPreset(slime.id, key, name, { resource }); })) {
      await showScenario(ctx, slime.id, id);
    }
  }));

  // ── Экран сценария ──────────────────────────────────────────────────────────
  async function showScenario(ctx, slimeId, id) {
    const slime = await players.getSlime(database, slimeId);
    const behavior = behaviorSim.normalizeBehavior(slime.behavior);
    const sc = behavior.scenarios.find((s) => s.id === id);
    if (!sc) return showSection(ctx, 'afk', { edit: true });
    const skills = await items.listSkills(database, slime.id);
    const mastered = new Set(skills.filter((s) => s.mastered_at).map((s) => s.skill));
    const limits = behaviorSim.behaviorLimits(skills, await require('../services/knowledgeService').behaviorBonus(database, slime.house_id));
    const names = await territoryNames(sc, ctx, slime.house_id);
    const stopHp = (sc.refine?.stop_if || []).find((c) => c.field === 'hp_pct')?.n || 0;

    const lines = [
      ctx.t('afk.scenario_title', { name: escapeHtml(sc.name), mark: scenarioMark(ctx.t, sc, mastered) }),
      '',
      ctx.t('afk.steps_title', { n: sc.steps.length, max: limits.steps })
    ];
    if (!sc.steps.length) lines.push(ctx.t('afk.steps_empty'));
    sc.steps.forEach((step, i) => {
      const skill = behaviorSim.stepSkill(step);
      const lock = skill && !mastered.has(skill) ? ' 🔒' : '';
      lines.push(`${i + 1}. ${stepText(ctx.t, step, names)}${lock}`);
    });
    lines.push('', ctx.t(sc.refine?.repeat ? 'afk.repeat_on' : 'afk.repeat_off'));
    lines.push(stopHp ? ctx.t('afk.stop_hp', { n: stopHp }) : ctx.t('afk.stop_none'));
    lines.push(ctx.t('afk.seasons_line', { seasons: seasonsText(ctx, sc) }));
    lines.push(stockText(ctx, sc));

    const kb = new InlineKeyboard()
      .text(ctx.t(sc.enabled ? 'afk.btn_disable' : 'afk.btn_enable'), `k:en:${id}`)
      .text(ctx.t('afk.btn_up'), `k:up:${id}`).row();
    if (sc.steps.length < limits.steps) kb.text(ctx.t('afk.btn_add_step'), `k:as:${id}`).row();
    sc.steps.forEach((_, i) => kb.text(ctx.t('afk.btn_del_step', { n: i + 1 }), `k:sd:${id}:${i}`));
    if (sc.steps.length) kb.row();
    // Путь новичка (GDD §9.4): порог здоровья, сезоны и склад — после пути.
    const extras = screens.can(ctx, 'scenario_extras');
    kb.text(ctx.t(sc.refine?.repeat ? 'afk.btn_repeat_on' : 'afk.btn_repeat_off'), `k:rep:${id}`);
    if (extras) kb.text(ctx.t('afk.btn_stop_hp', { n: stopHp || '—' }), `k:hp:${id}`);
    kb.row();
    if (extras) kb.text(ctx.t('afk.btn_seasons'), `k:sea:${id}`).text(ctx.t('afk.btn_stock'), `k:stk:${id}`).row();
    kb.text(ctx.t('afk.btn_rename'), `k:ren:${id}`);
    if (sc.steps.length && screens.can(ctx, 'slimes')) kb.text(ctx.t('afk.btn_share'), `hc:s:${id}`);
    kb.row();
    kb.text(ctx.t('afk.btn_delete'), `k:del:${id}`).text(ctx.t('common.back'), 'm:afk');
    return edit(ctx, lines.join('\n'), kb);
  }

  // ── Условие «на складе рода» (запускать, если на складе есть X / меньше X) ─────
  const stockCond = (sc) => (sc.refine?.start_if || []).find((c) => c.field === 'stock_count') || null;
  const OPS = { ge: '>=', lt: '<' };

  function stockText(ctx, sc) {
    const c = stockCond(sc);
    if (!c) return ctx.t('afk.stock_none');
    return ctx.t(c.op === '<' ? 'afk.stock_lt' : 'afk.stock_ge', { item: ctx.t(`item.${c.item}`), n: c.n });
  }

  async function findSc(slimeId, id) {
    const slime = await players.getSlime(database, slimeId);
    return behaviorSim.normalizeBehavior(slime.behavior).scenarios.find((s) => s.id === id) || null;
  }

  // Что выбрать: вещи со складов рода и из сумки слайма.
  bot.callbackQuery(/^k:stk:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const id = ctx.match[1];
    const sc = await findSc(slime.id, id);
    if (!sc) return showSection(ctx, 'afk', { edit: true });
    const { rows } = await database.query(
      `SELECT DISTINCT i.type_key FROM items i LEFT JOIN buildings b ON i.container_type = 'storage' AND b.id = i.container_id
        WHERE (i.container_type = 'storage' AND b.house_id = $1 AND b.status IN ('active', 'neglected'))
           OR (i.container_type = 'slime' AND i.container_id = $2)
        ORDER BY i.type_key LIMIT 24`,
      [slime.house_id, slime.id]
    );
    const kb = new InlineKeyboard();
    rows.forEach((r, i) => {
      kb.text(ctx.t(`item.${r.type_key}`), `k:stki:${id}:${r.type_key}`);
      if (i % 3 === 2) kb.row();
    });
    kb.row();
    if (stockCond(sc)) kb.text(ctx.t('afk.btn_stock_clear'), `k:stkx:${id}`).row();
    kb.text(ctx.t('common.back'), `k:s:${id}`);
    const lines = [ctx.t('afk.stock_title', { name: escapeHtml(sc.name) }), stockText(ctx, sc), '', `<i>${ctx.t('afk.stock_hint')}</i>`];
    if (!rows.length) lines.push('', ctx.t('afk.stock_empty'));
    return edit(ctx, lines.join('\n'), kb);
  }));

  // Порог: «есть ≥ n» или «меньше n».
  bot.callbackQuery(/^k:stki:(\w+):([a-z_]+)$/, (ctx) => withSlime(ctx, async () => {
    await ctx.answerCallbackQuery();
    const [, id, item] = ctx.match;
    const kb = new InlineKeyboard();
    STOCK_CHOICES.ge.forEach((n) => kb.text(`≥ ${n}`, `k:stkn:${id}:${item}:ge:${n}`));
    kb.row();
    STOCK_CHOICES.lt.forEach((n) => kb.text(`< ${n}`, `k:stkn:${id}:${item}:lt:${n}`));
    kb.row().text(ctx.t('common.back'), `k:stk:${id}`);
    return edit(ctx, ctx.t('afk.stock_pick_n', { item: ctx.t(`item.${item}`) }), kb);
  }));

  bot.callbackQuery(/^k:stkn:(\w+):([a-z_]+):(ge|lt):(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const [, id, item, op, n] = ctx.match;
    if (await attempt(ctx, () => afk.setStockCondition(slime.id, id, { item, op: OPS[op], n: Number(n) }), 'notify.saved')) {
      await showScenario(ctx, slime.id, id);
    }
  }));

  bot.callbackQuery(/^k:stkx:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => afk.setStockCondition(slime.id, ctx.match[1], null), 'notify.saved')) {
      await showScenario(ctx, slime.id, ctx.match[1]);
    }
  }));

  /** Сезоны сценария: из условия запуска; нет условия — все. */
  function scenarioSeasons(sc) {
    return (sc.refine?.start_if || []).find((c) => c.field === 'season')?.seasons || SEASONS;
  }

  function seasonsText(ctx, sc) {
    const list = scenarioSeasons(sc);
    return list.length === SEASONS.length ? ctx.t('afk.seasons_all') : list.map((s) => ctx.t(`season.${s}`)).join(', ');
  }

  async function showSeasons(ctx, slimeId, id) {
    const slime = await players.getSlime(database, slimeId);
    const sc = behaviorSim.normalizeBehavior(slime.behavior).scenarios.find((s) => s.id === id);
    if (!sc) return showSection(ctx, 'afk', { edit: true });
    const on = scenarioSeasons(sc);
    const kb = new InlineKeyboard();
    SEASONS.forEach((s, i) => {
      kb.text(`${on.includes(s) ? '✅' : '▫️'} ${ctx.t(`season.${s}`)}`, `k:sz:${id}:${s}`);
      if (i % 2 === 1) kb.row();
    });
    kb.text(ctx.t('common.back'), `k:s:${id}`);
    return edit(ctx, ctx.t('afk.seasons_title', { name: escapeHtml(sc.name) }), kb);
  }

  bot.callbackQuery(/^k:sea:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    await showSeasons(ctx, slime.id, ctx.match[1]);
  }));

  bot.callbackQuery(/^k:sz:(\w+):(spring|summer|autumn|winter)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => afk.toggleSeason(slime.id, ctx.match[1], ctx.match[2]))) {
      await showSeasons(ctx, slime.id, ctx.match[1]);
    }
  }));

  async function territoryNames(sc, ctx0, houseId) {
    const names = {};
    for (const step of sc.steps) {
      if (step.type === 'go' && step.target.kind === 'building') {
        const { rows } = await database.query('SELECT kind, q, r FROM buildings WHERE id = $1', [step.target.id]);
        names[`b${step.target.id}`] = rows[0] ? `${ctx0.t(`building.${rows[0].kind}`)} (${coords.text(rows[0])})` : '?';
      }
      if (step.type === 'go' && step.target.kind === 'territory') {
        const { rows } = await database.query('SELECT name_ru, name_en FROM territories WHERE id = $1', [step.target.id]);
        const c = await world.getTerritoryCenterCell(database, step.target.id);
        names[step.target.id] = rows[0] ? `${ctx0.lang === 'en' ? rows[0].name_en : rows[0].name_ru}${c ? ` (${coords.text(c)})` : ''}` : null;
      }
      if (step.type === 'go' && step.target.kind === 'waypoint') {
        const w = (await waypoints.list(database, houseId)).find((x) => Number(x.id) === Number(step.target.id));
        names[`m${step.target.id}`] = w ? placeName(ctx0, w) : null;
      }
    }
    return names;
  }

  bot.callbackQuery(/^k:s:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    await showScenario(ctx, slime.id, ctx.match[1]);
  }));

  const scenarioOps = {
    en: (s, id) => afk.toggleScenario(s, id),
    up: (s, id) => afk.moveScenarioUp(s, id),
    rep: (s, id) => afk.toggleRepeat(s, id),
    hp: (s, id) => afk.cycleStopHp(s, id)
  };
  bot.callbackQuery(/^k:(en|up|rep|hp):(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => scenarioOps[ctx.match[1]](slime.id, ctx.match[2]))) {
      await showScenario(ctx, slime.id, ctx.match[2]);
    }
  }));

  // Имя сценария (GDD §3.5.6): «✏️ Переименовать» → имя следующим сообщением.
  bot.callbackQuery(/^k:ren:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const sc = await findSc(slime.id, ctx.match[1]);
    if (!sc) {
      await ctx.answerCallbackQuery();
      return showSection(ctx, 'afk', { edit: true });
    }
    await ctx.answerCallbackQuery();
    await awaitingName.set(ctx.from.id, { slimeId: slime.id, id: sc.id });
    return ctx.reply(ctx.t('afk.rename_prompt', { name: escapeHtml(sc.name), max: SCENARIO_NAME_MAX }), { parse_mode: 'HTML' });
  }));

  bot.on('message:text', async (ctx, next) => {
    const pending = await awaitingName.get(ctx.from.id);
    if (!pending || ctx.message.text.startsWith('/')) return next();
    try {
      const name = await afk.renameScenario(pending.slimeId, pending.id, ctx.message.text);
      await awaitingName.delete(ctx.from.id);
      const kb = new InlineKeyboard().text(ctx.t('afk.btn_open_scenario'), `k:s:${pending.id}`);
      return ctx.reply(ctx.t('afk.renamed', { name: escapeHtml(name) }), { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (!(err instanceof AfkError)) throw err;
      if (err.code !== 'bad_name') await awaitingName.delete(ctx.from.id); // сценарий удалён — ждать нечего
      return ctx.reply(ctx.t(`afk.error_${err.code}`, { max: err.details.max, missing: '' }));
    }
  });

  bot.callbackQuery(/^k:del:(\w+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text(ctx.t('afk.btn_delete_yes'), `k:delok:${ctx.match[1]}`)
      .text(ctx.t('common.back'), `k:s:${ctx.match[1]}`);
    await edit(ctx, ctx.t('afk.delete_confirm'), kb);
  });

  bot.callbackQuery(/^k:delok:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => afk.deleteScenario(slime.id, ctx.match[1]), 'afk.deleted')) {
      await showSection(ctx, 'afk', { edit: true });
    }
  }));

  bot.callbackQuery(/^k:sd:(\w+):(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => afk.deleteStep(slime.id, ctx.match[1], Number(ctx.match[2])))) {
      await showScenario(ctx, slime.id, ctx.match[1]);
    }
  }));

  // ── Общие сценарии рода (GDD §3.5.10) ───────────────────────────────────────
  async function showShared(ctx, slime) {
    const list = await shared.list(database, slime.house_id);
    const kb = new InlineKeyboard();
    for (const sc of list) kb.text(`📚 ${sc.name}`, `hc:v:${sc.id}`).row();
    kb.text(ctx.t('common.back'), 'm:afk');
    const lines = [ctx.t('afk.shared_title', { n: list.length, max: SHARED_SCENARIOS_MAX }), ''];
    if (!list.length) lines.push(ctx.t('afk.shared_empty_list'), '');
    lines.push(`<i>${ctx.t('afk.shared_hint')}</i>`);
    return edit(ctx, lines.join('\n'), kb);
  }

  /** Общий сценарий по id; уже удалён — предупреждение и список. */
  async function findShared(ctx, slime, id) {
    const sc = (await shared.list(database, slime.house_id)).find((x) => x.id === Number(id));
    if (sc) return sc;
    await ctx.answerCallbackQuery({ text: ctx.t('afk.error_shared_gone'), show_alert: true });
    await showShared(ctx, slime);
    return null;
  }

  async function showSharedOne(ctx, slime, sc) {
    const names = await territoryNames(sc, ctx, slime.house_id);
    const lines = [ctx.t('afk.shared_one', { name: escapeHtml(sc.name) }), ''];
    sc.steps.forEach((step, i) => lines.push(`${i + 1}. ${stepText(ctx.t, step, names)}`));
    const stopHp = (sc.refine?.stop_if || []).find((c) => c.field === 'hp_pct')?.n || 0;
    lines.push('', ctx.t(sc.refine?.repeat ? 'afk.repeat_on' : 'afk.repeat_off'));
    lines.push(stopHp ? ctx.t('afk.stop_hp', { n: stopHp }) : ctx.t('afk.stop_none'));
    lines.push(ctx.t('afk.seasons_line', { seasons: seasonsText(ctx, sc) }), stockText(ctx, sc));
    const kb = new InlineKeyboard().text(ctx.t('afk.btn_shared_apply'), `hc:a:${sc.id}`).row()
      .text(ctx.t('afk.btn_delete'), `hc:d:${sc.id}`).text(ctx.t('common.back'), 'hc:o');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('hc:o', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showShared(ctx, slime);
  }));

  bot.callbackQuery(/^hc:v:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const sc = await findShared(ctx, slime, ctx.match[1]);
    if (!sc) return undefined;
    await ctx.answerCallbackQuery();
    return showSharedOne(ctx, slime, sc);
  }));

  // Сохранить сценарий слайма для рода; имя занято — спросить, заменить ли.
  bot.callbackQuery(/^hc:(s|sr):(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const [, op, id] = ctx.match;
    let res;
    const save = () => database.transaction(async (db) => { res = await shared.save(db, slime, id, { replace: op === 'sr' }); });
    try {
      await save();
    } catch (err) {
      if (err.code === 'shared_name') {
        await ctx.answerCallbackQuery();
        const kb = new InlineKeyboard().text(ctx.t('afk.btn_shared_replace'), `hc:sr:${id}`).row().text(ctx.t('common.back'), `k:s:${id}`);
        return edit(ctx, ctx.t('afk.shared_replace_confirm', { name: escapeHtml(err.details.name) }), kb);
      }
      if (!(err instanceof AfkError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`afk.error_${err.code}`, { max: err.details.max }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t(res.replaced ? 'afk.shared_replaced' : 'afk.shared_saved'));
    return showSharedOne(ctx, slime, (await shared.list(database, slime.house_id)).find((x) => x.id === res.id));
  }));

  bot.callbackQuery(/^hc:d:(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text(ctx.t('afk.btn_delete_yes'), `hc:dy:${ctx.match[1]}`).text(ctx.t('common.back'), `hc:v:${ctx.match[1]}`);
    return edit(ctx, ctx.t('afk.shared_delete_confirm'), kb);
  });

  bot.callbackQuery(/^hc:dy:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await shared.remove(database, slime.house_id, ctx.match[1]);
    await ctx.answerCallbackQuery(ctx.t('afk.deleted'));
    return showShared(ctx, slime);
  }));

  // Кому раздать: слаймы, которым подходит, — отметками; остальные — строкой с причиной.
  bot.callbackQuery(/^hc:a:(\d+)(?::([0-9a-z]+))?$/, (ctx) => withSlime(ctx, async (slime) => {
    const sc = await findShared(ctx, slime, ctx.match[1]);
    if (!sc) return undefined;
    await ctx.answerCallbackQuery();
    const list = await shared.preview(database, slime.house_id, sc);
    const ids = list.map((x) => x.slime.id);
    const mask = ctx.match[2] || '0';
    const picked = pickMask.decode(ids, mask);
    const lines = [ctx.t('afk.shared_apply_title', { name: escapeHtml(sc.name) }),
      ctx.t('afk.shared_cost', { n: SHARE_COST.amount, coin: ctx.t(`item.${SHARE_COST.coin}`), have: await treasury.count(database, slime.house_id, SHARE_COST.coin) }), ''];
    const kb = new InlineKeyboard();
    const ok = list.filter(shared.fits);
    ok.forEach((x, i) => {
      const notes = [x.status === 'replace' && ctx.t('afk.shared_note_replace'), x.missing.length && ctx.t('afk.shared_note_locked', { skills: x.missing.map((s) => ctx.t(`skill.${s}`)).join(', ') })].filter(Boolean);
      if (notes.length) lines.push(`• ${escapeHtml(slimeLabel(x.slime))}: ${notes.join('; ')}`);
      kb.text(`${picked.includes(Number(x.slime.id)) ? '✅' : '▫️'} ${slimeLabel(x.slime)}`, `hc:a:${sc.id}:${pickMask.toggle(ids, mask, x.slime.id)}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row();
    for (const x of list.filter((y) => !shared.fits(y))) lines.push(`❌ ${escapeHtml(slimeLabel(x.slime))}: ${ctx.t(`afk.shared_skip_${x.status}`, { max: x.max })}`);
    const all = pickMask.encode(ids, ok.map((x) => x.slime.id));
    if (ok.length > 1) kb.text(ctx.t(mask === all ? 'afk.btn_pick_none' : 'afk.btn_pick_all'), `hc:a:${sc.id}:${mask === all ? '0' : all}`).row();
    if (picked.length) kb.text(ctx.t('afk.btn_shared_go', { n: picked.length, cost: SHARE_COST.amount }), `hc:g:${sc.id}:${mask}`).row();
    kb.text(ctx.t('common.back'), `hc:v:${sc.id}`);
    return edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^hc:g:(\d+):([0-9a-z]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ids = (await players.listSlimesOfHouse(database, slime.house_id)).map((s) => s.id);
    let res;
    if (!(await attempt(ctx, async () => {
      res = await database.transaction((db) => shared.apply(db, slime.house_id, ctx.match[1], pickMask.decode(ids, ctx.match[2])));
    }))) return undefined;
    const lines = [ctx.t('afk.shared_applied', { n: res.applied })];
    if (res.locked) lines.push(ctx.t('afk.shared_applied_locked', { n: res.locked }));
    if (res.skipped) lines.push(ctx.t('afk.shared_applied_skipped', { n: res.skipped }));
    return edit(ctx, lines.join('\n'), new InlineKeyboard().text(ctx.t('common.back'), `hc:v:${ctx.match[1]}`));
  }));

  // ── Мастер шага ─────────────────────────────────────────────────────────────
  // Навыки, нужные шагам каждого вида: есть хоть один освоенный — вид отмечен ✅.
  const isCook = (rec) => RECIPES[rec].skill === 'cooking';
  const typeSkills = {
    gather: [...new Set(Object.values(GATHERABLES).map((g) => g.skill))],
    cook: ['cooking'],
    craft: [...new Set(Object.values(RECIPES).filter((r) => r.skill !== 'cooking').map((r) => r.skill))],
    hunt: ['hunting'],
    market: ['trading'],
    site: ['construction']
  };

  bot.callbackQuery(/^k:as:(\w+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showStepWizard(ctx, slime, ctx.match[1]);
  }));

  /** Мастер шага: какой шаг добавить в сценарий id. */
  async function showStepWizard(ctx, slime, id) {
    const mastered = await masteredOf(slime.id);
    const t = (type) => `${mark(typeSkills[type].some((s) => mastered.has(s)))} ${ctx.t(`afk.type_${type}`)}`;
    const kb = new InlineKeyboard()
      .text(ctx.t('afk.type_go'), `k:at:${id}:go`).text(t('gather'), `k:at:${id}:gather`).row()
      .text(t('cook'), `k:at:${id}:cook`).text(t('craft'), `k:at:${id}:craft`).row()
      .text(t('hunt'), `k:at:${id}:hunt`).text(ctx.t('afk.type_eat'), `k:ae:${id}`).row()
      .text(ctx.t('afk.type_eat_store'), `k:es:${id}`).row()
      .text(ctx.t('afk.type_storage'), `k:at:${id}:storage`).text(t('market'), `k:at:${id}:market`).row()
      .text(t('site'), `k:at:${id}:site`).text(ctx.t('afk.type_quest'), `k:at:${id}:quest`).row()
      .text(`${mark(mastered.has('siege'))} ${ctx.t('afk.type_siege')}`, `k:lsg:${id}`)
      .text(`${mark(mastered.has('scholarship'))} ${ctx.t('afk.type_research')}`, `k:lrs:${id}`).row()
      .text(`${mark(mastered.has('sweeping'))} ${ctx.t('afk.type_city_sweeper')}`, `k:lct:${id}:sweeper`)
      .text(`${mark(mastered.has('healing'))} ${ctx.t('afk.type_city_healer')}`, `k:lct:${id}:healer`)
      .text(`${mark(mastered.has('guarding'))} ${ctx.t('afk.type_city_guard')}`, `k:lct:${id}:guard`).row()
      .text(ctx.t('common.back'), `k:s:${id}`);
    await edit(ctx, [ctx.t('afk.wizard_type'), '', masteredLine(ctx, mastered), ctx.t('afk.legend')].join('\n'), kb);
  }

  /** Кнопки выбора по 2 в ряд: сначала освоенное. */
  function choiceButtons(kb, list) {
    const sorted = [...list].sort((a, b) => Number(b.ok) - Number(a.ok));
    sorted.forEach((c, i) => {
      kb.text(`${mark(c.ok)} ${c.label}`, c.data);
      if (i % 2 === 1) kb.row();
    });
    kb.row();
  }

  bot.callbackQuery(/^k:at:(\w+):(go|gather|cook|craft|hunt|storage|market|site|quest)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const [, id, type] = ctx.match;
    const mastered = await masteredOf(slime.id);
    const kb = new InlineKeyboard();
    let title;
    if (type === 'go') {
      title = ctx.t('afk.wizard_go');
      // Тот же список, что «🧭 Идти к…» на карте (goto-targets.js), плюс то, что есть только в АФК:
      // откуда начал, убежище, ближайший склад, рынки района (караваны).
      for (const g of await gotoTargets(database, ctx, slime)) kb.text(g.label, `k:ag:${id}:${g.key}`).row();
      kb.text(ctx.t('afk.target_origin'), `k:ag:${id}:origin`).row()
        .text(ctx.t('afk.target_shelter'), `k:ag:${id}:shelter`).text(ctx.t('afk.target_storage'), `k:ag:${id}:storage`).row();
      const cell = await world.getCellInfo(database, slime.q, slime.r);
      const { rows: markets } = await database.query(
        `SELECT b.id, b.q, b.r FROM buildings b JOIN territories t ON t.id = b.territory_id
          WHERE t.district_id = $1 AND b.kind = 'market' AND b.status = 'active' AND b.house_id <> $2 ORDER BY b.id LIMIT 6`,
        [cell.district_id, slime.house_id]
      );
      for (const b of markets) kb.text(ctx.t('afk.target_building', { name: `${ctx.t('building.market')} (${coords.text(b)})` }) + wayTo(ctx, slime, b), `k:ag:${id}:b${b.id}`).row();
    } else if (type === 'gather') {
      title = ctx.t('afk.wizard_gather');
      choiceButtons(kb, Object.keys(GATHERABLES).map((res) => ({
        ok: mastered.has(GATHERABLES[res].skill), label: ctx.t(`item.${res}`), data: `k:ar:${id}:${res}`
      })));
    } else if (type === 'cook' || type === 'craft') {
      title = ctx.t(type === 'cook' ? 'afk.wizard_cook' : 'afk.wizard_craft');
      choiceButtons(kb, Object.keys(RECIPES).filter((rec) => isCook(rec) === (type === 'cook')).map((rec) => ({
        ok: mastered.has(RECIPES[rec].skill),
        label: ctx.t(`item.${RECIPES[rec].output}`) + (RECIPES[rec].quantity ? ` ×${RECIPES[rec].quantity}` : ''),
        data: `k:ac:${id}:${rec}`
      })));
    } else if (type === 'storage') {
      title = ctx.t('afk.wizard_storage');
      kb.text(ctx.t('afk.btn_store_all'), `k:lst:${id}:all`).row();
      choiceButtons(kb, TRADE_GOODS.map((res) => ({ ok: true, label: ctx.t('afk.btn_fetch', { item: ctx.t(`item.${res}`) }), data: `k:lfr:${id}:${res}` })));
    } else if (type === 'market') {
      title = ctx.t('afk.wizard_market') + (mastered.has('trading') ? '' : `\n${ctx.t('afk.legend')}`);
      kb.text(ctx.t('afk.btn_collect'), `k:lco:${id}`).row();
      choiceButtons(kb, TRADE_GOODS.map((res) => ({ ok: mastered.has('trading'), label: ctx.t(`item.${res}`), data: `k:lsr:${id}:${res}` })));
    } else if (type === 'quest') {
      // Только квесты, которые слайм уже выполнил вручную (освоил) и которые ещё действуют.
      const { rows } = await database.query(
        `SELECT q.* FROM quest_mastery m JOIN quests q ON q.id = m.quest_id
          WHERE m.slime_id = $1 AND q.status IN ('open', 'taken') ORDER BY q.id`,
        [slime.id]
      );
      title = ctx.t(rows.length ? 'afk.wizard_quest' : 'afk.wizard_quest_none');
      for (const q of rows) kb.text(questTitle(ctx.t, q), `k:lq:${id}:${q.id}`).row();
    } else if (type === 'site') {
      // Стройки рода по всему миру: выбрал — дальше «сдать / строить», шаг «идти» добавится сам.
      const sites = (await waypoints.houseBuildings(database, slime.house_id)).filter((b) => b.status === 'site');
      title = ctx.t(sites.length ? 'afk.wizard_site_pick' : 'afk.wizard_site_none');
      for (const b of sites) kb.text(`🏗 ${ctx.t(`building.${b.kind}`)} (${coords.text(b)})`, `k:lsi:${id}:${b.id}`).row();
      // Без перехода — для сценария, где слайм уже стоит на стройке.
      kb.text(ctx.t('afk.btn_deliver_here'), `k:ldl:${id}`)
        .text(`${mark(mastered.has('construction'))} ${ctx.t('afk.btn_build_here')}`, `k:lbd:${id}`).row();
    } else {
      title = ctx.t('afk.wizard_hunt') + (mastered.has('hunting') ? '' : `\n${ctx.t('afk.legend')}`);
      for (const n of STEP_CHOICES.huntWins) kb.text(ctx.t('afk.until_wins', { n }), `k:ah:${id}:w${n}`);
      kb.row();
      for (const n of STEP_CHOICES.huntHpAbove) kb.text(ctx.t('afk.until_hp', { n }), `k:ah:${id}:h${n}`);
      kb.row();
    }
    kb.text(ctx.t('common.back'), `k:as:${id}`);
    const legend = ['gather', 'cook', 'craft'].includes(type) ? `\n${ctx.t('afk.legend')}` : '';
    await edit(ctx, title + legend, kb);
  }));

  async function addStep(ctx, slimeId, id, step) {
    if (await attempt(ctx, () => afk.addStep(slimeId, id, step), 'afk.step_added')) await showScenario(ctx, slimeId, id);
  }

  // ── Логистика (слой 7c) ─────────────────────────────────────────────────────
  bot.callbackQuery(/^k:lst:(\w+):all$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'store', resource: 'all' })));
  bot.callbackQuery(/^k:lct:(\w+):(sweeper|healer|guard)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'city', role: ctx.match[2], until: { kind: 'times', n: 3 } })));
  bot.callbackQuery(/^k:lrs:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'research', until: { kind: 'times', n: 3 } })));
  bot.callbackQuery(/^k:lsg:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'siege' })));
  bot.callbackQuery(/^k:lq:(\w+):(\d+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'quest', questId: Number(ctx.match[2]) })));
  bot.callbackQuery(/^k:lco:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'collect' })));
  // Стройка выбрана: что делать — сдать, строить или то и другое; «идти к стройке» — первым шагом.
  bot.callbackQuery(/^k:lsi:(\w+):(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const [, id, bid] = ctx.match;
    const b = (await waypoints.houseBuildings(database, slime.house_id)).find((x) => Number(x.id) === Number(bid));
    if (!b) return showScenario(ctx, slime.id, id);
    const mastered = await masteredOf(slime.id);
    const kb = new InlineKeyboard()
      .text(ctx.t('afk.btn_site_deliver'), `k:lsa:${id}:${bid}:d`).row()
      .text(`${mark(mastered.has('construction'))} ${ctx.t('afk.btn_site_build')}`, `k:lsa:${id}:${bid}:b`).row()
      .text(`${mark(mastered.has('construction'))} ${ctx.t('afk.btn_site_both')}`, `k:lsa:${id}:${bid}:db`).row()
      .text(ctx.t('common.back'), `k:at:${id}:site`);
    return edit(ctx, ctx.t('afk.wizard_site_action', { kind: ctx.t(`building.${b.kind}`), ...coords.params(b) }), kb);
  }));
  bot.callbackQuery(/^k:lsa:(\w+):(\d+):(d|b|db)$/, (ctx) => withSlime(ctx, (slime) => {
    const [, id, bid, what] = ctx.match;
    const steps = [{ type: 'go', target: { kind: 'building', id: Number(bid) } }];
    if (what.includes('d')) steps.push({ type: 'deliver' });
    if (what.includes('b')) steps.push({ type: 'build' });
    return addStep(ctx, slime.id, id, steps);
  }));
  bot.callbackQuery(/^k:ldl:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'deliver' })));
  bot.callbackQuery(/^k:lbd:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'build' })));

  bot.callbackQuery(/^k:lfr:(\w+):([a-z_]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, res] = ctx.match;
    const kb = new InlineKeyboard();
    for (const n of STEP_CHOICES.gatherCount) kb.text(ctx.t('afk.until_count', { n }), `k:lf:${id}:${res}:${n}`);
    kb.row().text(ctx.t('common.back'), `k:at:${id}:storage`);
    await edit(ctx, ctx.t('afk.wizard_fetch', { item: ctx.t(`item.${res}`) }), kb);
  });
  bot.callbackQuery(/^k:lf:(\w+):([a-z_]+):(\d+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], {
    type: 'fetch', resource: ctx.match[2], n: Number(ctx.match[3])
  })));

  // Выставить на рынок: товар → сколько → металл → цена.
  bot.callbackQuery(/^k:lsr:(\w+):([a-z_]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, res] = ctx.match;
    const kb = new InlineKeyboard();
    for (const n of STEP_CHOICES.sellQty) kb.text(`×${n}`, `k:lsq:${id}:${res}:${n}`);
    kb.row().text(ctx.t('common.back'), `k:at:${id}:market`);
    await edit(ctx, ctx.t('afk.wizard_sell_qty', { item: ctx.t(`item.${res}`) }), kb);
  });
  bot.callbackQuery(/^k:lsq:(\w+):([a-z_]+):(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, res, n] = ctx.match;
    const kb = new InlineKeyboard();
    MARKET.coins.forEach((c, i) => kb.text(ctx.t(`item.${c}`), `k:lsc:${id}:${res}:${n}:${i}`).row());
    kb.text(ctx.t('common.back'), `k:lsr:${id}:${res}`);
    await edit(ctx, ctx.t('market.sell_coin'), kb);
  });
  bot.callbackQuery(/^k:lsc:(\w+):([a-z_]+):(\d+):(\d)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, res, n, c] = ctx.match;
    const kb = new InlineKeyboard();
    MARKET.prices.forEach((pr, i) => {
      kb.text(`${pr}`, `k:lsp:${id}:${res}:${n}:${c}:${pr}`);
      if (i % 3 === 2) kb.row();
    });
    kb.row().text(ctx.t('common.back'), `k:lsq:${id}:${res}:${n}`);
    await edit(ctx, ctx.t('market.sell_price', { coin: ctx.t(`item.${MARKET.coins[Number(c)]}`) }), kb);
  });
  bot.callbackQuery(/^k:lsp:(\w+):([a-z_]+):(\d+):(\d):(\d+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], {
    type: 'sell', resource: ctx.match[2], n: Number(ctx.match[3]), coin: MARKET.coins[Number(ctx.match[4])], price: Number(ctx.match[5])
  })));

  bot.callbackQuery(/^k:ae:(\w+)$/, (ctx) => withSlime(ctx, (slime) => addStep(ctx, slime.id, ctx.match[1], { type: 'eat' })));

  // «Поесть со склада» (GDD §3.5.3): всё по умолчанию — или вид → качество → сколько слотов.
  bot.callbackQuery(/^k:es:(\w+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const id = ctx.match[1];
    const kb = new InlineKeyboard().text(ctx.t('afk.btn_eat_default'), `k:ev:${id}:any:1:3`).row()
      .text(ctx.t('afk.btn_eat_any'), `k:eq:${id}:any`).row();
    STORE_FOODS.forEach((f, i) => { kb.text(ctx.t(`item.${f}`), `k:eq:${id}:${f}`); if (i % 2 === 1) kb.row(); });
    kb.row().text(ctx.t('common.back'), `k:as:${id}`);
    return edit(ctx, ctx.t('afk.wizard_eat_store'), kb);
  });
  bot.callbackQuery(/^k:eq:(\w+):([a-z_]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, food] = ctx.match;
    const kb = new InlineKeyboard();
    for (const q of STEP_CHOICES.eatQuality) {
      kb.text(q === 1 ? ctx.t('afk.eat_quality_any') : ctx.t('afk.eat_quality_min', { icon: QUALITY_ICON[q] }), food === 'any' ? `k:en2:${id}:${q}` : `k:ev:${id}:${food}:${q}:1`);
    }
    kb.row().text(ctx.t('common.back'), `k:es:${id}`);
    return edit(ctx, ctx.t('afk.wizard_eat_quality'), kb);
  });
  bot.callbackQuery(/^k:en2:(\w+):([1-3])$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, q] = ctx.match;
    const kb = new InlineKeyboard();
    for (const n of STEP_CHOICES.eatSlots) kb.text(`${n}`, `k:ev:${id}:any:${q}:${n}`);
    kb.row().text(ctx.t('common.back'), `k:eq:${id}:any`);
    return edit(ctx, ctx.t('afk.wizard_eat_slots'), kb);
  });
  bot.callbackQuery(/^k:ev:(\w+):([a-z_]+):([1-3]):([1-3])$/, (ctx) => withSlime(ctx, (slime) => {
    const [, id, food, q, n] = ctx.match;
    if (food !== 'any' && !STORE_FOODS.includes(food)) return ctx.answerCallbackQuery();
    return addStep(ctx, slime.id, id, { type: 'eat_store', food, minQuality: Number(q), slots: Number(n) });
  }));

  bot.callbackQuery(/^k:ag:(\w+):(start|origin|shelter|storage|t\d+|b\d+|m\d+)$/, (ctx) => withSlime(ctx, (slime) => {
    const v = ctx.match[2];
    const target = v === 'start' ? { kind: 'starter' } : v === 'origin' ? { kind: 'origin' }
      : v === 'shelter' ? { kind: 'shelter' } : v === 'storage' ? { kind: 'storage' }
        : v.startsWith('b') ? { kind: 'building', id: Number(v.slice(1)) }
          : v.startsWith('m') ? { kind: 'waypoint', id: Number(v.slice(1)) } : { kind: 'territory', id: Number(v.slice(1)) };
    return addStep(ctx, slime.id, ctx.match[1], { type: 'go', target });
  }));

  // Сколько добывать: короткие подписи на кнопках, пояснение и «сколько влезет» — в тексте.
  bot.callbackQuery(/^k:ar:(\w+):([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const [, id, res] = ctx.match;
    const inv = await items.listInventory(database, slime.id);
    const limits = await items.inventoryLimits(database, slime.id);
    const load = gatheringSim.inventoryLoad(inv);
    const have = inv.filter((i) => i.type_key === res).reduce((n, i) => n + Number(i.quantity), 0);
    // Новой стопке нужна свободная ячейка; иначе — сколько ещё по весу.
    const noSlot = !have && load.slots >= limits.baseSlots;
    const fits = noSlot ? 0 : have + Math.max(0, Math.floor((limits.baseWeightKg - load.weight + 1e-9) / ITEM_TYPES[res].weight));
    const kb = new InlineKeyboard();
    for (const n of STEP_CHOICES.gatherCount) kb.text(ctx.t('afk.btn_until_count', { n }), `k:au:${id}:${res}:c${n}`);
    kb.row();
    for (const n of STEP_CHOICES.gatherTimes) kb.text(ctx.t('afk.btn_until_times', { n }), `k:au:${id}:${res}:t${n}`);
    kb.row().text(ctx.t('afk.btn_until_full'), `k:au:${id}:${res}:f0`).row()
      .text(ctx.t('common.back'), `k:at:${id}:gather`);
    const text = [ctx.t('afk.wizard_until', { item: ctx.t(`item.${res}`) }), '', ctx.t('afk.until_help'), ctx.t('afk.until_fits', { n: fits })];
    return edit(ctx, text.join('\n'), kb);
  }));

  bot.callbackQuery(/^k:au:(\w+):([a-z_]+):(c|t|f)(\d+)$/, (ctx) => withSlime(ctx, (slime) => {
    const [, id, res, kind, n] = ctx.match;
    const until = kind === 'f' ? { kind: 'full' } : { kind: kind === 'c' ? 'count' : 'times', n: Number(n) };
    return addStep(ctx, slime.id, id, { type: 'gather', resource: res, until });
  }));

  bot.callbackQuery(/^k:ac:(\w+):([a-z_]+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, rec] = ctx.match;
    const kb = new InlineKeyboard();
    for (const n of STEP_CHOICES.craftTimes) kb.text(ctx.t('afk.until_times', { n }), `k:av:${id}:${rec}:t${n}`);
    kb.row().text(ctx.t('afk.until_materials'), `k:av:${id}:${rec}:m`).row()
      .text(ctx.t('common.back'), `k:at:${id}:${RECIPES[rec].skill === 'cooking' ? 'cook' : 'craft'}`);
    await edit(ctx, ctx.t('afk.wizard_until', { item: ctx.t(`item.${RECIPES[rec].output}`) }), kb);
  });

  bot.callbackQuery(/^k:av:(\w+):([a-z_]+):(m|t\d+)$/, (ctx) => withSlime(ctx, (slime) => {
    const [, id, rec, u] = ctx.match;
    const until = u === 'm' ? { kind: 'materials' } : { kind: 'times', n: Number(u.slice(1)) };
    return addStep(ctx, slime.id, id, { type: 'craft', recipe: rec, until });
  }));

  bot.callbackQuery(/^k:ah:(\w+):(w|h)(\d+)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    const [, id, kind, n] = ctx.match;
    const kb = new InlineKeyboard();
    TACTICS.forEach((tac, i) => {
      kb.text(ctx.t(`afk.tactic_${tac}`), `k:ak:${id}:${kind}${n}:${tac}`);
      if (i % 2 === 1) kb.row();
    });
    kb.row().text(ctx.t('common.back'), `k:at:${id}:hunt`);
    await edit(ctx, ctx.t('afk.wizard_tactic'), kb);
  });

  bot.callbackQuery(/^k:ak:(\w+):(w|h)(\d+):([a-z]+)$/, (ctx) => withSlime(ctx, (slime) => {
    const [, id, kind, n, tactic] = ctx.match;
    const until = kind === 'w' ? { kind: 'wins', n: Number(n) } : { kind: 'hp_above', pct: Number(n) };
    return addStep(ctx, slime.id, id, { type: 'hunt', until, tactic });
  }));

  // ── Реакции ─────────────────────────────────────────────────────────────────
  async function showReactions(ctx, slimeId) {
    const slime = await players.getSlime(database, slimeId);
    const r = behaviorSim.normalizeBehavior(slime.behavior).reactions;
    const lines = [
      ctx.t('afk.reactions_title'),
      '',
      r.hpLow.threshold ? ctx.t('afk.reaction_hp', { n: r.hpLow.threshold }) : ctx.t('afk.reaction_hp_off'),
      ctx.t('afk.reaction_full'),
      ctx.t(r.toolBroken.action === 'skip' ? 'afk.reaction_tool_skip' : 'afk.reaction_tool_continue'),
      ctx.t(r.attacked?.action === 'flee' ? 'afk.reaction_attacked_flee' : 'afk.reaction_attacked_fight'),
      ctx.t(`afk.reaction_food_${r.badFood?.action || 'eat'}`),
      ctx.t('afk.reaction_sleep'),
      ctx.t(`afk.reaction_bed_${sleepPlace(r)}`, { n: AFK.shelterMaxCells })
    ];
    const kb = new InlineKeyboard()
      .text(ctx.t('afk.btn_reaction_hp', { n: r.hpLow.threshold || '—' }), 'k:rh').row()
      .text(ctx.t('afk.btn_reaction_tool'), 'k:rt').row()
      .text(ctx.t('afk.btn_reaction_attacked'), 'k:ra').row()
      .text(ctx.t('afk.btn_reaction_food'), 'k:rf').row()
      .text(ctx.t('afk.btn_reaction_bed'), 'k:rs').row()
      .text(ctx.t('common.back'), 'm:afk');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('k:r', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    await showReactions(ctx, slime.id);
  }));

  bot.callbackQuery(/^k:(rh|rt|ra|rf|rs)$/, (ctx) => withSlime(ctx, async (slime) => {
    const fn = { rh: afk.cycleHpReaction, rt: afk.toggleToolReaction, ra: afk.toggleAttackedReaction, rf: afk.cycleBadFoodReaction, rs: afk.cycleSleepPlace }[ctx.match[1]];
    if (await attempt(ctx, () => fn(slime.id))) await showReactions(ctx, slime.id);
  }));

  // Кнопка «не пускать певцов» из старых серенад — запрета больше нет (GDD §3.5.7), просто закрыть.
  bot.callbackQuery(/^ap:ns/, (ctx) => ctx.answerCallbackQuery());
}

module.exports = { registerAfkHandlers };
