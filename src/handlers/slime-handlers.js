'use strict';

// Главное меню (5 постоянных кнопок, техдизайн слоя 3, §13), старт, перемещение, имя.

const coords = require('../sim/coords');
const { shownKind } = require('../sim/building');
const { InlineKeyboard } = require('grammy');
const { pendingInput } = require('../services/pendingInput');
const players = require('../repositories/players');
const world = require('../repositories/world');
const { ensurePlayer, normalizeSlimeName } = require('../services/playerService');
const { parseStartPayload } = require('../services/acquisition');
const { MovementError } = require('../services/movementService');
const waypoints = require('../services/waypointService');
const { bearing } = require('./map-describe');
const { gotoTargets, wayTo } = require('./goto-targets');
const { starterExit } = require('../services/starterExitService');
const WAYPOINT_NAME_MAX = require('../constants/waypoints').WAYPOINTS.nameMax;
const { mainKeyboard } = require('../keyboards/main-keyboard');
const { SECTION_BUILDERS, slimeSwitcher } = require('./screens');
const { diaryScreen } = require('./diary-view');
const { ACTIVE_INDICATOR, SECTIONS } = require('../constants/menu');
const tutorialService = require('../services/tutorialService');
const { attachTutorial } = require('../middlewares/tutorial');
const { can } = require('./screens');
const hex = require('../sim/hex');
const worldSim = require('../sim/world');
const { remainingSteps } = require('../sim/movement');
const { escapeHtml } = require('../utils/html');
const { SLIME_NAME } = require('../constants/sim');
const renames = require('../services/renameService');
const { priceLine, paidLine, renameFailed } = require('./rename-view');
const { fitCaption } = require('../utils/caption');
const { RECIPES } = require('../constants/recipes');

const RENAME_TTL_MS = 5 * 60 * 1000;
// Карта района: сколько боссов перечислить в подписи (подпись фото — до 1024 знаков).
const AREA_BOSS_LINES = 5;

/** Ошибка Telegram «сообщение не изменилось» — не ошибка для экрана. */
function notModified(err) {
  return String(err?.description || err?.message).includes('message is not modified');
}

/**
 * mapPhoto (необязателен) — сервис фото окрестности (mapPhotoService): с ним раздел «Карта» —
 * картинка с подписью; без него или при сбое рендера — текст, как раньше.
 */
