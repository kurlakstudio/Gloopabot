'use strict';

// Постройки рода (GDD §3.5.1, §3.7, §3.9.4; техдизайн слоя 7, §6).
//
// Callback-данные: h:bd:<id> — экран постройки; h:sh:<id> — дом рода убежищем; h:rent:<id> —
//   снять комнату в таверне; h:tc:<id> / h:tp:<id> — металл и цена комнаты (владелец);
//   h:ev:<id>[:<slimeId>] — выселить своего; h:hs — убежища слайма; h:nm:<id> / h:nmx:<id> — назвать / убрать название;
//   h:st[:<storageId>[:<page>]] — склад рода (по страницам); h:pt[:<storageId>[:<page>]] — что положить; h:p:<itemId>:<1|all> — положить;
//   h:tk:<itemId>:<1|all> — взять; h:tn / h:pn:<itemId>:<storageId> — взять / положить число текстом; h:pa:<all|nofood> — положить всё (или всё, кроме еды); h:f:<id>:<sow|water|harvest> — ферма;
//   h:rs:<id> — сдать из сумки на содержание / ремонт (GDD §3.9.5);
//   st:w:<id>:<role> — городское дело; st:up:<id> — улучшить ратушу;
//   lib:t:<id> — что изучать; lib:s:<id>:<knowledge> — выбрать; lib:r:<id> — исследовать.

const coords = require('../sim/coords');
const { InlineKeyboard } = require('grammy');
const { peaceAt } = require('../services/realmPeace');
const { stackName, stackButton, qualityMark, parseQuantity, sortedItems, stackLine, filterRow } = require('./item-view');
const { pageOf, pageSuffix, parseTail } = require('./paging');
const { slimeSwitcher } = require('./screens');
const { buildingLabel } = require('./building-view');
const { slimeLabel } = require('../sim/slime-tag');
const { escapeHtml } = require('../utils/html');
const { categoryOf, filterCategories } = require('../sim/itemOrder');
const { pendingInput } = require('../services/pendingInput');
const land = require('../repositories/land');
const world = require('../repositories/world');
const items = require('../repositories/items');
const houseService = require('../services/houseService');
const { ActivityError } = require('../services/activityService');
const { leftText } = require('./afk-view');
const { BUILDINGS, TAVERN, LAND } = require('../constants/buildings');
const { KNOWLEDGE, SCIENCE } = require('../constants/science');
const { FOODS } = require('../constants/items');
const { ANIMALS } = require('../constants/husbandry');
const { RECIPES } = require('../constants/recipes');
const { processOf } = require('../sim/processing');
const husbandry = require('../services/husbandryService');
const knowledgeService = require('../services/knowledgeService');
const seatService = require('../services/seatService');
const renames = require('../services/renameService');
const { RENAME } = require('../constants/renames');
const { priceLine, paidLine } = require('./rename-view');
const treasury = require('../repositories/treasury');
const settlementService = require('../services/settlementService');
const { UPGRADE_KIND } = require('../constants/settlement');
const landService = require('../services/landService');
const buildingSim = require('../sim/building');
const jobService = require('../services/jobService');
const { backTarget, raiderLine } = require('./holdings-handlers');
const intruderService = require('../services/intruderService');
const { whose } = require('./land-view');
const demolishService = require('../services/demolishService');

const next = (list, cur) => list[(list.indexOf(cur) + 1) % list.length];
// Стопок на страницу склада и экрана «Положить»: 3 кнопки на стопку + листание (2), категории (5)
// и низ экрана (3) — ровно предел Telegram в 100 кнопок (баг игрока 2026-12-16; 30 вместо 8 —
// просьба владельца листать меньше). Ряд слаймов у склада занимает место стопок.
const STORAGE_PAGE = 30;
const pageSize = (extra = 0) => Math.floor((STORAGE_PAGE * 3 - extra) / 3);

/** Категория из хвоста кнопки, если она ещё есть в списке. */
const liveCat = (list, cat) => (filterCategories(list).includes(cat) ? cat : null);
const ofCat = (list, cat) => (cat ? list.filter((it) => categoryOf(it.type_key) === cat) : list);

/** Кнопки листания ◀️ / ▶️ (только если страниц больше одной). */
function pagerRow(ctx, kb, p, total, size, cb) {
  if (p.pages < 2) return;
  if (p.page > 0) kb.text(ctx.t('house.btn_prev', { from: (p.page - 1) * size + 1, to: p.page * size }), cb(p.page - 1));
  if (p.page < p.pages - 1) {
    kb.text(ctx.t('house.btn_next', { from: (p.page + 1) * size + 1, to: Math.min(total, (p.page + 2) * size) }), cb(p.page + 1));
  }
  kb.row();
}

