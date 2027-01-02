'use strict';

// Земля и стройка (GDD §3.8.1, §3.9; техдизайн слоя 7, §3–§4).
//
// Callback-данные: l:open — земля территории, где стоит слайм; l:new:<kind> — заложить на этой
//   клетке (l:nk[:<стр.>] — список видов; шалаш — сначала вопрос, если у рода уже строится шалаш); l:nh — шалаш без вопроса;
//   l:hx:<id> — отменить стройку шалаша из вопроса; l:s:<id> — стройплощадка; l:dl:<id> — снести ресурсы; l:b:<id> — строить;
//   l:bf:<id> / l:dlf:<id> — строить / сдать на чужой стройке после вопроса «точно помочь?»;
//   l:x:<id> — отменить стройку (свой род); l:acc — доступ; l:am:<mode> — режим;
//   l:tc — металл пошлины; l:ta — размер пошлины.

const coords = require('../sim/coords');
const { InlineKeyboard } = require('grammy');
const { peaceAt } = require('../services/realmPeace');
const { pendingInput } = require('../services/pendingInput');
const world = require('../repositories/world');
const land = require('../repositories/land');
const realm = require('../repositories/realm');
const items = require('../repositories/items');
const buildingSim = require('../sim/building');
const extractionSim = require('../sim/extraction');
const inspirationRepo = require('../repositories/inspiration');
const landService = require('../services/landService');
const { ActivityError } = require('../services/activityService');
const { escapeHtml } = require('../utils/html');
const { ownerLine, accessText, whose } = require('./land-view');
const { pick, can } = require('./screens');
const { BUILDINGS, LAND } = require('../constants/buildings');
const { backTarget } = require('./holdings-handlers');
const { bearing } = require('./map-describe');
const { starterExit } = require('../services/starterExitService');
const { pageOf } = require('./paging');
const { BUILDING_GROUPS, buildingGroup } = require('../views/common');

// Построек на страницу «Что строим»: у каждой 300–400 знаков, предел текста Telegram — 4096 (GDD §8.3).
const NEW_PAGE = 9;

/**
 * Экран «Что строим на этой клетке?»: виды kinds с описанием и ценой, страницами.
 * pageCb(n) — кнопка страницы n, back — кнопка «Назад».
 */
function newBuildingScreen(t, title, kinds, page = 0, { pageCb = (n) => `l:nk:${n}`, back = 'l:open' } = {}) {
  const p = pageOf(kinds, page, NEW_PAGE);
  const lines = [title];
  if (p.pages > 1) lines.push(t('slimes.page', { page: p.page + 1, pages: p.pages }));
  const kb = new InlineKeyboard();
  p.items.forEach((kind, i) => {
    const def = BUILDINGS[kind];
    const cost = Object.entries(def.cost).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
    lines.push(t('land.new_line', { kind: t(`building.${kind}`), desc: t(`building.desc_${kind}`), cost, min: def.builder }));
    kb.text(t(`building.${kind}`), `l:new:${kind}`);
    if (i % 2) kb.row();
  });
  kb.row();
  if (p.page > 0) kb.text(t('slimes.btn_prev', { from: (p.page - 1) * NEW_PAGE + 1, to: p.page * NEW_PAGE }), pageCb(p.page - 1));
  if (p.page < p.pages - 1) kb.text(t('slimes.btn_next', { from: (p.page + 1) * NEW_PAGE + 1, to: Math.min(kinds.length, (p.page + 2) * NEW_PAGE) }), pageCb(p.page + 1));
  kb.row().text(back === 'l:nk' ? t('land.btn_groups_back') : t('common.back'), back);
  return { text: lines.join('\n'), keyboard: kb };
}

/** Виды kinds по блокам (шалаш, добывающие, перерабатывающие, фермерские, прочие); пустые блоки выкинуты. */
function groupKinds(kinds) {
  return BUILDING_GROUPS
    .map((group) => ({ group, kinds: kinds.filter((k) => buildingGroup(BUILDINGS[k]) === group) }))
    .filter((g) => g.kinds.length);
}

/**
 * Первый шаг «Что строим» (пожелание владельца 2027-01-02: добывающие терялись на второй странице):
 * выбрать вид постройки — у каждого блока названия видов, кнопка открывает полный список блока.
 */