function registerSlimeHandlers(bot, { database, movement, activity, mapPhoto = null, biomePhoto = null }) {
  const awaitingRename = pendingInput(database, 'slime_name'); // { slimeId }
  const awaitingWaypoint = pendingInput(database, 'waypoint_name'); // { slimeId, id } — имя метки текстом

  async function currentSlime(db, userId) {
    const user = await players.getUser(db, userId);
    if (!user || !user.selected_slime_id) return null;
    return players.getSlime(db, user.selected_slime_id);
  }

  /**
   * Показать раздел. edit — переписать текущее сообщение (навигация внутри раздела);
   * иначе — новым сообщением.
   */
  async function showSection(ctx, section, { edit = false, slime = null, params = {} } = {}) {
    const s = slime || await currentSlime(database, ctx.from.id);
    if (!s) return ctx.reply(ctx.t('start.need_start'));
    const { text, keyboard } = await SECTION_BUILDERS[section](database, ctx, s, params);
    // Режим для незрячих — без картинок: экран карты текстом с описанием окрестности (GDD §8.4).
    if (section === 'map' && mapPhoto && !ctx.accessible) {
      const sent = await showPhotoScreen(ctx, mapPhoto, s, { text, keyboard, edit });
      if (sent !== null) return sent;
    }
    const current = edit ? ctx.callbackQuery?.message : null;
    if (current?.photo) {
      // С фото (карта) на текстовый экран: текст в фото не вписать — заменяем сообщение.
      await deleteCurrent(ctx);
      return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    }
    if (edit) {
      try {
        return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
      } catch (err) {
        if (notModified(err)) return undefined;
        throw err;
      }
    }
    return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
  }

  async function deleteCurrent(ctx) {
    try {
      await ctx.deleteMessage();
    } catch (err) {
      // Сообщение уже удалено или старше 48 часов — новое всё равно уйдёт.
    }
  }

  /**
   * Экран картинкой (карта, карта биома; GDD §15.5). service — { get, remember, forget }.
   * @returns сообщение, undefined (не изменилось) или null — картинки не будет, показать текстом.
   */
  async function showPhotoScreen(ctx, service, slime, { text, keyboard, edit }) {
    const caption = fitCaption(text);
    const current = edit ? ctx.callbackQuery?.message : null;
    const send = async (media) => {
      if (current?.photo) {
        return ctx.editMessageMedia({ type: 'photo', media, caption, parse_mode: 'HTML' }, { reply_markup: keyboard });
      }
      if (current) await deleteCurrent(ctx);
      return ctx.replyWithPhoto(media, { caption, parse_mode: 'HTML', reply_markup: keyboard });
    };
    let photo;
    try {
      photo = await service.get(database, slime, ctx.lang);
      if (!photo) return null;
      let msg;
      try {
        msg = await send(photo.media);
      } catch (err) {
        if (notModified(err)) return undefined;
        if (!photo.cached) throw err;
        // Протухший file_id — рисуем заново.
        service.forget(photo.signature);
        photo = await service.get(database, slime, ctx.lang, { fresh: true });
        if (!photo) return null;
        msg = await send(photo.media);
      }
      service.remember(photo.signature, msg);
      return msg;
    } catch (err) {
      if (notModified(err)) return undefined;
      console.error('[MAP] Картинка карты не отправлена, показываю текстом:', err.message);
      // Текущее сообщение могло быть уже удалено — отвечаем новым.
      if (current) {
        await deleteCurrent(ctx);
        return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
      }
      return null;
    }
  }

  // «📖 Последние дела» (GDD §8.3).
  bot.callbackQuery('s:log', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery(ctx.t('start.need_start'));
    await ctx.answerCallbackQuery();
    const { text, keyboard } = await diaryScreen(database, ctx, slime, (kb) => slimeSwitcher(database, kb, ctx, slime, 's:log'));
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (notModified(err)) return undefined;
      throw err;
    }
  });

  /** Совместимость: экран слайма (используется уведомлениями и ремеслом). */
  function showScreen(ctx, opts = {}) {
    return showSection(ctx, 'slime', opts);
  }

  function requireDb(ctx) {
    if (database.isEnabled()) return true;
    ctx.reply(ctx.t('common.not_ready'));
    return false;
  }

  // Кнопки главного меню: обычная — сначала переключаем маркер 🔸 (как в Farm-tg), затем экран;
  // уже активная — просто экран заново.
  const menuWord = (ctx) => (ctx.accessible ? (key) => ctx.t(`menu.${key}`) : null);
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const [section, emoji] of Object.entries(SECTIONS)) {
    // Кнопка — значок, в режиме для незрячих — значок со словом (GDD §8.4).
    bot.hears(new RegExp(`^${escapeRe(emoji)}(\\s.*)?$`, 'u'), async (ctx) => {
      if (!requireDb(ctx)) return;
      await ctx.reply(emoji, { reply_markup: mainKeyboard(section, menuWord(ctx), ctx.menuSections) });
      await showSection(ctx, section);
    });
    bot.hears(new RegExp(`^${escapeRe(ACTIVE_INDICATOR + emoji)}(\\s.*)?$`, 'u'), async (ctx) => {
      if (!requireDb(ctx)) return;
      await showSection(ctx, section);
    });
    bot.callbackQuery(`m:${section}`, async (ctx) => {
      await ctx.answerCallbackQuery();
      await showSection(ctx, section, { edit: true });
    });
  }

  bot.command('start', async (ctx) => {
    if (!requireDb(ctx)) return;
    const { slime, created } = await ensurePlayer(database, {
      userId: ctx.from.id,
      username: ctx.from.username,
      firstName: ctx.from.first_name,
      language: ctx.lang,
      platform: 'bot',
      // t.me/Gloopabot?start=site_<страница> → источник нового игрока (GDD §12.1)
      acquisition: parseStartPayload(typeof ctx.match === 'string' ? ctx.match : '')
    });
    if (created) {
      // Новый игрок: путь новичка с первого шага — меню 🟢 🔨 🎒, остальное откроется по шагам (GDD §9.4).
      attachTutorial(ctx, {});
      // Рождение слайма и коротко: что это за игра и как начать (GDD §9.0).
      await ctx.reply(ctx.t('start.welcome_new', { name: escapeHtml(slime.name) }) + ctx.t('start.how_to'), {
        parse_mode: 'HTML', reply_markup: mainKeyboard('slime', menuWord(ctx), ctx.menuSections)
      });
      await awaitingWaypoint.delete(ctx.from.id);
      await awaitingRename.set(ctx.from.id, { slimeId: slime.id, until: Date.now() + RENAME_TTL_MS });
      // Один раз — предложить режим для незрячих (GDD §8.4): кнопкой под просьбой дать имя.
      const user = await players.getUser(database, ctx.from.id);
      const offer = user && !user.accessible_offered;
      if (offer) await database.query('UPDATE users SET accessible_offered = true WHERE user_id = $1', [ctx.from.id]);
      const prompt = ctx.t('slime.rename_prompt', { min: SLIME_NAME.minLength, max: SLIME_NAME.maxLength });
      // «Оставить это имя» — закрывает первый шаг пути (GDD §9.2).
      const kb = new InlineKeyboard().text(ctx.t('tutorial.btn_keep_name'), 'tu:keep').row();
      if (offer) kb.text(ctx.t('a11y.btn_enable'), 'n:acc:go');
      await ctx.reply(offer ? `${prompt}\n\n${ctx.t('a11y.offer')}` : prompt, { reply_markup: kb });
      return;
    }
    await ctx.reply(SECTIONS.slime, { reply_markup: mainKeyboard('slime', menuWord(ctx), ctx.menuSections) });
    await showSection(ctx, 'slime', { slime });
  });

  bot.command('slime', async (ctx) => {
    if (!requireDb(ctx)) return;
    await showSection(ctx, 'slime');
  });

  // Кнопки старых сообщений (до главного меню): ведут в соответствующий раздел.
  bot.callbackQuery('s:refresh', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSection(ctx, 'slime', { edit: true });
  });
  bot.callbackQuery('a:menu', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSection(ctx, 'work', { edit: true });
  });

  // Из уведомления: раздел «Слайм» новым сообщением.
  bot.callbackQuery('s:open', async (ctx) => {
    await ctx.answerCallbackQuery();
    await showSection(ctx, 'slime');
  });

  // ── Путь новичка (GDD §9.2, §9.4) ──
  // tu:keep — оставить имя при рождении (шаг 1); tu:go:<раздел> — экран раздела новым сообщением
  // (из реплики шага); tu:skip → tu:skipok — пропустить путь: открыть всё.
  const refreshTutorial = async (ctx) => {
    const user = await players.getUser(database, ctx.from.id);
    if (user) attachTutorial(ctx, user.tutorial);
  };
  bot.callbackQuery('tu:keep', async (ctx) => {
    await ctx.answerCallbackQuery();
    await awaitingRename.delete(ctx.from.id);
    await database.transaction((db) => tutorialService.complete(db, { userId: ctx.from.id, step: 'name', platform: 'bot' }));
    await refreshTutorial(ctx);
    await showSection(ctx, 'slime');
  });
  bot.callbackQuery(/^tu:go:(slime|map|work|items|afk)$/, async (ctx) => {
    await ctx.answerCallbackQuery();
    await ctx.reply(SECTIONS[ctx.match[1]], { reply_markup: mainKeyboard(ctx.match[1], menuWord(ctx), ctx.menuSections) });
    await showSection(ctx, ctx.match[1]);
  });
  bot.callbackQuery('tu:skip', async (ctx) => {
    await ctx.answerCallbackQuery();
    const kb = new InlineKeyboard().text(ctx.t('tutorial.btn_skip_yes'), 'tu:skipok').text(ctx.t('common.back'), 'm:slime');
    await ctx.editMessageText(ctx.t('tutorial.skip_confirm'), { parse_mode: 'HTML', reply_markup: kb });
  });
  bot.callbackQuery('tu:skipok', async (ctx) => {
    await ctx.answerCallbackQuery();
    await database.transaction((db) => tutorialService.skip(db, ctx.from.id));
    await refreshTutorial(ctx);
    await ctx.reply(ctx.t('tutorial.skipped'), { reply_markup: mainKeyboard('slime', menuWord(ctx), ctx.menuSections) });
    await showSection(ctx, 'slime');
  });

  bot.callbackQuery(/^s:mv:(e|ne|nw|w|sw|se)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    try {
      await movement.startStep(slime.id, ctx.match[1], { q: slime.q, r: slime.r });
      await ctx.answerCallbackQuery(ctx.t('move.started'));
    } catch (err) {
      if (!(err instanceof MovementError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`move.error_${err.code}`), show_alert: true });
      return;
    }
    await showSection(ctx, 'map', { edit: true });
  });

  // «Стоп» из любого раздела: остановить и перерисовать тот же раздел.
  bot.callbackQuery(/^s:stop(?::(slime|map|work|items|afk))?$/, async (ctx) => {
    const section = ctx.match[1] || 'slime';
    const slime = await currentSlime(database, ctx.from.id);
    if (slime?.activity?.type === 'move') await movement.stop(slime.id);
    else if (slime?.activity && activity) await activity.stop(slime.id);
    await ctx.answerCallbackQuery(ctx.t('move.stopped'));
    await showSection(ctx, section, { edit: true });
  });

  /** Строка маршрута «Идти к…» для подписи карты биома: цель и оставшиеся шаги; не идёт — []. */
  async function routeLine(ctx, slime) {
    const act = slime.activity;
    if (act?.type !== 'move' || !act.target || act.dir) return [];
    const target = await world.getCellInfo(database, act.target.q, act.target.r);
    const name = (ctx.lang === 'en' ? (target?.territory_en || target?.territory_ru) : (target?.territory_ru || target?.territory_en))
      || coords.text(act.target);
    return [ctx.t('map.biome_route', { target: escapeHtml(name), steps: remainingSteps(act) })];
  }

  /** Строка «род на карте» для подписи карты биома; у рода ничего нет — []. */
  async function houseLine(ctx, slime) {
    if (!biomePhoto) return [];
    const { counts } = await biomePhoto.houseMarks(database, slime);
    if (!counts.slimes && !counts.buildings && !counts.sites) return [];
    return [ctx.t('map.biome_house', counts)];
  }

  /**
   * Режим для незрячих (GDD §8.4): карта биома словами — до стартовой зоны, к цели пути,
   * постройки и слаймы рода — с направлением и числом шагов.
   */
  async function biomeWords(ctx, slime) {
    const out = [''];
    const spawn = await world.getSpawnCell(database);
    const zone = (await world.getCellInfo(database, slime.q, slime.r))?.is_starter_zone;
    // В стартовой зоне — и где её край (GDD §8.4): игроку нужно выйти, чтобы строить усадьбу.
    const exit = zone ? await starterExit(database, slime) : null;
    if (exit) out.push(`🛡 ${ctx.t('a11y.in_starter_exit', { way: bearing(ctx.t, slime, exit), ...coords.params(exit) })}`);
    else out.push(zone ? `🛡 ${ctx.t('a11y.in_starter')}` : `🛡 ${ctx.t('a11y.to_starter', { way: bearing(ctx.t, slime, spawn) })}`);
    if (slime.activity?.type === 'move' && slime.activity.target) {
      out.push(`🧭 ${ctx.t('a11y.to_target', { way: bearing(ctx.t, slime, slime.activity.target) })}`);
    }
    const buildings = await waypoints.houseBuildings(database, slime.house_id);
    if (buildings.length) {
      out.push('', ctx.t('a11y.house_buildings'));
      for (const b of buildings) {
        out.push(`🏠 ${ctx.t(`building.${shownKind(b)}`)}${b.status === 'site' ? ` (${ctx.t('a11y.site')})` : ''} — ${bearing(ctx.t, slime, b)}`);
      }
    }
    const mates = (await players.listSlimesOfHouse(database, slime.house_id)).filter((s) => s.id !== slime.id);
    if (mates.length) {
      out.push('', ctx.t('a11y.house_slimes'));
      for (const s of mates) out.push(`🟢 ${escapeHtml(s.name)} — ${bearing(ctx.t, slime, s)}`);
    }
    return out;
  }

  /** « · правит род «…»» — у страны с названием (GDD §15.5, K6); без названия род уже назван. */
  const ruledBy = (ctx, r) => (r.house ? ` · ${ctx.t('map.realm_ruled', { house: escapeHtml(r.house) })}` : '');

  /** Подпись под картой: своя страна, затем самые большие — «страна — род», до четырёх. */
  function realmCaption(ctx, list) {
    const sorted = [...list].sort((a, b) => b.own - a.own || b.cells.length - a.cells.length);
    const out = sorted.slice(0, 4).map((r) => ctx.t('map.biome_realm_line', { name: escapeHtml(r.house ? `«${r.name}»` : r.name) }) + ruledBy(ctx, r));
    if (sorted.length > 4) out.push(ctx.t('map.biome_realm_more', { n: sorted.length - 4 }));
    return out;
  }

  /**
   * Страны на карте биома словами (для незрячих): своя — «твоя земля», чужие — куда и сколько шагов
   * до ближайшей их клетки. Нет сервиса карты биома — пусто.
   */
  async function realmLines(ctx, slime) {
    const list = biomePhoto?.realms ? await biomePhoto.realms(database, slime, ctx.lang) : [];
    if (!list.length) return [];
    const nearest = (cells) => cells.reduce((b, c) => (hex.distance(slime, c) < hex.distance(slime, b) ? c : b));
    const out = ['', ctx.t('a11y.realms')];
    for (const r of [...list].sort((a, b) => b.own - a.own)) {
      out.push(ctx.t(r.own ? 'a11y.realm_own' : 'a11y.realm_other', {
        name: escapeHtml(r.name), way: bearing(ctx.t, slime, nearest(r.cells))
      }) + ruledBy(ctx, r));
    }
    return out;
  }

  /** «Графство «…» — держишь 7 из 12 территорий» (GDD §15.5); титулов нет — []. */
  async function titleLines(ctx, slime) {
    const list = biomePhoto?.titleLands ? await biomePhoto.titleLands(database, slime, ctx.lang) : [];
    return list.map((x) => ctx.t('map.biome_title_land', { name: escapeHtml(x.name), held: x.held, total: x.total }));
  }

  /** Есть ли на карте земли чужих титулов — тогда в подписи строка о серебряном пунктире. */
  async function otherTitleHint(ctx, slime) {
    const list = biomePhoto?.otherTitles ? await biomePhoto.otherTitles(database, slime, ctx.lang) : [];
    return list.length ? [ctx.t('map.biome_title_other_hint')] : [];
  }

  /** Чужие титулы словами (для незрячих): чей и где ближайшая клетка. */
  async function otherTitleLines(ctx, slime) {
    const list = biomePhoto?.otherTitles ? await biomePhoto.otherTitles(database, slime, ctx.lang) : [];
    return list.map((x) => ctx.t('a11y.title_other', {
      title: escapeHtml(x.title), house: escapeHtml(x.house),
      way: bearing(ctx.t, slime, x.cells.reduce((b, c) => (hex.distance(slime, c) < hex.distance(slime, b) ? c : b)))
    }));
  }

  /**
   * Маршруты АФК рода словами (для незрячих): у каждого слайма — точки по порядку, что он там
   * делает и куда до неё идти от своего слайма.
   */
  async function afkRouteLines(ctx, slime, routes) {
    if (!routes.length) return [];
    const word = (a) => {
      if (a.type === 'gather') return ctx.t('a11y.afk_act_gather', { item: ctx.t(`item.${a.resource}`) });
      if (a.type === 'craft') return ctx.t('a11y.afk_act_craft', { item: ctx.t(`item.${RECIPES[a.recipe]?.output || a.recipe}`) });
      return ctx.t(`a11y.afk_act_${a.type}`);
    };
    const out = ['', ctx.t('a11y.afk_routes')];
    for (const r of routes) {
      const stops = r.stops.map((st) => {
        const words = [...new Set(st.acts.map(word))];
        return ctx.t('a11y.afk_stop', { acts: words.length ? words.join(', ') : ctx.t('a11y.afk_act_pass'), way: bearing(ctx.t, slime, st) });
      });
      out.push(ctx.t('a11y.afk_route', { name: escapeHtml(r.name), stops: stops.join(' → ') }));
    }
    return out;
  }

  // Карта района (GDD §15.5): 6 клеток вокруг слайма — территории, страны, свои постройки и слаймы.
  // bm:z — она же со слоем «Звери»: где какой вид водится в этот сезон (GDD §15.6).
  bot.callbackQuery(/^bm:(d|z)$/, async (ctx) => {
    const beasts = ctx.match[1] === 'z';
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.reply(ctx.t('start.need_start'));
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const pick = (ru, en) => escapeHtml((ctx.lang === 'en' ? (en || ru) : (ru || en)) || '—');
    const lines = [
      ctx.t('map.area_title', { district: pick(cell?.district_ru, cell?.district_en) }),
      ctx.t('map.biome_where', {
        name: escapeHtml(slime.name), region: pick(cell?.region_ru, cell?.region_en),
        district: pick(cell?.district_ru, cell?.district_en), territory: pick(cell?.territory_ru, cell?.territory_en)
      }),
      ...(await routeLine(ctx, slime))
    ];
    // Рейд-боссы и стражи руин в кадре — на земле страны и за ней (GDD §15.5), ближайшие первыми.
    const bosses = biomePhoto?.bossesInArea ? await biomePhoto.bossesInArea(database, slime, ctx.lang) : [];
    if (bosses.length) {
      lines.push('', ctx.t('map.area_bosses'), ...bosses.slice(0, AREA_BOSS_LINES).map((b) => ctx.t('map.area_boss', {
        name: ctx.t(`monster.${b.key}`), hp: b.hp, max: b.maxHp, way: bearing(ctx.t, slime, b)
      })));
      if (bosses.length > AREA_BOSS_LINES) lines.push(ctx.t('map.area_bosses_more', { n: bosses.length - AREA_BOSS_LINES }));
    }
    if (beasts) {
      const list = biomePhoto?.beastsAround ? await biomePhoto.beastsAround(database, slime) : [];
      lines.push('', ctx.t(list.length ? 'map.area_beasts' : 'map.area_beasts_none', { season: ctx.t(`season.${worldSim.seasonAt(new Date()).key}`) }),
        ...list.map((x) => ctx.t(x.rare ? 'map.area_beast_rare' : 'map.area_beast', { name: ctx.t(`monster.${x.key}`), way: bearing(ctx.t, slime, x) })));
    }
    // Незрячим, а без картинки — всем: территории вокруг словами.
    const words = async () => {
      if (beasts) return [];
      const list = biomePhoto?.territoriesAround ? await biomePhoto.territoriesAround(database, slime, ctx.lang) : [];
      return ['', ctx.t('map.area_around'), ...list.map((x) => ctx.t('map.area_territory', {
        name: escapeHtml(x.name), way: bearing(ctx.t, slime, x),
        owner: x.own ? ctx.t('map.area_owner_own') : x.realm ? ctx.t('map.area_owner', { name: escapeHtml(x.realm) }) + ruledBy(ctx, x) : ctx.t('map.area_owner_none')
      }))];
    };
    const keyboard = new InlineKeyboard();
    if (can(ctx, 'goto')) keyboard.text(ctx.t('slime.btn_goto'), 's:goto');
    keyboard.text(ctx.t(beasts ? 'map.btn_lands' : 'map.btn_beasts'), beasts ? 'bm:d' : 'bm:z').row()
      .text(ctx.t('map.btn_biome'), 'bm:o').row()
      .text(ctx.t('common.back'), 'm:map').text(ctx.t('slime.btn_refresh'), beasts ? 'bm:z' : 'bm:d');
    if (biomePhoto?.area && !ctx.accessible) {
      const titled = !beasts && (await titleLines(ctx, slime)).length > 0;
      const text = [...lines, '', ctx.t(beasts ? 'map.area_beasts_hint' : 'map.area_hint'), ...(titled ? [ctx.t('map.biome_title_hint')] : []), ...(beasts ? [] : await otherTitleHint(ctx, slime))].join('\n');
      const sent = await showPhotoScreen(ctx, beasts ? biomePhoto.beasts : biomePhoto.area, slime, { text, keyboard, edit: true });
      if (sent !== null) return sent;
    }
    const text = [...lines, ...(await words())].join('\n');
    if (ctx.callbackQuery.message?.photo) {
      await deleteCurrent(ctx);
      return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    }
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (notModified(err)) return undefined;
      throw err;
    }
  });

  // Карта биома (GDD §15.5): весь биом и метка слайма; «Назад» — на экран «Карта».
  bot.callbackQuery('bm:o', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.reply(ctx.t('start.need_start'));
    const cell = await world.getCellInfo(database, slime.q, slime.r);
    const lang = ctx.lang;
    const pick = (ru, en) => escapeHtml((lang === 'en' ? (en || ru) : (ru || en)) || '—');
    const biome = biomePhoto ? await biomePhoto.biomeName(database, lang) : '';
    const afkRoutes = biomePhoto?.afkRoutes ? await biomePhoto.afkRoutes(database, slime) : [];
    const realmList = !ctx.accessible && biomePhoto?.realms ? await biomePhoto.realms(database, slime, lang) : [];
    const titleLand = ctx.accessible ? [] : await titleLines(ctx, slime);
    const text = [
      ctx.t('map.biome_title', { biome: escapeHtml(biome || '—') }),
      ctx.t('map.biome_where', {
        name: escapeHtml(slime.name),
        region: pick(cell?.region_ru, cell?.region_en),
        district: pick(cell?.district_ru, cell?.district_en),
        territory: pick(cell?.territory_ru, cell?.territory_en)
      }),
      ...(await routeLine(ctx, slime)),
      ...(ctx.accessible
        ? [...(await biomeWords(ctx, slime)), ...(await realmLines(ctx, slime)), ...(await titleLines(ctx, slime)), ...(await otherTitleLines(ctx, slime)), ...(await afkRouteLines(ctx, slime, afkRoutes))]
        : [...(await houseLine(ctx, slime)), '', ctx.t('map.biome_starter'),
          ...(realmList.length ? [ctx.t('map.biome_realms'), ...realmCaption(ctx, realmList)] : []),
          ...(titleLand.length ? [...titleLand, ctx.t('map.biome_title_hint')] : []),
          ...(await otherTitleHint(ctx, slime)),
          ...(afkRoutes.length ? [ctx.t('map.biome_afk')] : []),
          ctx.t('map.biome_hint')])
    ].join('\n');
    const keyboard = new InlineKeyboard().text(ctx.t('common.back'), 'm:map').text(ctx.t('slime.btn_refresh'), 'bm:o');
    if (biomePhoto && !ctx.accessible) {
      const sent = await showPhotoScreen(ctx, biomePhoto, slime, { text, keyboard, edit: true });
      if (sent !== null) return sent;
    }
    // Без картинки — текстом (с фото на текст сообщение заменяется).
    if (ctx.callbackQuery?.message?.photo) {
      await deleteCurrent(ctx);
      return ctx.reply(text, { parse_mode: 'HTML', reply_markup: keyboard });
    }
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: keyboard });
    } catch (err) {
      if (notModified(err)) return undefined;
      throw err;
    }
  });

  // «Идти к…» (GDD §15.5): стартовая зона, свои постройки и стройки, метки слайма, территории района.
  // Метка с именем игрока — «имя (q, r)»; без имени и прочие клетки — «территория · ландшафт (q, r)».
  const placeName = (ctx, c) => (c.name
    ? `${c.name} (${coords.text(c)})`
    : `${(ctx.lang === 'en' ? c.name_en : c.name_ru) || '—'} · ${ctx.t(`terrain.${c.terrain || 'field'}`)} (${coords.text(c)})`);

  bot.callbackQuery('s:goto', async (ctx) => {
    await ctx.answerCallbackQuery();
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return;
    // Тот же список, что у шага «Идти» в АФК (goto-targets.js).
    const kb = new InlineKeyboard();
    // Пока слайм в стартовой зоне — первым пунктом ближайший выход из неё (GDD §15.5); в АФК его нет.
    const exit = await starterExit(database, slime);
    if (exit) kb.text(ctx.t('slime.goto_exit', coords.params(exit)) + wayTo(ctx, slime, exit), 's:goto:exit').row();
    for (const g of await gotoTargets(database, ctx, slime)) {
      kb.text(g.label, g.key === 'start' ? 's:goto:start' : `s:goto:${g.key[0]}:${g.key.slice(1)}`).row();
    }
    if (can(ctx, 'waypoints') && (await waypoints.travel(database, slime.id)).mastered_at) kb.text(ctx.t('slime.btn_waypoints'), 's:wp').row();
    kb.text(ctx.t('common.back'), 'm:map');
    await ctx.editMessageText(ctx.t('slime.goto_title'), { reply_markup: kb });
  });

  // Правка меток: убрать; поставить — здесь или на недавних клетках (нужно «Странствие»).
  async function showWaypoints(ctx, slime) {
    const marks = await waypoints.list(database, slime.house_id);
    const max = await waypoints.limitOf(database, slime.house_id);
    const lines = [ctx.t('slime.wp_title', { n: marks.length, max }), '', `<i>${ctx.t('slime.wp_hint')}</i>`];
    const kb = new InlineKeyboard();
    for (const w of marks) kb.text(`✏️ ${placeName(ctx, w)}`, `s:wp:e:${w.id}`).row();
    if (marks.length < max) {
      const here = await world.getCellInfo(database, slime.q, slime.r);
      if (!marks.some((w) => w.q === slime.q && w.r === slime.r)) {
        kb.text(`➕ ${ctx.t('slime.wp_here')}: ${placeName(ctx, { ...here, name_ru: here.territory_ru, name_en: here.territory_en })}`, `s:wp:a:${slime.q}:${slime.r}`).row();
      }
      for (const c of await waypoints.recentCells(database, slime)) kb.text(`➕ ${placeName(ctx, c)}`, `s:wp:a:${c.q}:${c.r}`).row();
    }
    kb.text(ctx.t('common.back'), 's:goto');
    return ctx.editMessageText(lines.join('\n'), { parse_mode: 'HTML', reply_markup: kb });
  }

  async function wpAttempt(ctx, fn) {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    try {
      await database.transaction((db) => fn(db, slime));
    } catch (err) {
      if (!(err instanceof waypoints.WaypointError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`slime.wp_error_${err.code}`, { max: err.details.max }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('notify.saved'));
    return showWaypoints(ctx, slime);
  }

  bot.callbackQuery('s:wp', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    if (!(await waypoints.travel(database, slime.id)).mastered_at) return ctx.answerCallbackQuery({ text: ctx.t('slime.wp_error_need_travel'), show_alert: true });
    await ctx.answerCallbackQuery();
    return showWaypoints(ctx, slime);
  });
  // Экран метки: переименовать (имя — текстом) или убрать.
  async function showWaypoint(ctx, slime, id) {
    const w = (await waypoints.list(database, slime.house_id)).find((x) => Number(x.id) === Number(id));
    if (!w) return showWaypoints(ctx, slime);
    const kb = new InlineKeyboard()
      .text(ctx.t('slime.wp_btn_rename'), `s:wp:n:${w.id}`).text(ctx.t('slime.wp_btn_remove'), `s:wp:x:${w.id}`).row()
      .text(ctx.t('common.back'), 's:wp');
    const place = placeName(ctx, { ...w, name: null });
    return ctx.editMessageText(ctx.t('slime.wp_card', { name: escapeHtml(w.name || place), place: escapeHtml(place) }), { parse_mode: 'HTML', reply_markup: kb });
  }

  bot.callbackQuery(/^s:wp:e:(\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    await ctx.answerCallbackQuery();
    if (slime) return showWaypoint(ctx, slime, ctx.match[1]);
    return undefined;
  });

  bot.callbackQuery(/^s:wp:n:(\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    if (!(await waypoints.travel(database, slime.id)).mastered_at) return ctx.answerCallbackQuery({ text: ctx.t('slime.wp_error_need_travel'), show_alert: true });
    await ctx.answerCallbackQuery();
    await awaitingRename.delete(ctx.from.id);
    await awaitingWaypoint.set(ctx.from.id, { slimeId: slime.id, id: Number(ctx.match[1]), until: Date.now() + RENAME_TTL_MS });
    return ctx.reply(ctx.t('slime.wp_name_prompt', { max: WAYPOINT_NAME_MAX }));
  });

  bot.callbackQuery(/^s:wp:a:(-?\d+):(-?\d+)$/, (ctx) => wpAttempt(ctx, (db, slime) => waypoints.add(db, slime, { q: Number(ctx.match[1]), r: Number(ctx.match[2]) })));
  bot.callbackQuery(/^s:wp:x:(\d+)$/, (ctx) => wpAttempt(ctx, (db, slime) => waypoints.remove(db, slime, Number(ctx.match[1]))));

  bot.callbackQuery(/^s:goto:(start|exit|t:\d+|b:\d+|m:\d+)$/, async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) return ctx.answerCallbackQuery();
    const [kind, idText] = ctx.match[1].split(':');
    let target = null;
    if (kind === 'start') target = await world.getSpawnCell(database);
    else if (kind === 'exit') {
      target = await starterExit(database, slime);
      if (!target) { // уже вышел (или выхода нет) — просто карта
        await ctx.answerCallbackQuery(ctx.t('slime.goto_exit_outside'));
        return showSection(ctx, 'map', { edit: true });
      }
    } else if (kind === 't') target = await world.getTerritoryCenterCell(database, Number(idText));
    else if (kind === 'b') {
      const b = (await waypoints.houseBuildings(database, slime.house_id)).find((x) => Number(x.id) === Number(idText));
      target = b ? { q: b.q, r: b.r } : null;
    } else target = await waypoints.get(database, slime.house_id, Number(idText));
    if (!target) return ctx.answerCallbackQuery({ text: ctx.t('move.error_no_path'), show_alert: true });
    if (hex.distance(target, slime) === 0) {
      await ctx.answerCallbackQuery(ctx.t('move.already_here'));
      return showSection(ctx, 'map', { edit: true });
    }
    try {
      await movement.startMove(slime.id, { q: target.q, r: target.r });
      await ctx.answerCallbackQuery(ctx.t('move.started'));
    } catch (err) {
      if (!(err instanceof MovementError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`move.error_${err.code}`), show_alert: true });
    }
    return showSection(ctx, 'map', { edit: true });
  });

  // Имя рода (GDD §3.7): из «🔁 Слаймы» — текстом, как имя слайма.
  const awaitingHouseName = pendingInput(database, 'house_name');
  bot.callbackQuery('s:hn', async (ctx) => {
    const house = await players.getHouseByUser(database, ctx.from.id);
    if (!house) { await ctx.answerCallbackQuery(); return ctx.reply(ctx.t('start.need_start')); }
    const r = await renames.rules(database, house.id, renames.housePrice(house));
    if (r.have < r.price) return ctx.answerCallbackQuery({ text: ctx.t('rename.error_no_money', { n: r.price }), show_alert: true });
    await ctx.answerCallbackQuery();
    await awaitingHouseName.set(ctx.from.id, { houseId: house.id });
    return ctx.reply(`${ctx.t('slimes.house_name_prompt', r)}\n\n${priceLine(ctx, r)}`);
  });

  bot.on('message:text', async (ctx, next) => {
    const w = await awaitingHouseName.get(ctx.from.id);
    if (!w || ctx.message.text.startsWith('/')) return next();
    let done;
    try {
      done = await database.transaction((db) => renames.renameHouse(db, w.houseId, ctx.message.text));
    } catch (err) {
      return renameFailed(ctx, err, { invalid: 'slimes.house_name_invalid', taken: 'slimes.house_name_taken' }, awaitingHouseName);
    }
    await awaitingHouseName.delete(ctx.from.id);
    return ctx.reply(ctx.t('slimes.house_named', { name: escapeHtml(done.name) }) + paidLine(ctx, done.price), { parse_mode: 'HTML' });
  });

  async function showOrEdit(ctx, text, kb) {
    try {
      return await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: kb });
    } catch (err) {
      if (String(err.description || err.message).includes('message is not modified')) return undefined;
      return ctx.reply(text, { parse_mode: 'HTML', reply_markup: kb }); // экран с фото — новым сообщением
    }
  }

  // Характеры (GDD §3.5.7) — раздел справочника; кнопка из старых сообщений ведёт туда.
  bot.callbackQuery('s:tm', async (ctx) => {
    await ctx.answerCallbackQuery();
    const { text, keyboard } = require('./guide-handlers').sectionScreen(ctx, 'temperaments');
    return showOrEdit(ctx, text, keyboard);
  });

  bot.callbackQuery('s:rename', async (ctx) => {
    const slime = await currentSlime(database, ctx.from.id);
    if (!slime) { await ctx.answerCallbackQuery(); return; }
    const r = await renames.rules(database, slime.house_id, renames.slimePrice(slime));
    if (r.have < r.price) { await ctx.answerCallbackQuery({ text: ctx.t('rename.error_no_money', { n: r.price }), show_alert: true }); return; }
    await ctx.answerCallbackQuery();
    await awaitingWaypoint.delete(ctx.from.id);
    await awaitingRename.set(ctx.from.id, { slimeId: slime.id, until: Date.now() + RENAME_TTL_MS });
    await ctx.reply(`${ctx.t(r.price ? 'slime.rename_again' : 'slime.rename_prompt', r)}\n\n${priceLine(ctx, r)}`);
  });

  bot.on('message:text', async (ctx, next) => {
    const pending = await awaitingRename.get(ctx.from.id);
    if (!pending || pending.until < Date.now() || ctx.message.text.startsWith('/')) return next();
    let done;
    try {
      const house = await players.getHouseByUser(database, ctx.from.id);
      done = await database.transaction((db) => renames.renameSlime(db, house?.id, pending.slimeId, ctx.message.text));
    } catch (err) {
      await renameFailed(ctx, err, { invalid: 'slime.rename_invalid', taken: 'slime.rename_taken' }, awaitingRename);
      return undefined;
    }
    await awaitingRename.delete(ctx.from.id);
    await database.transaction((db) => tutorialService.complete(db, { userId: ctx.from.id, step: 'name', platform: 'bot' })); // путь новичка, шаг 1
    await refreshTutorial(ctx);
    await ctx.reply(ctx.t('slime.renamed', { name: escapeHtml(done.name) }) + paidLine(ctx, done.price), { parse_mode: 'HTML' });
    return showSection(ctx, 'slime');
  });

  bot.on('message:text', async (ctx, next) => {
    const pending = await awaitingWaypoint.get(ctx.from.id);
    if (!pending || pending.until < Date.now() || ctx.message.text.startsWith('/')) return next();
    const slime = await players.getSlime(database, pending.slimeId);
    try {
      const name = await database.transaction((db) => waypoints.rename(db, slime, pending.id, ctx.message.text));
      await awaitingWaypoint.delete(ctx.from.id);
      return ctx.reply(ctx.t('slime.wp_renamed', { name: escapeHtml(name) }), { parse_mode: 'HTML' });
    } catch (err) {
      if (!(err instanceof waypoints.WaypointError)) throw err;
      if (err.code !== 'bad_name') await awaitingWaypoint.delete(ctx.from.id);
      return ctx.reply(ctx.t(`slime.wp_error_${err.code}`, { max: err.details.max }));
    }
  });

  return { showScreen, showSection, currentSlime };
}

module.exports = { registerSlimeHandlers };