function registerBuildingHandlers(bot, { database, activity, showSection, currentSlime }) {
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

  async function attempt(ctx, fn, okKey, okParams) {
    try {
      const res = await fn();
      const key = typeof okKey === 'function' ? okKey(res) : okKey;
      await ctx.answerCallbackQuery(key ? ctx.t(key, okParams ? okParams(res) : {}) : undefined);
      return true;
    } catch (err) {
      if (!(err instanceof houseService.HouseError || err instanceof ActivityError)) throw err;
      const prefix = err instanceof ActivityError ? 'activity' : 'house';
      const d = err.details || {};
      await ctx.answerCallbackQuery({
        text: ctx.t(`${prefix}.error_${err.code}`, {
          max: d.max, amount: d.amount, n: d.n, coin: d.coin ? ctx.t(`item.${d.coin}`) : undefined,
          season: d.season ? ctx.t(`season.${d.season}`) : undefined
        }),
        show_alert: true
      });
      return false;
    }
  }

  // ── Экран постройки ─────────────────────────────────────────────────────────
  async function showBuilding(ctx, slime, id) {
    const b = await land.getBuilding(database, id);
    if (!b) return undefined;
    const def = BUILDINGS[b.kind];
    const mine = b.house_id === slime.house_id;
    const here = b.q === slime.q && b.r === slime.r;
    const now = new Date();
    const lines = [
      ctx.t('house.building_title', { kind: buildingLabel(ctx, b, { own: mine }), ...coords.params(b) }),
      ctx.t('land.owner_of', { whose: await whose(database, ctx, b, slime.house_id) }),
      ctx.t(`building.desc_${buildingSim.shownKind(b)}`),
      ctx.t('house.durability', { dur: b.durability ?? buildingSim.maxDurability(b), max: buildingSim.maxDurability(b) }),
      def.upkeep
        ? ctx.t('house.upkeep', { list: Object.entries(def.upkeep).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ') })
        : ctx.t('house.upkeep_none')
    ];
    if (b.status === 'neglected') lines.push(ctx.t('house.neglected'));
    // Перерабатывающая (GDD §3.9.9): что погубила на клетке и как загрязняет округу.
    const harm = b.status === 'site' ? null : await houseService.harmOf(database, b);
    if (harm?.spoiled.length) lines.push(ctx.t('building.spoiled', { list: harm.spoiled.map((k) => ctx.t(`item.${k}`)).join(', ') }));
    if (harm) lines.push(ctx.t(`building.${harm.yard ? 'ecosystem' : 'pollution'}${harm.active ? '' : '_off'}`, { radius: harm.radius, share: harm.share, monster: ctx.t(`monster.${harm.monster}`) }));
    // Что делает: рецепт и, у кузницы, выбор хозяина (GDD §3.9.9).
    const work = b.status === 'site' ? null : processOf(b);
    const products = [];
    if (work) {
      lines.push(ctx.t(work.byInputQuality ? 'building.process_quality' : 'building.process', {
        item: ctx.t(`item.${work.output}`), min: work.perQuality, max: work.perQuality * 5, inputs: Object.entries(work.inputs).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ')
      }));
      if (mine) products.push(...work.choices.filter((x) => x !== work.recipe));
    }
    // Свою постройку грабят прямо сейчас — кто и сколько ещё (GDD §6.3.3).
    if (mine) for (const x of (await intruderService.raidersOf(database, [b.id])).get(Number(b.id)) || []) lines.push(raiderLine(ctx, x, now));
    // Содержание и ремонт (GDD §3.9.5): слаймы сдают нужное из сумки на клетке постройки.
    const given = await land.restoreStock(database, b.id);
    const restore = buildingSim.restoreNeed(b, given);
    if (restore) {
      const list = Object.entries(restore.total).map(([k, n]) => ctx.t('restore.item', { item: ctx.t(`item.${k}`), have: Math.min(n, given[k] || 0), n })).join(', ');
      lines.push(ctx.t(`restore.line_${restore.phase}`, { list }));
    }
    if (b.kind === 'hut' && b.completed_at) {
      lines.push(ctx.t('house.hut_left', { left: leftText(ctx.t, new Date(new Date(b.completed_at).getTime() + LAND.hutDays * 24 * 3600 * 1000), now) }));
    }
    const kb = new InlineKeyboard();
    const active = b.status === 'active';
    // Много рецептов (трактир) — по две кнопки в ряд.
    products.forEach((x, i) => {
      kb.text(ctx.t('building.btn_product', { item: ctx.t(`item.${RECIPES[x].output}`) }), `h:pr:${b.id}:${x}`);
      if (products.length < 4 || i % 2 === 1 || i === products.length - 1) kb.row();
    });
    if (restore) kb.text(ctx.t(`restore.btn_${restore.phase}`), `h:rs:${b.id}`).row();

    if (def.shelter) {
      lines.push(ctx.t('house.occupants', { n: await houseService.occupants(database, b.id, now), max: def.shelter.capacity }));
      // Кто живёт — только в своей постройке (GDD §3.5.1); своих можно выселить издалека.
      const residents = mine ? await houseService.residents(database, b.id, now) : [];
      for (const r of residents) lines.push(residentLine(ctx, r, slime.house_id, now));
      if (residents.some((r) => !r.guest && !r.until)) kb.text(ctx.t('house.btn_evict'), `h:ev:${b.id}`).row();
      const my = await houseService.shelterOf(database, slime.id);
      if (Number(my?.building_id) === Number(b.id)) {
        lines.push(my.paid_until ? ctx.t('house.my_room_until', { left: leftText(ctx.t, my.paid_until, now) }) : ctx.t('house.my_home'));
      }
      const home = houseService.HOME_KINDS.includes(b.kind);
      if (home && mine && here && active) kb.text(ctx.t('house.btn_settle'), `h:sh:${b.id}`).row();
      if (def.shelter.rent) {
        // Таверна — всем за плату; усадьба — свободные места чужим за плату, своим — даром.
        const { coin, price } = houseService.tavernPrice(b);
        lines.push(ctx.t(home ? 'house.manor_rent_price' : 'house.room_price', { price, coin: ctx.t(`item.${coin}`) }));
        if (here && active && !(home && mine)) kb.text(ctx.t('house.btn_rent', { price, coin: ctx.t(`item.${coin}`) }), `h:rent:${b.id}`).row();
        if (mine) kb.text(ctx.t('house.btn_coin', { coin: ctx.t(`item.${coin}`) }), `h:tc:${b.id}`).text(ctx.t('house.btn_price', { price }), `h:tp:${b.id}`).row();
      }
    }
    // Следующая ступень усадьбы: замок, цитадель, дворец (GDD §3.9.3a).
    const step = mine && b.kind === 'manor' && b.status !== 'site' ? await seatService.nextStep(database, b) : null;
    if (step) {
      const kind = ctx.t(`building.${step.kind}`);
      if (step.siteId) kb.text(ctx.t('seat.btn_site', { kind }), `l:s:${step.siteId}`).row();
      else {
        const cost = Object.entries(step.cost).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');
        const why = step.blocked || (here ? null : 'not_here');
        lines.push('', ctx.t('seat.next', { kind, title: ctx.t(`seat.title_${step.title}`), cost }));
        if (why) lines.push(`<i>${ctx.t(`seat.error_${why}`, { title: ctx.t(`seat.title_${step.title}`) })}</i>`);
        else kb.text(ctx.t('seat.btn_upgrade', { kind }), `h:up:${b.id}`).row();
      }
    }
    // Склад рода, шалаша, усадьбы: на месте — взять/положить; издалека — посмотреть (GDD §8.7).
    if (houseService.STORAGE_KINDS.includes(b.kind) && mine && ['active', 'neglected'].includes(b.status)) {
      const st = await houseService.storageHere(database, slime, b.id);
      if (st) {
        kb.text(ctx.t(houseService.storageButtonKey(b)), `h:st:${b.id}`).row();
      } else {
        kb.text(ctx.t('holdings.btn_view_storage'), `ho:s:${b.id}`).row();
      }
    }
    if (houseService.STORAGE_KINDS.includes(b.kind) && !mine && here && !(await world.getCellInfo(database, b.q, b.r))?.is_starter_zone && !(await (await peaceAt(database, slime))(b.house_id))) kb.text(ctx.t('banditry.btn'), `p:pl:${b.id}`).row(); // склады можно разграбить
    if (def.market && here && active) kb.text(ctx.t('market.btn_open'), 'mk:o').row();
    if (def.board && here && active) kb.text(ctx.t('quest.btn_board'), 'qb:o').row();
    if (def.townHall) {
      const s = await settlementService.settlementOf(database, b.territory_id);
      const level = settlementService.levelOf(b);
      lines.push('', ctx.t('settlement.size_line', {
        size: ctx.t(`settlement.size_${level}`),
        effective: s?.size ? ctx.t(`settlement.size_${s.size}`) : ctx.t('settlement.size_none')
      }));
      if (s && s.allowed < level) lines.push(`<i>${ctx.t('settlement.size_capped')}</i>`);
      lines.push(ctx.t('settlement.problems', {
        filth: Number(b.state?.filth) || 0, disease: Number(b.state?.disease) || 0, crime: Number(b.state?.crime) || 0
      }));
      const { buildings, residents } = await settlementService.density(database, b, now);
      lines.push(ctx.t('settlement.density', { buildings, residents }), `<i>${ctx.t('settlement.hint')}</i>`);
      // Кварталы города (GDD §3.9.6): постройки внутри клетки ратуши.
      if (!b.upgrade_of) {
        const q = await landService.quartersOf(database, b);
        lines.push('', ctx.t('settlement.quarters', { used: q.used, max: q.max }));
        for (const x of q.buildings) {
          const kind = ctx.t(`building.${x.kind}`);
          if (x.status === 'site') kb.text(ctx.t('land.btn_site', { kind, pct: Math.floor(buildingSim.progress(x.kind, x.used) * 100) }), `l:s:${x.id}`).row();
          else kb.text(ctx.t('land.btn_building', { kind }), `h:bd:${x.id}`).row();
        }
        if (mine && here && active && q.used < q.max) kb.text(ctx.t('land.btn_new_quarter'), 'l:nk').row();
      }
      if (here && active) {
        kb.text(ctx.t('settlement.btn_sweeper'), `st:w:${b.id}:sweeper`).text(ctx.t('settlement.btn_healer'), `st:w:${b.id}:healer`)
          .text(ctx.t('settlement.btn_guard'), `st:w:${b.id}:guard`).row();
        if (mine && UPGRADE_KIND[level + 1] && !BUILDINGS[UPGRADE_KIND[level + 1]]?.disabled) kb.text(ctx.t('settlement.btn_upgrade', { size: ctx.t(`settlement.size_${level + 1}`) }), `st:up:${b.id}`).row();
      }
    }
    if (def.library) {
      const target = b.state?.target;
      lines.push('', target ? ctx.t('science.library_target', { knowledge: ctx.t(`science.k_${target}`) }) : ctx.t('science.library_no_target'));
      if (target) {
        const progress = await knowledgeService.progressOf(database, b.house_id);
        lines.push(ctx.t('science.progress_line', { have: progress[target] || 0, need: SCIENCE.cost[KNOWLEDGE[target].tier] }));
      }
      if (mine) kb.text(ctx.t('science.btn_choose'), `lib:t:${b.id}`).row();
      if (target && here && active) kb.text(ctx.t('science.btn_research'), `lib:r:${b.id}`).row();
    }
    if (def.station || def.workshop) {
      lines.push('', ctx.t('house.craft_hint'));
      kb.text(ctx.t('action.btn_cook'), 'a:cook').row();
    }
    // Поле или стадо (GDD §3.9.11): что во дворе; руками — на месте, кого разводить и сколько оставлять — издалека.
    const yard = husbandry.model(b, now);
    if (yard) {
      lines.push('', ...yard.lines.map((l) => ctx.t(l.key, { ...l.params, ...Object.fromEntries(Object.entries(l.keys || {}).map(([k, v]) => [k, ctx.t(v)])) })));
      if (mine && here && active) {
        for (const op of yard.ops) kb.text(ctx.t(`yard.btn_${op}`), `h:f:${b.id}:${op}`);
        if (yard.ops.length) kb.row();
      }
      if (mine && yard.keep) {
        const { value, min, max } = yard.keep;
        if (value > min) kb.text(ctx.t('yard.btn_keep', { n: value - 1 }), `h:fk:${b.id}:${value - 1}`);
        if (value < max) kb.text(ctx.t('yard.btn_keep', { n: value + 1 }), `h:fk:${b.id}:${value + 1}`);
        if (max > min) kb.row();
      }
      if (mine) for (const a of yard.choices) kb.text(ctx.t('yard.btn_animal', { animal: ctx.t(`yard.animal_${a}`) }), `h:fa:${b.id}:${a}`).row();
    }
    // Работник постройки (GDD §3.14): одна должность, кроме шалаша.
    const post = jobService.postOf(b);
    if (post) kb.text(ctx.t('job.btn_building', { post: ctx.t(`job.post_${post.post}`) }), `j:o:${b.id}`).row();
    if (!here) lines.push('', `<i>${ctx.t('house.go_there')}</i>`);
    if (!here && mine) kb.text(ctx.t('holdings.btn_goto'), `s:goto:b:${b.id}`).row(); // путь к своей постройке
    if (mine && b.status !== 'abandoned') kb.text(ctx.t('house.btn_name'), `h:nm:${b.id}`).row(); // своё название (GDD §3.9.8)
    // Снос (GDD §3.9.7): своя постройка, кроме усадьбы и ратуши; издалека, с подтверждением.
    if (mine && demolishService.demolishable(b)) kb.text(ctx.t('house.btn_demolish'), `h:dm:${b.id}`).row();
    kb.text(ctx.t('common.back'), await backTarget(database, slime, b));
    return edit(ctx, lines.join('\n'), kb);
  }

  /** «• 🪵 Лесник», «• Буль (род «Слизни») — ещё 5:20», «• Капля — гость до пробуждения». */
  function residentLine(ctx, r, houseId, now) {
    const name = escapeHtml(slimeLabel(r));
    if (r.guest) return ctx.t('house.resident_guest', { name });
    if (!r.until) return ctx.t('house.resident', { name });
    const house = r.houseId === Number(houseId) ? '' : ` (${r.houseName ? escapeHtml(r.houseName) : ctx.t('common.house_nameless')})`;
    return ctx.t('house.resident_paid', { name: `${name}${house}`, left: leftText(ctx.t, r.until, now) });
  }

  // Выселить (GDD §3.5.1): выбор жильца (h:ev:<id>) → выселить (h:ev:<id>:<slimeId>).
  async function showEvict(ctx, slime, id) {
    const b = await land.getBuilding(database, id);
    const list = b && b.house_id === slime.house_id ? (await houseService.residents(database, id, new Date())).filter((r) => !r.guest && !r.until) : [];
    if (!list.length) return showBuilding(ctx, slime, id);
    const kb = new InlineKeyboard();
    for (const r of list) kb.text(`🚪 ${slimeLabel(r)}`, `h:ev:${id}:${r.id}`).row();
    kb.text(ctx.t('common.back'), `h:bd:${id}`);
    return edit(ctx, ctx.t('house.evict_title', { kind: buildingLabel(ctx, b) }), kb);
  }

  bot.callbackQuery(/^h:ev:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showEvict(ctx, slime, Number(ctx.match[1]));
  }));

  bot.callbackQuery(/^h:ev:(\d+):(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    await attempt(ctx, () => database.transaction((db) => houseService.evict(db, slime, id, Number(ctx.match[2]), new Date())), 'house.evicted');
    return showEvict(ctx, slime, id);
  }));

  // «🛏 Убежища» слайма (GDD §3.5.8): где можно спать, ближние первыми, и кто где живёт.
  bot.callbackQuery('h:hs', (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const now = new Date();
    const list = await houseService.sheltersFor(database, slime, now);
    const lines = [ctx.t('house.shelters_title', { name: escapeHtml(slimeLabel(slime)) })];
    if (!list.length) lines.push('', ctx.t('house.shelters_none'));
    const kb = new InlineKeyboard();
    await slimeSwitcher(database, kb, ctx, slime, 'h:hs', now);
    for (const s of list) {
      lines.push('', ctx.t('house.shelters_line', {
        kind: buildingLabel(ctx, s), ...coords.params(s), n: s.occupants, max: s.capacity,
        where: s.steps ? ctx.t('holdings.steps', { n: s.steps }) : ctx.t('holdings.here')
      }) + (s.mine ? ctx.t('house.shelters_mine') : ''));
      if (s.residents.length) lines.push(ctx.t('house.shelters_who', { list: s.residents.map((r) => escapeHtml(slimeLabel(r))).join(', ') }));
      kb.text(`${s.mine ? '✅ ' : ''}${buildingLabel(ctx, s, { html: false })} (${coords.text(s)})`, `h:bd:${s.id}`).row();
    }
    if (list.length) lines.push('', `<i>${ctx.t('house.shelters_hint')}</i>`);
    kb.text(ctx.t('common.back'), 'm:slime');
    return edit(ctx, lines.join('\n'), kb);
  }));

  // Своё название постройки (GDD §3.9.8): h:nm — ждать текст, h:nmx — убрать название.
  // Кузница: что делать (GDD §3.9.9).
  bot.callbackQuery(/^h:pr:(\d+):([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await attempt(ctx, () => database.transaction((db) => houseService.setProduct(db, slime, Number(ctx.match[1]), ctx.match[2])), 'building.product_set');
    return ok ? showBuilding(ctx, slime, Number(ctx.match[1])) : undefined;
  }));

  const awaitingName = pendingInput(database, 'building_name');
  bot.callbackQuery(/^h:nm:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const b = await land.getBuilding(database, Number(ctx.match[1]));
    if (!b || b.house_id !== slime.house_id) return ctx.answerCallbackQuery({ text: ctx.t('house.error_no_access'), show_alert: true });
    await ctx.answerCallbackQuery();
    await awaitingName.set(ctx.from.id, { id: Number(b.id) });
    const kb = b.name ? new InlineKeyboard().text(ctx.t('house.btn_name_clear'), `h:nmx:${b.id}`) : undefined;
    const price = { price: renames.buildingPrice(b), have: await treasury.count(database, slime.house_id, RENAME.coin) };
    return ctx.reply(`${ctx.t('house.name_prompt', { kind: buildingLabel(ctx, b), max: LAND.nameMax })}\n\n${priceLine(ctx, price)}`, { parse_mode: 'HTML', reply_markup: kb });
  }));

  bot.callbackQuery(/^h:nmx:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    await awaitingName.delete(ctx.from.id);
    if (await attempt(ctx, () => database.transaction((db) => houseService.renameBuilding(db, slime, id, null)), 'house.name_cleared')) return showBuilding(ctx, slime, id);
    return undefined;
  }));

  bot.on('message:text', async (ctx, next) => {
    const w = ctx.message.text.startsWith('/') ? null : await awaitingName.get(ctx.from.id);
    if (!w) return next();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime || !ctx.message.text.trim()) return next();
    try {
      const { name, price } = await database.transaction((db) => houseService.renameBuilding(db, slime, w.id, ctx.message.text));
      await awaitingName.delete(ctx.from.id);
      const b = await land.getBuilding(database, w.id);
      return ctx.reply(ctx.t(name ? 'house.name_saved' : 'house.name_cleared', { kind: buildingLabel(ctx, b) }) + paidLine(ctx, price), {
        parse_mode: 'HTML', reply_markup: new InlineKeyboard().text(ctx.t('house.btn_to_building', { kind: buildingLabel(ctx, b, { html: false }) }), `h:bd:${w.id}`)
      });
    } catch (err) {
      if (!(err instanceof houseService.HouseError)) throw err;
      if (err.code !== 'bad_name') await awaitingName.delete(ctx.from.id); // постройки больше нет — ждать нечего
      return ctx.reply(ctx.t(`house.error_${err.code}`, { max: err.details.max, n: err.details.n }));
    }
  });

  const needText = (ctx, need) => Object.entries(need).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ');

  // Сдать на содержание / ремонт (GDD §3.9.5): из сумки выбранного слайма, стоя на клетке постройки.
  bot.callbackQuery(/^h:rs:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    let r;
    try {
      r = await database.transaction((db) => landService.restore(db, slime, id));
    } catch (err) {
      if (!(err instanceof landService.LandError)) throw err;
      const d = err.details || {};
      return ctx.answerCallbackQuery({
        text: ctx.t(`restore.error_${err.code}`, { need: d.need ? needText(ctx, d.need) : '' }),
        show_alert: true
      });
    }
    const moved = needText(ctx, Object.keys(r.moved).length ? r.moved : r.total); // собрано раньше — оплачено собранным
    let text;
    if (!r.done) text = ctx.t(`restore.given_${r.phase}`, { moved, need: needText(ctx, r.need) });
    else if (r.phase === 'upkeep') text = ctx.t(r.next ? 'restore.done_upkeep_next' : 'restore.done_upkeep', { moved });
    else text = ctx.t('restore.done_repair', { moved });
    await ctx.answerCallbackQuery({ text, show_alert: true });
    return showBuilding(ctx, await currentSlime(database, ctx.from.id), id);
  }));

  const refundText = (ctx, refund) => Object.entries(refund).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ') || '—';

  // Снос: подтверждение (h:dm:<id>) → снести (h:dmok:<id>).
  bot.callbackQuery(/^h:dm:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const b = await land.getBuilding(database, Number(ctx.match[1]));
    if (!b || b.house_id !== slime.house_id || !demolishService.demolishable(b)) return showBuilding(ctx, slime, Number(ctx.match[1]));
    const stored = await houseService.listStorage(database, b.id);
    const kb = new InlineKeyboard().text(ctx.t('house.btn_demolish_yes'), `h:dmok:${b.id}`).text(ctx.t('common.back'), `h:bd:${b.id}`);
    return edit(ctx, ctx.t('house.demolish_confirm', {
      kind: ctx.t(`building.${b.kind}`), ...coords.params(b), refund: refundText(ctx, demolishService.refundOf(b.kind)),
      moved: stored.length ? ctx.t('house.demolish_moved') : ''
    }), kb);
  }));

  bot.callbackQuery(/^h:dmok:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    let r;
    try {
      r = await database.transaction((db) => demolishService.demolish(db, slime, Number(ctx.match[1]), new Date()));
    } catch (err) {
      if (!(err instanceof demolishService.DemolishError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`demolish.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('house.demolished', { kind: ctx.t(`building.${r.kind}`), refund: refundText(ctx, r.refund) }));
    return edit(ctx, ctx.t('house.demolished', { kind: ctx.t(`building.${r.kind}`), refund: refundText(ctx, r.refund) }),
      new InlineKeyboard().text(ctx.t('holdings.btn_open'), 'ho:o'));
  }));

  // Замок, цитадель, дворец (GDD §3.9.3a): заложить улучшение усадьбы → экран стройки.
  bot.callbackQuery(/^h:up:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    try {
      await database.transaction((db) => seatService.startUpgrade(db, slime, id));
    } catch (err) {
      if (!(err instanceof seatService.SeatError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`seat.error_${err.code}`, { title: err.details.title ? ctx.t(`seat.title_${err.details.title}`) : undefined }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('seat.started'));
    return showBuilding(ctx, slime, id);
  }));

  // ── Ратуша (слой 9d): городские дела и улучшение ───────────────────────────
  bot.callbackQuery(/^st:w:(\d+):(sweeper|healer|guard)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => activity.startCityWork(slime.id, ctx.match[2]), 'action.started')) return showSection(ctx, 'work', { edit: true });
    return undefined;
  }));

  bot.callbackQuery(/^st:up:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    try {
      await database.transaction((db) => settlementService.startUpgrade(db, slime, id));
    } catch (err) {
      if (!(err instanceof settlementService.SettlementError)) throw err;
      const title = err.details.title ? ctx.t(`settlement.title_${err.details.title}`) : undefined;
      return ctx.answerCallbackQuery({ text: ctx.t(`settlement.error_${err.code}`, { title }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('settlement.upgrade_started'));
    return showBuilding(ctx, slime, id);
  }));

  // ── Библиотека (слой 9c): выбор знания и исследование ───────────────────────
  bot.callbackQuery(/^lib:t:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const id = Number(ctx.match[1]);
    const avail = await knowledgeService.available(database, slime.house_id);
    const kb = new InlineKeyboard();
    for (const key of avail) kb.text(ctx.t(`science.k_${key}`), `lib:s:${id}:${key}`).row();
    kb.text(ctx.t('common.back'), `h:bd:${id}`);
    const lines = [ctx.t('science.choose_title'), ''];
    for (const key of avail) lines.push(ctx.t('science.option_line', { knowledge: ctx.t(`science.k_${key}`), desc: ctx.t(`science.d_${key}`), cost: SCIENCE.cost[KNOWLEDGE[key].tier] }));
    if (!avail.length) lines.push(ctx.t('science.all_known'));
    return edit(ctx, lines.join('\n'), kb);
  }));

  bot.callbackQuery(/^lib:s:(\d+):([a-z_]+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    try {
      await database.transaction((db) => knowledgeService.setTarget(db, slime.house_id, id, ctx.match[2]));
    } catch (err) {
      if (!(err instanceof knowledgeService.ScienceError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`science.error_${err.code}`), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return showBuilding(ctx, slime, id);
  }));

  bot.callbackQuery(/^lib:r:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => activity.startResearch(slime.id), 'action.started')) return showSection(ctx, 'work', { edit: true });
    return undefined;
  }));

  bot.callbackQuery(/^h:bd:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showBuilding(ctx, slime, Number(ctx.match[1]));
  }));

  bot.callbackQuery(/^h:sh:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => database.transaction((db) => houseService.settleHome(db, slime, Number(ctx.match[1]), new Date())), 'house.settled')) {
      return showBuilding(ctx, slime, Number(ctx.match[1]));
    }
    return undefined;
  }));

  bot.callbackQuery(/^h:rent:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const ok = await attempt(ctx, () => database.transaction((db) => houseService.rentRoom(db, slime, Number(ctx.match[1]), new Date())),
      'house.rented', (until) => ({ left: leftText(ctx.t, until) }));
    if (ok) return showBuilding(ctx, slime, Number(ctx.match[1]));
    return undefined;
  }));

  async function changePrice(ctx, slime, fn) {
    const b = await land.getBuilding(database, Number(ctx.match[1]));
    if (!b) return ctx.answerCallbackQuery();
    const cur = houseService.tavernPrice(b);
    if (await attempt(ctx, () => database.transaction((db) => houseService.setTavernPrice(db, slime, b.id, fn(cur))), 'notify.saved')) {
      return showBuilding(ctx, slime, b.id);
    }
    return undefined;
  }
  bot.callbackQuery(/^h:tc:(\d+)$/, (ctx) => withSlime(ctx, (slime) => changePrice(ctx, slime, (c) => ({ ...c, coin: next(LAND.tollCoins, c.coin) }))));
  bot.callbackQuery(/^h:tp:(\d+)$/, (ctx) => withSlime(ctx, (slime) => changePrice(ctx, slime, (c) => ({ ...c, price: next(TAVERN.prices, c.price) }))));

  // ── Склад рода ──────────────────────────────────────────────────────────────
  // Несколько складов на клетке (шалаш на клетке усадьбы) — у каждого свой экран: id в кнопках.
  // tail — страница и категория («2f», см. paging.js); верхний ряд — слаймы рода у этого склада.
  async function showStorage(ctx, slime, storageId = null, tail = '') {
    const st = await houseService.storageHere(database, slime, storageId);
    if (!st) return edit(ctx, ctx.t(`house.error_${houseService.noStorageCode(slime)}`), new InlineKeyboard().text(ctx.t('common.back'), 'm:items'));
    const all = sortedItems(ctx, await houseService.listStorage(database, st.id));
    const { page, cat: asked } = parseTail(tail);
    const cat = liveCat(all, asked);
    const content = ofCat(all, cat);
    const near = await houseService.slimesAtStorage(database, st);
    const types = new Set(all.map((i) => i.type_key)).size;
    const only = houseService.storageOnly(st);
    const lines = [only
      ? ctx.t('house.extract_storage_title', { kind: ctx.t(`building.${st.kind}`), item: only.map((k) => ctx.t(`item.${k}`)).join(', ') })
      : ctx.t(st.kind === 'hut' ? 'house.hut_storage_title' : st.kind === 'manor' ? 'house.manor_storage_title' : 'house.storage_title', { n: types, max: await houseService.storageSlots(database, st) })];
    const kb = new InlineKeyboard();
    await slimeSwitcher(database, kb, ctx, slime, `h:st:${st.id}`, new Date(), near);
    filterRow(ctx, kb, all, cat, (c) => `h:st:${st.id}${pageSuffix(0, c)}`);
    if (!content.length) lines.push(ctx.t('house.storage_empty'));
    // Длинный склад — по страницам: иначе кнопки не влезают в предел Telegram и низ экрана пропадает.
    const size = pageSize(near.length > 1 ? near.length : 0);
    const p = pageOf(content, page, size);
    const suffix = pageSuffix(p.page, cat);
    if (p.pages > 1) lines.push(ctx.t('house.storage_page', { page: p.page + 1, pages: p.pages, stacks: content.length }));
    for (const it of p.items) {
      lines.push(stackLine(ctx, it));
      // Качество и число — в начале подписи: Telegram обрезает её с конца (пожелание игрока 2026-12-20).
      kb.text(stackButton(ctx, it, 1), `h:tk:${it.id}:1:${st.id}${suffix}`);
      if (it.quantity > 1) {
        kb.text(stackButton(ctx, it, it.quantity), `h:tk:${it.id}:all:${st.id}${suffix}`)
          .text(ctx.t('house.btn_qty_short'), `h:tn:${it.id}:${st.id}${suffix}`);
      }
      kb.row();
    }
    pagerRow(ctx, kb, p, content.length, size, (n) => `h:st:${st.id}${pageSuffix(n, cat)}`);
    kb.text(ctx.t('house.btn_put'), `h:pt:${st.id}`).row().text(ctx.t('common.back'), 'm:items').row();
    kb.text(ctx.t('holdings.btn_manage'), `ho:s:${st.id}`).row(); // выбросить и что принимать
    // В карточку постройки этого склада (GDD §8.7; пожелание игрока 2026-12-14).
    kb.text(ctx.t('house.btn_to_building', { kind: ctx.t(`building.${st.kind}`) }), `h:bd:${st.id}`);
    return edit(ctx, lines.join('\n'), kb);
  }

  // Старые кнопки без id — главный склад клетки.
  bot.callbackQuery(/^h:st(?::(\d+)(?::(\d+[fgro]?))?)?$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showStorage(ctx, slime, ctx.match[1] ? Number(ctx.match[1]) : null, ctx.match[2]);
  }));

  bot.callbackQuery(/^h:pt(?::(\d+)(?::(\d+[fgro]?))?)?$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const st = await houseService.storageHere(database, slime, ctx.match[1] ? Number(ctx.match[1]) : null);
    if (!st) return showStorage(ctx, slime, ctx.match[1] ? Number(ctx.match[1]) : null);
    const only = houseService.storageOnly(st); // склад добывающей и перерабатывающей постройки — только свои виды
    const all = sortedItems(ctx, (await items.listInventory(database, slime.id)).filter((it) => !only || only.includes(it.type_key)));
    const { page, cat: asked } = parseTail(ctx.match[2]);
    const cat = liveCat(all, asked);
    const inv = ofCat(all, cat);
    const kb = new InlineKeyboard();
    filterRow(ctx, kb, all, cat, (c) => `h:pt:${st.id}${pageSuffix(0, c)}`);
    // Всё разом: со всей едой или оставив еду в сумке (ест слайм из сумки).
    if (inv.length) kb.text(ctx.t('house.btn_put_all'), `h:pa:all:${st.id}`).text(ctx.t('house.btn_put_all_but_food'), `h:pa:nofood:${st.id}`).row();
    const p = pageOf(inv, page, pageSize());
    for (const it of p.items) {
      kb.text(stackButton(ctx, it, 1), `h:p:${it.id}:1:${st.id}`);
      if (it.quantity > 1) kb.text(stackButton(ctx, it, it.quantity), `h:p:${it.id}:all:${st.id}`).text(ctx.t('house.btn_qty_short'), `h:pn:${it.id}:${st.id}`);
      kb.row();
    }
    pagerRow(ctx, kb, p, inv.length, pageSize(), (n) => `h:pt:${st.id}${pageSuffix(n, cat)}`);
    kb.text(ctx.t('common.back'), `h:st:${st.id}`);
    const title = ctx.t(inv.length ? 'house.put_title' : 'house.put_empty');
    const pageLine = p.pages > 1 ? `\n${ctx.t('house.storage_page', { page: p.page + 1, pages: p.pages, stacks: inv.length })}` : '';
    return edit(ctx, title + pageLine, kb);
  }));

  bot.callbackQuery(/^h:pa:(all|nofood)(?::(\d+))?$/, (ctx) => withSlime(ctx, async (slime) => {
    const storageId = ctx.match[2] ? Number(ctx.match[2]) : null;
    let moved = 0;
    let full = false;
    const ok = await attempt(ctx, () => database.transaction(async (db) => {
      for (const it of await items.listInventory(db, slime.id)) {
        if (ctx.match[1] === 'nofood' && FOODS[it.type_key]) continue;
        try {
          await houseService.putToStorage(db, slime, it.id, it.quantity, storageId);
          moved++;
        } catch (err) {
          if (!(err instanceof houseService.HouseError)) throw err;
          if (['full', 'only_kind', 'refused'].includes(err.code)) { full = true; continue; } // места нет / не свой ресурс — остальное кладём
          throw err;
        }
      }
    }), full ? 'house.put_all_partial' : 'house.put_all_done', () => ({ n: moved }));
    if (!ok) return undefined;
    if (full) await ctx.reply(ctx.t('house.put_all_partial', { n: moved }));
    return showStorage(ctx, slime, storageId);
  }));

  // Хвост :<страница> — у «взять»: после действия остаёмся на той же странице склада.
  bot.callbackQuery(/^h:(p|tk):(\d+):(1|all)(?::(\d+)(?::(\d+[fgro]?))?)?$/, (ctx) => withSlime(ctx, async (slime) => {
    const fn = ctx.match[1] === 'p' ? houseService.putToStorage : houseService.takeFromStorage;
    const qty = ctx.match[3] === 'all' ? Infinity : 1;
    const storageId = ctx.match[4] ? Number(ctx.match[4]) : null;
    // Взяли меньше, чем просили (сумка полна), — во всплывашке сколько вышло.
    const partial = (res) => (res?.asked > res?.quantity ? 'house.take_partial' : null);
    const params = (res) => ({ item: stackName(ctx, { type_key: res.typeKey, quality: res.quality }), n: res.quantity, asked: res.asked });
    if (await attempt(ctx, () => database.transaction((db) => fn(db, slime, Number(ctx.match[2]), qty, storageId)), partial, params)) {
      return showStorage(ctx, slime, storageId, ctx.match[1] === 'tk' ? ctx.match[5] : '');
    }
    return undefined;
  }));

  // Взять / положить сколько напишешь (пожелание игрока 2026-12-12): кроме «×1» и «всё» — число текстом.
  // Больше, чем в стопке, — берётся вся стопка (как «всё»); в ответе — сколько вышло на деле.
  const awaitingQty = pendingInput(database, 'storage_qty'); // { op: 'take'|'put', itemId, storageId, page }
  const QTY_TTL_MS = 5 * 60 * 1000;

  bot.callbackQuery(/^h:(tn|pn):(\d+):(\d+)(?::(\d+[fgro]?))?$/, (ctx) => withSlime(ctx, async (slime) => {
    const op = ctx.match[1] === 'tn' ? 'take' : 'put';
    const itemId = Number(ctx.match[2]);
    const storageId = Number(ctx.match[3]);
    const page = op === 'take' ? ctx.match[4] || '' : ''; // хвост: страница и категория
    const st = await houseService.storageHere(database, slime, storageId);
    const list = !st ? [] : op === 'take' ? await houseService.listStorage(database, st.id) : await items.listInventory(database, slime.id);
    const it = list.find((i) => Number(i.id) === itemId);
    if (!it) {
      await ctx.answerCallbackQuery({ text: ctx.t(st ? 'house.error_no_item' : 'house.error_no_storage'), show_alert: true });
      return showStorage(ctx, slime, storageId, page);
    }
    await ctx.answerCallbackQuery();
    await awaitingQty.set(ctx.from.id, { op, itemId, storageId, page, until: Date.now() + QTY_TTL_MS });
    return ctx.reply(ctx.t(`house.${op}_prompt`, { item: stackName(ctx, it), n: it.quantity }));
  }));

  bot.on('message:text', async (ctx, next) => {
    const w = await awaitingQty.get(ctx.from.id);
    if (!w || ctx.message.text.startsWith('/')) return next();
    const n = parseQuantity(ctx.message.text);
    if (!n) return ctx.reply(ctx.t('house.bad_number'));
    await awaitingQty.delete(ctx.from.id);
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.reply(ctx.t('start.need_start'));
    const fn = w.op === 'take' ? houseService.takeFromStorage : houseService.putToStorage;
    const back = new InlineKeyboard().text(ctx.t('house.btn_back_storage'), `h:st:${w.storageId}${w.page ? `:${w.page}` : ''}`);
    let res;
    try {
      res = await database.transaction((db) => fn(db, slime, w.itemId, n, w.storageId));
    } catch (err) {
      if (!(err instanceof houseService.HouseError)) throw err;
      return ctx.reply(ctx.t(`house.error_${err.code}`), { reply_markup: back });
    }
    const item = stackName(ctx, { type_key: res.typeKey, quality: res.quality });
    const key = w.op === 'put' ? 'house.qty_put' : res.asked > res.quantity ? 'house.take_partial' : 'house.qty_taken';
    return ctx.reply(ctx.t(key, { item, n: res.quantity, asked: res.asked }), { reply_markup: back });
  });

  // ── Фермерские постройки (GDD §3.9.11) ──────────────────────────────────────
  // Сколько голов оставлять.
  bot.callbackQuery(/^h:fk:(\d+):(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    const [id, n] = [Number(ctx.match[1]), Number(ctx.match[2])];
    const ok = await attempt(ctx, () => database.transaction((db) => husbandry.setKeep(db, slime, id, n)), 'yard.keep_set', () => ({ n }));
    return ok ? showBuilding(ctx, slime, id) : undefined;
  }));

  // Кого разводить: сначала спросить — прежнее стадо уйдёт.
  bot.callbackQuery(/^h:fa:(\d+):([a-z]+)(:y)?$/, (ctx) => withSlime(ctx, async (slime) => {
    const id = Number(ctx.match[1]);
    const animal = ctx.match[2];
    if (!ANIMALS[animal]) return ctx.answerCallbackQuery();
    const name = ctx.t(`yard.animal_${animal}`);
    if (!ctx.match[3]) {
      await ctx.answerCallbackQuery();
      return edit(ctx, ctx.t('yard.animal_confirm', { animal: name, n: ANIMALS[animal].start }), new InlineKeyboard()
        .text(ctx.t('yard.btn_animal_yes', { animal: name }), `h:fa:${id}:${animal}:y`).row().text(ctx.t('common.back'), `h:bd:${id}`));
    }
    const ok = await attempt(ctx, () => database.transaction((db) => husbandry.setAnimal(db, slime, id, animal, new Date())), 'yard.animal_set', () => ({ animal: name }));
    return ok ? showBuilding(ctx, slime, id) : undefined;
  }));

  bot.callbackQuery(/^h:f:(\d+):(sow|water|harvest|feed|collect|slaughter)$/, (ctx) => withSlime(ctx, async (slime) => {
    if (await attempt(ctx, () => activity.startFarm(slime.id, Number(ctx.match[1]), ctx.match[2]), 'action.started')) {
      return showSection(ctx, 'work', { edit: true });
    }
    return undefined;
  }));
}

module.exports = { registerBuildingHandlers };