function buildingGroupsScreen(t, title, kinds) {
  const groups = groupKinds(kinds);
  const lines = [title, t('land.group_pick'), ''];
  const kb = new InlineKeyboard();
  for (const g of groups) {
    const name = t(`land.group_${g.group}`);
    lines.push(t('land.group_line', { group: name, count: g.kinds.length, kinds: g.kinds.map((k) => t(`building.${k}`)).join(', ') }));
    kb.text(t('land.btn_group', { group: name, count: g.kinds.length }), `l:ng:${g.group}`).row();
  }
  kb.text(t('common.back'), 'l:open');
  return { text: lines.join('\n'), keyboard: kb };
}

function registerLandHandlers(bot, { database, activity, showSection, currentSlime }) {
  async function edit(ctx, text, keyboard) {
    try {
      await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (!String(err.description || err.message).includes('message is not modified')) throw err;
    }
  }

  async function withSlime(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    return fn(slime);
  }

  async function fail(ctx, err) {
    if (err instanceof landService.LandError || err instanceof ActivityError) {
      const prefix = err instanceof ActivityError ? 'activity' : 'land';
      return ctx.answerCallbackQuery({ text: ctx.t(`${prefix}.error_${err.code}`, { max: err.details?.max, min: err.details?.min }), show_alert: true });
    }
    throw err;
  }

  // ── Земля территории ────────────────────────────────────────────────────────
  async function showLand(ctx, slime) {
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const info = cell.territory_id ? await land.ownerInfo(database, cell.territory_id) : null;
    const buildings = cell.territory_id ? await land.listBuildings(database, cell.territory_id) : [];
    const mine = info?.owner_house_id === slime.house_id;
    const lines = [
      ctx.t('land.title', { territory: escapeHtml(pick(ctx.lang, cell.territory_ru, cell.territory_en)) }),
      ownerLine(ctx, cell, info),
      ''
    ];
    // В списке — только постройки и стройки клетки слайма; прочие на территории — одной строкой (GDD §8.3).
    const here = buildings.filter((b) => b.q === slime.q && b.r === slime.r);
    if (!here.length) lines.push(ctx.t('land.no_buildings'));
    const kb = new InlineKeyboard();
    for (const b of here) {
      const kind = ctx.t(`building.${buildingSim.shownKind(b)}`);
      // Чей это (шалаши в стартовой зоне стоят у разных родов рядом — баг 2026-12-11).
      const whoseText = await whose(database, ctx, b, slime.house_id);
      const whoseBtn = await whose(database, ctx, b, slime.house_id, { html: false });
      if (b.status === 'site') {
        const pct = Math.floor(buildingSim.progress(b.kind, b.used) * 100);
        lines.push(`${ctx.t('land.site_line', { kind, pct, ...coords.params(b) })} · ${whoseText}`);
        kb.text(`${ctx.t('land.btn_site', { kind, pct })} · ${whoseBtn}`, `l:s:${b.id}`).row();
      } else {
        lines.push(`${ctx.t(`land.building_${b.status}`, { kind, ...coords.params(b) })} · ${whoseText}`);
        if (['active', 'neglected'].includes(b.status)) kb.text(`${ctx.t('land.btn_building', { kind })} · ${whoseBtn}`, `h:bd:${b.id}`).row();
      }
    }
    const elsewhere = buildings.length - here.length;
    if (elsewhere) lines.push(ctx.t('land.elsewhere', { count: elsewhere }));
    // Шалаш — и в стартовой зоне (GDD §3.9.4).
    // Шалаш клетку не занимает (GDD §3.9.4) — его можно поставить и рядом с постройкой.
    const occupied = await land.cellOccupied(database, slime.q, slime.r);
    // Шалаш своего рода на этой клетке уже есть (или строится) — второй не предлагаем (GDD §3.9.4).
    const ownHut = buildings.some((b) => b.kind === 'hut' && b.house_id === slime.house_id && b.q === slime.q && b.r === slime.r);
    if (cell.is_starter_zone && cell.territory_id && !ownHut) kb.text(ctx.t('land.btn_new_hut'), 'l:new:hut').row();
    // Усадьба и прочие постройки — только за стартовой зоной: где ближайший выход (GDD §3.8.1, §15.5).
    const exit = cell.is_starter_zone ? await starterExit(database, slime) : null;
    if (exit) {
      lines.push('', ctx.t('land.starter_exit', { way: bearing(ctx.t, slime, exit), ...coords.params(exit) }));
      kb.text(ctx.t('land.btn_starter_exit'), 's:goto:exit').row();
    }
    if (!cell.is_starter_zone && cell.territory_id) {
      if (!info.owner_house_id) lines.push('', ctx.t('land.hint_free'));
      if (!info.owner_house_id) {
        // Свой род уже закладывает здесь усадьбу — вторую нельзя; другой род — может (гонка, GDD §3.8.1).
        const ownManorSite = buildings.some((b) => b.kind === 'manor' && b.status === 'site' && b.house_id === slime.house_id);
        if (!occupied && !ownManorSite) kb.text(ctx.t('land.btn_new_manor'), 'l:new:manor').row();
        if (!ownHut) kb.text(ctx.t('land.btn_new_hut'), 'l:new:hut').row(); // шалаш — без претензии на землю
      }
      if (mine) {
        // Клетка своей ратуши — постройка в квартал города; иначе — на свободную клетку.
        if (cell.is_town) kb.text(ctx.t('land.btn_new_quarter'), 'l:nk').row();
        else if (!occupied) {
          // Захваченная или выкупленная земля ещё без усадьбы (GDD §3.8.5, §3.9.3a) — её и ставят первой.
          if (!buildings.some((b) => b.kind === 'manor')) kb.text(ctx.t('land.btn_new_manor'), 'l:new:manor').row();
          kb.text(ctx.t('land.btn_new_building'), 'l:nk').row();
        }
        kb.text(ctx.t('land.btn_access'), 'l:acc').row();
        // Доходы без склада рода копятся в запасе рода (со складом — на складе).
        const coins = (await inspirationRepo.listStock(database, slime.house_id)).filter((x) => x.type_key.startsWith('coin_'));
        if (coins.length) {
          lines.push('', ctx.t('land.tolls', { list: coins.map((c) => `${ctx.t(`item.${c.type_key}`)} ×${c.quantity}`).join(', ') }));
        }
      }
    }
    // Мощёные дороги из этой клетки (GDD §3.9.10): строить — на земле своей страны, ломать — на чужой.
    if (!cell.is_starter_zone && cell.territory_id) kb.text(ctx.t('road.btn_open'), 'rd:o').row();
    // Чужая земля — карточка рода-хозяина (GDD §3.8.6).
    if (info?.owner_house_id && !mine && can(ctx, 'realm')) kb.text(ctx.t('politics.btn_owner', { house: info.house_name || ctx.t('common.house_nameless') }), `rl:h:${info.owner_house_id}:l`).row();
    kb.text(ctx.t('common.back'), 'm:work');
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery('l:open', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showLand(ctx, slime);
  }));

  // Что заложить на своей земле (клетка слайма): виды, доступные на этой клетке.
  async function newKinds(slime) {
    // На клетке своей ратуши — кварталы города (GDD §3.9.6): свободные места и виды, которых ещё нет.
    const hall = (await land.buildingsAt(database, slime.q, slime.r))
      .find((b) => b.kind === 'town_hall' && !b.upgrade_of && !b.quarter_of && b.status === 'active' && b.house_id === slime.house_id);
    const quarters = hall ? await landService.quartersOf(database, hall) : null;
    const kinds = [];
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (def.claims || def.upgradeOf || def.disabled) continue;
      if (!extractionSim.fitsTerrain(kind, cell?.terrain)) continue; // добывающая — только на своей местности (GDD §3.9.4)
      if (cell?.spoiled?.includes(def.extract?.resource)) continue; // ресурс клетки уничтожен (GDD §3.9.9)
      if (quarters && (!landService.quarterKind(kind) || quarters.buildings.some((b) => b.kind === kind))) continue;
      kinds.push(kind);
    }
    return { quarters, kinds };
  }

  function newTitle(ctx, quarters) {
    return quarters ? ctx.t('land.quarter_title', { used: quarters.used, max: quarters.max }) : ctx.t('land.new_title');
  }

  // Шаг 1 — выбрать вид постройки (GDD §8.3); один вид на клетке — сразу его список.
  // Старые кнопки l:nk:<стр.> открывают тот же выбор.
  bot.callbackQuery(/^l:nk(?::(\d+))?$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const { quarters, kinds } = await newKinds(slime);
    const groups = groupKinds(kinds);
    const title = newTitle(ctx, quarters);
    const s = groups.length === 1
      ? newBuildingScreen(ctx.t, title, kinds, 0, { pageCb: (n) => `l:ng:${groups[0].group}:${n}` })
      : buildingGroupsScreen(ctx.t, title, kinds);
    return edit(ctx, s.text, s.keyboard);
  }));

  // Шаг 2 — полный список выбранного вида (страницами, если не влезает).
  bot.callbackQuery(/^l:ng:([a-z]+)(?::(\d+))?$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const { quarters, kinds } = await newKinds(slime);
    const groups = groupKinds(kinds);
    const group = ctx.match[1];
    const mine = groups.find((g) => g.group === group)?.kinds || [];
    const title = ctx.t('land.group_title', { title: newTitle(ctx, quarters), group: ctx.t(`land.group_${BUILDING_GROUPS.includes(group) ? group : 'building'}`) });
    const s = newBuildingScreen(ctx.t, title, mine, Number(ctx.match[2]) || 0, {
      pageCb: (n) => `l:ng:${group}:${n}`,
      back: groups.length > 1 ? 'l:nk' : 'l:open'
    });
    return edit(ctx, s.text, s.keyboard);
  }));

  async function startSite(ctx, slime, kind) {
    let site;
    try {
      site = await database.transaction((db) => landService.startSite(db, slime, kind));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('land.site_started'));
    return showSite(ctx, slime, site.id);
  }

  // Перед новым шалашом (GDD §3.9.4): у рода уже строится шалаш или шалашей предел — сначала
  // спросить и показать шалаши рода: к стройке, отменить, или всё равно новый здесь.
  async function showHutAsk(ctx, slime, ask) {
    const lines = [ctx.t(ask.atLimit ? 'land.hut_ask_limit' : 'land.hut_ask_title', { max: LAND.hutsPerHouse }), ''];
    const kb = new InlineKeyboard();
    for (const h of await land.listHouseHuts(database, slime.house_id)) {
      if (h.status !== 'site') {
        lines.push(ctx.t('land.hut_ask_built', coords.params(h)));
        continue;
      }
      const stock = await land.siteStock(database, h.id);
      const list = Object.entries(stock).map(([type, n]) => `${ctx.t(`item.${type}`)} ×${n}`).join(', ');
      const pct = Math.floor(buildingSim.progress(h.kind, h.used) * 100);
      lines.push(ctx.t('land.hut_ask_site', { pct, ...coords.params(h), stock: list || ctx.t('land.hut_ask_empty') }));
      kb.text(ctx.t('land.btn_hut_to_site', coords.params(h)), `l:s:${h.id}`)
        .text(ctx.t('land.btn_hut_cancel', coords.params(h)), `l:hx:${h.id}`).row();
    }
    if (ask.sites.length) lines.push('', `<i>${ctx.t('land.hut_ask_hint')}</i>`);
    if (ask.canNew) kb.text(ctx.t('land.btn_hut_new_anyway'), 'l:nh').row();
    kb.text(ctx.t('common.back'), 'l:open');
    return edit(ctx, lines.join('\n'), kb);
  }

  async function hutAsk(slime) {
    return buildingSim.hutPrompt(await land.listHouseHuts(database, slime.house_id), slime, LAND.hutsPerHouse);
  }

  bot.callbackQuery(/^l:new:([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (ctx.match[1] === 'hut') {
      const ask = await hutAsk(slime);
      if (ask.ask) {
        await ctx.answerCallbackQuery();
        return showHutAsk(ctx, slime, ask);
      }
    }
    return startSite(ctx, slime, ctx.match[1]);
  }));
  // «Всё равно новый здесь» — проверки те же (лимит, один на клетку), только без вопроса.
  bot.callbackQuery('l:nh', (ctx) => withSlime(ctx, (slime) => startSite(ctx, slime, 'hut')));
  // Отменить свою стройку шалаша из списка — снесённое вкладчикам, список обновляется.
  bot.callbackQuery(/^l:hx:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await cancelOwnSite(slime, Number(ctx.match[1]));
    await ctx.answerCallbackQuery(ok ? ctx.t('land.site_cancelled') : ctx.t('land.error_not_site'));
    const ask = await hutAsk(slime);
    return ask.ask ? showHutAsk(ctx, slime, ask) : showLand(ctx, slime);
  }));

  async function cancelOwnSite(slime, id) {
    return database.transaction(async (db) => {
      const b = await land.getBuilding(db, id, { forUpdate: true });
      if (!b || b.status !== 'site' || b.house_id !== slime.house_id) return false;
      await landService.cancelSite(db, b, new Date());
      return true;
    });
  }

  // ── Стройплощадка ───────────────────────────────────────────────────────────
  async function showSite(ctx, slime, id) {
    const b = await land.getBuilding(database, id);
    if (!b || b.status !== 'site') return showLand(ctx, slime);
    const stock = await land.siteStock(database, b.id);
    const lines = [
      ctx.t('land.site_title', { kind: ctx.t(`building.${b.kind}`), pct: Math.floor(buildingSim.progress(b.kind, b.used) * 100) }),
      ctx.t('land.owner_of', { whose: await whose(database, ctx, b, slime.house_id) }),
      ctx.t('land.site_where', { ...coords.params(b), min: BUILDINGS[b.kind].builder }),
      ''
    ];
    for (const [type, n] of Object.entries(BUILDINGS[b.kind].cost)) {
      lines.push(ctx.t('land.need_line', { item: ctx.t(`item.${type}`), used: b.used[type] || 0, stock: stock[type] || 0, total: n }));
    }
    lines.push('', `<i>${ctx.t('land.site_hint')}</i>`);
    const kb = new InlineKeyboard();
    if (b.q === slime.q && b.r === slime.r) {
      kb.text(ctx.t('land.btn_deliver'), `l:dl:${b.id}`).text(ctx.t('land.btn_build'), `l:b:${b.id}`).row();
    }
    if (b.house_id === slime.house_id) kb.text(ctx.t('land.btn_cancel'), `l:x:${b.id}`).row();
    else if (b.q === slime.q && b.r === slime.r && !(await world.getCellInfo(database, b.q, b.r))?.is_starter_zone && !(await (await peaceAt(database, slime))(b.house_id))) kb.text(ctx.t('banditry.btn'), `p:pl:${b.id}`).row();
    if (b.house_id === slime.house_id && (b.q !== slime.q || b.r !== slime.r)) kb.text(ctx.t('holdings.btn_goto'), `s:goto:b:${b.id}`).row();
    kb.text(ctx.t('common.back'), await backTarget(database, slime, b));
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery(/^l:s:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showSite(ctx, slime, Number(ctx.match[1]));
  }));

  // Сдать материалы: всё нужное разом или по одному материалу — всё, что есть, или число текстом.
  const awaitingQty = pendingInput(database, 'deliver_qty'); // { siteId, type }
  const QTY_TTL_MS = 5 * 60 * 1000;

  async function showDeliver(ctx, slime, id) {
    const b = await land.getBuilding(database, id);
    if (!b || b.status !== 'site') return showLand(ctx, slime);
    const need = buildingSim.remainingNeed(b.kind, b.used, await land.siteStock(database, b.id));
    const have = await items.spendable(database, slime.id);
    // Чья стройка — и здесь: после «помочь» легко забыть, что сдаёшь чужому роду (пожелание игрока 2026-12-12).
    const lines = [
      ctx.t('land.deliver_title', { kind: ctx.t(`building.${b.kind}`) }),
      ctx.t('land.owner_of', { whose: await whose(database, ctx, b, slime.house_id) }),
      ''
    ];
    const kb = new InlineKeyboard();
    let any = false;
    for (const [type, n] of Object.entries(need)) {
      const mine = have[type] || 0;
      lines.push(ctx.t('land.deliver_line', { item: ctx.t(`item.${type}`), need: n, have: mine }));
      if (!mine) continue;
      any = true;
      const item = ctx.t(`item.${type}`);
      kb.text(ctx.t('land.btn_deliver_all_of', { item, n: Math.min(n, mine) }), `l:dlq:${b.id}:${type}`)
        .text(ctx.t('land.btn_deliver_count', { item }), `l:dln:${b.id}:${type}`).row();
    }
    if (!Object.keys(need).length) lines.push(ctx.t('land.deliver_nothing'));
    else if (!any) lines.push('', ctx.t('land.deliver_none_in_bag'));
    if (any) kb.text(ctx.t('land.btn_deliver_all'), `l:dla:${b.id}`).row();
    kb.text(ctx.t('common.back'), `l:s:${b.id}`);
    return edit(ctx, lines.join('\n'), kb);
  }

  async function doDeliver(ctx, slime, id, only, { fromText = false } = {}) {
    let moved;
    try {
      moved = await database.transaction((db) => landService.deliver(db, slime, id, only));
    } catch (err) {
      if (!fromText) return fail(ctx, err);
      if (!(err instanceof landService.LandError)) throw err;
      return ctx.reply(ctx.t(`land.error_${err.code}`));
    }
    const list = Object.entries(moved).map(([type, n]) => `${ctx.t(`item.${type}`)} ×${n}`).join(', ');
    const b = await land.getBuilding(database, id);
    const done = b && Number(b.house_id) !== Number(slime.house_id)
      ? ctx.t('land.delivered_foreign', { list, whose: await whose(database, ctx, b, slime.house_id, { html: false }) })
      : ctx.t('land.delivered', { list });
    if (!fromText) {
      await ctx.answerCallbackQuery(done);
      return showDeliver(ctx, slime, id);
    }
    return ctx.reply(done, { reply_markup: new InlineKeyboard().text(ctx.t('land.btn_back_site'), `l:dlf:${id}`) });
  }

  // Чужая стройка — сначала вопрос «точно помочь роду …?» (GDD §3.9.2); l:dlf / l:bf — уже согласился.
  async function foreignSite(slime, id) {
    const b = await land.getBuilding(database, id);
    return b && b.status === 'site' && Number(b.house_id) !== Number(slime.house_id) ? b : null;
  }

  async function showHelpConfirm(ctx, slime, b, what) {
    const lines = [
      ctx.t(`land.help_confirm_${what}`, {
        house: escapeHtml(await realm.houseLabel(database, b.house_id, ctx.lang)), kind: ctx.t(`building.${b.kind}`),
        pct: Math.floor(buildingSim.progress(b.kind, b.used) * 100), ...coords.params(b)
      })
    ];
    const jokes = ctx.t('land.help_confirm_joke');
    if (Array.isArray(jokes) && jokes.length) lines.push('', `<i>${jokes[Math.floor(Math.random() * jokes.length)]}</i>`);
    const kb = new InlineKeyboard()
      .text(ctx.t('land.btn_help_yes'), what === 'build' ? `l:bf:${b.id}` : `l:dlf:${b.id}`).row()
      .text(ctx.t('common.back'), `l:s:${b.id}`);
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery(/^l:dl:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const foreign = await foreignSite(slime, Number(ctx.match[1]));
    if (foreign) return showHelpConfirm(ctx, slime, foreign, 'deliver');
    return showDeliver(ctx, slime, Number(ctx.match[1]));
  }));
  bot.callbackQuery(/^l:dlf:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showDeliver(ctx, slime, Number(ctx.match[1]));
  }));
  bot.callbackQuery(/^l:dla:(\d+)$/, (ctx) => withSlime(ctx, (slime) => doDeliver(ctx, slime, Number(ctx.match[1]), null)));
  bot.callbackQuery(/^l:dlq:(\d+):([a-z_]+)$/, (ctx) => withSlime(ctx, (slime) => doDeliver(ctx, slime, Number(ctx.match[1]), { type: ctx.match[2] })));
  bot.callbackQuery(/^l:dln:(\d+):([a-z_]+)$/, (ctx) => withSlime(ctx, async () => {
    await ctx.answerCallbackQuery();
    await awaitingQty.set(ctx.from.id, { siteId: Number(ctx.match[1]), type: ctx.match[2], until: Date.now() + QTY_TTL_MS });
    return ctx.reply(ctx.t('land.deliver_prompt', { item: ctx.t(`item.${ctx.match[2]}`) }));
  }));

  bot.on('message:text', async (ctx, next) => {
    const w = await awaitingQty.get(ctx.from.id);
    if (!w || w.until < Date.now() || ctx.message.text.startsWith('/')) return next();
    const n = Number(ctx.message.text.trim());
    if (!Number.isInteger(n) || n <= 0) return ctx.reply(ctx.t('land.deliver_bad_number'));
    await awaitingQty.delete(ctx.from.id);
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.reply(ctx.t('start.need_start'));
    return doDeliver(ctx, slime, w.siteId, { type: w.type, quantity: n }, { fromText: true });
  });

  bot.callbackQuery(/^l:b:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const foreign = await foreignSite(slime, Number(ctx.match[1]));
    if (foreign) {
      await ctx.answerCallbackQuery();
      return showHelpConfirm(ctx, slime, foreign, 'build');
    }
    return startBuild(ctx, slime);
  }));
  bot.callbackQuery(/^l:bf:(\d+)$/, (ctx) => withSlime(ctx, (slime) => startBuild(ctx, slime)));

  async function startBuild(ctx, slime) {
    try {
      await activity.startBuild(slime.id, Number(ctx.match[1]));
    } catch (err) {
      return fail(ctx, err);
    }
    await ctx.answerCallbackQuery(ctx.t('action.started'));
    // И со стройплощадки, и из уведомления «Ещё раз» — нажатое сообщение становится «Делами».
    return showSection(ctx, 'work', { edit: true });
  }

  bot.callbackQuery(/^l:x:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await cancelOwnSite(slime, Number(ctx.match[1]));
    await ctx.answerCallbackQuery(ok ? ctx.t('land.site_cancelled') : ctx.t('land.error_not_site'));
    return showLand(ctx, slime);
  }));

  // ── Доступ для чужих ────────────────────────────────────────────────────────
  async function myTerritory(slime) {
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    if (!cell?.territory_id) return null;
    const t = await land.getTerritory(database, cell.territory_id);
    return t.owner_house_id === slime.house_id ? t : null;
  }

  async function showAccess(ctx, slime) {
    const t = await myTerritory(slime);
    if (!t) return showLand(ctx, slime);
    const info = await land.ownerInfo(database, t.id);
    const kb = new InlineKeyboard();
    for (const mode of LAND.accessModes) {
      kb.text(`${t.access === mode ? '✅ ' : ''}${ctx.t(`land.mode_${mode}`)}`, `l:am:${mode}`);
    }
    kb.row();
    if (t.access === 'toll') {
      kb.text(ctx.t('land.btn_toll_coin', { coin: ctx.t(`item.${t.toll_coin}`) }), 'l:tc')
        .text(ctx.t('land.btn_toll_amount', { amount: t.toll_amount }), 'l:ta').row();
    }
    kb.text(ctx.t(t.pk_forbidden ? 'pvp.btn_pk_allow' : 'pvp.btn_pk_forbid'), 'p:pk').row();
    kb.text(ctx.t('common.back'), 'l:open');
    return edit(ctx, [ctx.t('land.access_title'), accessText(ctx, info), ctx.t(t.pk_forbidden ? 'pvp.pk_forbidden_line' : 'pvp.pk_allowed_line'), '', `<i>${ctx.t('land.access_hint')}</i>`].join('\n'), kb);
  }

  async function changeAccess(ctx, slime, fn) {
    const t = await myTerritory(slime);
    if (!t) return ctx.answerCallbackQuery({ text: ctx.t('land.error_not_owner'), show_alert: true });
    await land.setAccess(database, t.id, fn(t));
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return showAccess(ctx, slime);
  }

  const next = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];

  bot.callbackQuery('l:acc', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showAccess(ctx, slime);
  }));
  bot.callbackQuery(/^l:am:(open|toll|closed)$/, (ctx) => withSlime(ctx, (slime) => changeAccess(ctx, slime, (t) => ({
    access: ctx.match[1], tollCoin: t.toll_coin || LAND.tollCoins[0], tollAmount: t.toll_amount || LAND.tollAmounts[0]
  }))));
  bot.callbackQuery('l:tc', (ctx) => withSlime(ctx, (slime) => changeAccess(ctx, slime, (t) => ({
    access: t.access, tollCoin: next(LAND.tollCoins, t.toll_coin), tollAmount: t.toll_amount
  }))));
  bot.callbackQuery('l:ta', (ctx) => withSlime(ctx, (slime) => changeAccess(ctx, slime, (t) => ({
    access: t.access, tollCoin: t.toll_coin, tollAmount: next(LAND.tollAmounts, t.toll_amount)
  }))));

}

module.exports = { newBuildingScreen, buildingGroupsScreen, groupKinds, NEW_PAGE, registerLandHandlers };
