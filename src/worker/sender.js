'use strict';

// Отправитель исходящих сообщений из outbox (техдизайн слоя 1, §2).
// Текст переводится на языке игрока в момент отправки; троттлинг — в api бота.

const { tagData, keepData } = require('../sim/slime-tag');
const { fitCaption, CAPTION_LIMIT } = require('../utils/caption');
const { drawBossCard, cardKey, drawBuildingCard, buildingKey } = require('../services/bossCard');
const { drawScene, sceneKey } = require('../services/feedScenes');
const { InlineKeyboard, InputFile } = require('grammy');
const events = require('../repositories/events');
const players = require('../repositories/players');
const { describeNeighbourhood } = require('../handlers/map-describe');
const { escapeHtml } = require('../utils/html');
const { translate, normalizeLanguage } = require('../locales');
const { SENDER } = require('../constants/sim');
const { renderFight } = require('../handlers/fight-view');
const { renderPvp } = require('../handlers/pvp-view');
const digestSim = require('../sim/digest');

/**
 * Собрать текст сообщения из payload:
 * - key, params — ключ локали и параметры;
 * - localized — значения на двух языках (названия мест из БД): берётся язык игрока;
 * - keys — параметры, которые сами являются ключами локали (ландшафт и т. п.);
 * - lists — параметры-списки предметов [{ typeKey, quantity }] → «Ягоды ×3, Мясо ×1»;
 * - lines — доп. строки [{ key, params, keys }] под основным текстом (итог смены, GDD §3.14.7).
 */
function renderMessage(payload, language) {
  const lang = normalizeLanguage(language);
  const params = { ...(payload.params || {}) };
  // Параметр-ключ { key, params? } (подпись рода без имени — «безфамильный», «из рода …») — на языке получателя.
  for (const [name, value] of Object.entries(params)) {
    if (value && typeof value === 'object' && typeof value.key === 'string') params[name] = translate(lang, value.key, value.params);
  }
  for (const [name, variants] of Object.entries(payload.localized || {})) {
    params[name] = (variants && (variants[lang] || variants.ru)) || '';
  }
  for (const [name, key] of Object.entries(payload.keys || {})) {
    params[name] = translate(lang, key);
  }
  for (const [name, list] of Object.entries(payload.lists || {})) {
    // { typeKey, quantity } → «🪵 Древесина ×3»; износ { typeKey, from, to } → «🏏 Дубина 40 → 36».
    params[name] = (list || []).map((x) => (x.from != null
      ? `${translate(lang, `item.${x.typeKey}`)} ${x.from} → ${x.to}`
      : `${translate(lang, `item.${x.typeKey}`)} ×${x.quantity}`)).join(', ');
  }
  // Шутка (payload.joke = { key, fallback, i }): вариант i из массива шуток локали — те же, что в сводке.
  if (!payload.joke && params.joke === undefined) params.joke = ''; // старые сообщения без шутки
  if (payload.joke) {
    let pool = translate(lang, payload.joke.key);
    if (!Array.isArray(pool) && payload.joke.fallback) pool = translate(lang, payload.joke.fallback);
    const line = Array.isArray(pool) && pool.length ? pool[(payload.joke.i || 0) % pool.length] : '';
    params.joke = String(line).replace(/\{\{(\w+)\}\}/g, (w, n) => (params[n] === undefined ? w : String(params[n])));
  }
  const text = String(translate(lang, payload.key, params)).replace(/\n<i><\/i>/g, ''); // шутки нет — без пустой строки
  const lines = (payload.lines || []).map((l) => renderMessage({ key: l.key, params: { ...params, ...(l.params || {}) }, keys: l.keys, lists: l.lists }, language));
  return [text, ...lines].join('\n');
}

/**
 * Сообщение летописи (GDD §8.2.3): «📜 ЛЕТОПИСЬ · раздел», событие с шуткой, хештеги.
 * Старые сообщения ленты (без раздела) — как были, одной строкой.
 */
function renderFeed(payload) {
  const lang = normalizeLanguage(payload.lang);
  if (!payload.section) return renderMessage(payload, lang);
  // Приписка страны к территории (GDD §8.2.3); в старых сообщениях её нет — пусто.
  const body = renderMessage({ ...payload, params: { realm_at: '', ...(payload.params || {}) } }, lang);
  const head = translate(lang, 'chronicle.header', { section: translate(lang, `chronicle.section_${payload.section}`) });
  const tags = translate(lang, 'chronicle.tags', { tag: translate(lang, `chronicle.tag_${payload.section}`) });
  return `${head}\n${body}\n\n${tags}`;
}

/** Предел длины сообщения Telegram. */
const TELEGRAM_TEXT_LIMIT = 4096;

/**
 * Длинная сводка — несколькими сообщениями (GDD §8.1.1): режем по пустым строкам (блоки слаймов),
 * блок длиннее предела — по строкам; теги HTML в сводке не переходят через строку.
 */
function splitLongText(text, limit = TELEGRAM_TEXT_LIMIT) {
  if (text.length <= limit) return [text];
  const parts = [];
  let cur = '';
  const push = (piece, sep) => {
    if (!cur) { cur = piece; return; }
    if (cur.length + sep.length + piece.length <= limit) { cur += sep + piece; return; }
    parts.push(cur);
    cur = piece;
  };
  for (const block of text.split('\n\n')) {
    if (block.length <= limit) { push(block, '\n\n'); continue; }
    let first = true;
    for (const line of block.split('\n')) {
      // Строка длиннее предела — в сводке их нет, но не теряем сообщение: режем грубо.
      const chunks = line.length <= limit ? [line] : line.match(new RegExp(`[\\s\\S]{1,${limit}}`, 'g'));
      for (const c of chunks) { push(c, first ? '\n\n' : '\n'); first = false; }
    }
  }
  if (cur) parts.push(cur);
  return parts;
}

/** Ходы боя и ПК — с меткой слайма (GDD §8.6): ход уйдёт тому, о ком сообщение. */
function tagKeyboard(keyboard, slimeId) {
  if (!slimeId || !keyboard?.inline_keyboard) return keyboard;
  for (const row of keyboard.inline_keyboard) {
    for (const b of row) if (b.callback_data) b.callback_data = tagData(b.callback_data, slimeId);
  }
  return keyboard;
}

/** Сообщение, которое жалко затирать: с шуткой, сводка, заметка АФК (GDD §8.1.3) — экран придёт новым. */
function keepsText(payload) {
  return Boolean(payload.joke || payload.text || String(payload.key || '').startsWith('afk.'));
}

/** Кнопки сообщения: payload.buttons = [{ key, data }]. */
function renderButtons(payload, language) {
  if (!payload.buttons || !payload.buttons.length) return undefined;
  const lang = normalizeLanguage(language);
  const kb = new InlineKeyboard();
  // b.text — готовая подпись (значок и имя слайма); sameRow — кнопки слаймов в ряд по 3.
  let inRow = 0;
  for (const b of payload.buttons) {
    if (!b.sameRow && inRow) { kb.row(); inRow = 0; }
    // params и keys — подстановки подписи, как у текста сообщения (keys — ключи локали).
    const names = Object.fromEntries(Object.entries(b.keys || {}).map(([k, key]) => [k, translate(lang, key)]));
    kb.text(b.text || translate(lang, b.key, { ...(b.params || {}), ...names }), keepsText(payload) ? keepData(b.data) : b.data);
    if (b.sameRow && ++inRow < 3) continue;
    kb.row();
    inRow = 0;
  }
  return kb;
}

/**
 * Пропустить ли мгновенное уведомление по настройкам игрока (GDD §8.1.2, §8.1.4):
 * выключенная категория или тихие часы. Сводки и лента мира не фильтруются; пропущенное
 * не теряется — событие есть в журнале и попадёт в сводку.
 */
function shouldSkip(msg, now) {
  if (!msg.payload?.key) return false;
  const category = digestSim.alertCategory(msg.payload.key, msg.kind);
  if (!category) return false;
  const settings = digestSim.normalizeSettings(msg.notification_settings);
  if (settings.categories[category] === false) return true;
  return digestSim.inQuietHours(now, digestSim.tzOffset(msg), settings.dnd);
}

/**
 * @param {object} [deps.mapPhoto] сервис фото окрестности: payload.mapOf = id слайма — сообщение
 *   уходит картинкой окрестности с текстом в подписи (без canvas — обычным текстом).
 */
function createSender({ database, api, config = SENDER, logger = console, clock = { now: () => new Date() }, mapPhoto = null, bossCard = drawBossCard, buildingCard = drawBuildingCard, sceneCard = drawScene }) {
  const feedPhotos = new Map(); // картинка (босс, сцена, облик победителя; постройка; сцена события) → Telegram file_id: RU и EN — одна загрузка

  /** Картинка сообщения летописи: босса, постройки или сцена события; без картинки (старое сообщение) — null. */
  function feedPicture({ boss, bossScene, building, scene }) {
    if (boss) return { key: cardKey(boss, bossScene || {}), draw: () => bossCard(boss, bossScene || {}) };
    if (building) return { key: buildingKey(building), draw: () => buildingCard(building) };
    if (scene) return { key: sceneKey(scene), draw: () => sceneCard(scene) };
    return null;
  }

  /** Летопись — с картинкой (GDD §8.2.3); не вышло или текст длиннее подписи — обычным текстом. */
  async function sendFeed(msg) {
    const { chat, thread } = msg.payload;
    const picture = feedPicture(msg.payload);
    const to = chat || msg.chat_id;
    const text = renderFeed(msg.payload);
    const extra = { parse_mode: 'HTML', ...(thread ? { message_thread_id: thread } : {}) };
    if (picture && text.length <= CAPTION_LIMIT) {
      try {
        const known = feedPhotos.get(picture.key);
        const drawn = known ? null : picture.draw();
        if (known || drawn) {
          const sent = await api.sendPhoto(to, known || new InputFile(drawn, `${picture.key}.jpg`), { caption: text, ...extra });
          const fileId = sent?.photo?.at(-1)?.file_id;
          if (fileId) feedPhotos.set(picture.key, fileId);
          return sent;
        }
      } catch (err) {
        feedPhotos.delete(picture.key);
        logger.error(`[SENDER] Картинка летописи к сообщению #${msg.id} не прикреплена:`, err.message);
      }
    }
    return api.sendMessage(to, text, extra);
  }

  /** Отправить картинкой окрестности слайма; false — картинки нет, слать текстом. */
  /**
   * «Дошёл» вручную (GDD §15.5): если дошёл выбранный слайм игрока — сразу экран карты (картинка,
   * адрес, стрелки направлений), чтобы идти дальше; текст прихода — над экраном.
   * @returns {boolean} отправлено
   */
  async function sendMapScreen(db, msg, text) {
    if (!msg.payload.mapScreen || Number(msg.selected_slime_id) !== Number(msg.payload.mapOf)) return false;
    const slime = await players.getSlime(db, msg.payload.mapOf);
    if (!slime) return false;
    const lang = normalizeLanguage(msg.language);
    const ctx = { t: (k, p) => translate(lang, k, p), lang, accessible: Boolean(msg.accessible), from: { id: msg.chat_id } };
    const { SECTION_BUILDERS } = require('../handlers/screens');
    const screen = await SECTION_BUILDERS.map(db, ctx, slime);
    const full = `${text}\n\n${screen.text}`;
    const extra = { parse_mode: 'HTML', reply_markup: screen.keyboard };
    if (!msg.accessible && mapPhoto) {
      try {
        const photo = await mapPhoto.get(db, slime, lang);
        if (photo) {
          const sent = await api.sendPhoto(msg.chat_id, photo.media, { caption: fitCaption(full), ...extra });
          mapPhoto.remember(photo.signature, sent);
          return true;
        }
      } catch (err) {
        logger.error(`[SENDER] Карта к сообщению #${msg.id} не прикреплена:`, err.message);
      }
    }
    await api.sendMessage(msg.chat_id, full, extra);
    return true;
  }

  async function sendWithMap(db, msg, text, extra) {
    if (!msg.payload.mapOf) return false;
    // Режим для незрячих (GDD §8.4): вместо картинки — описание окрестности текстом.
    if (msg.accessible) {
      const slime = await players.getSlime(db, msg.payload.mapOf);
      if (!slime) return false;
      const lang = normalizeLanguage(msg.language);
      const lines = await describeNeighbourhood(db, slime, { t: (k, p) => translate(lang, k, p), lang, escape: escapeHtml });
      await api.sendMessage(msg.chat_id, `${text}\n\n${lines.join('\n')}`, extra);
      return true;
    }
    if (!mapPhoto) return false;
    try {
      const slime = await players.getSlime(db, msg.payload.mapOf);
      if (!slime) return false;
      const photo = await mapPhoto.get(db, slime, normalizeLanguage(msg.language));
      if (!photo) return false;
      const sent = await api.sendPhoto(msg.chat_id, photo.media, { caption: text, ...extra });
      mapPhoto.remember(photo.signature, sent);
      return true;
    } catch (err) {
      logger.error(`[SENDER] Карта к сообщению #${msg.id} не прикреплена:`, err.message);
      return false;
    }
  }

  let timer = null;
  let running = false;

  async function runOnce() {
    return database.transaction(async (db) => {
      const batch = await events.claimOutboxBatch(db, config.batchSize);
      for (const msg of batch) {
        try {
          if (shouldSkip(msg, clock.now())) {
            await events.markOutboxSkipped(db, msg.id);
            continue;
          }
          if (msg.kind === 'digest') {
            // Кнопки — под последней частью.
            const parts = splitLongText(msg.payload.text);
            for (let i = 0; i < parts.length; i++) {
              const last = i === parts.length - 1;
              await api.sendMessage(msg.chat_id, parts[i], {
                parse_mode: 'HTML', ...(last ? { reply_markup: renderButtons(msg.payload, msg.language) } : {})
              });
            }
          } else if (msg.kind === 'feed') {
            // Летопись: язык, группа (@имя или id) и тема форума — из сообщения, не из игрока.
            const sent = await sendFeed(msg);
            await events.markOutboxSent(db, msg.id, sent?.message_id);
            continue;
          } else if (msg.kind === 'pvp') {
            const lang = normalizeLanguage(msg.language);
            const t = (key, params) => translate(lang, key, params);
            const view = renderPvp(t, msg.payload.pvp);
            await api.sendMessage(msg.chat_id, `${renderMessage(msg.payload, msg.language)}\n\n${view.text}`, { parse_mode: 'HTML', reply_markup: tagKeyboard(view.keyboard, msg.payload.slimeId) });
          } else if (msg.kind === 'fight') {
            const lang = normalizeLanguage(msg.language);
            const t = (key, params) => translate(lang, key, params);
            const view = renderFight(t, { ...msg.payload.fight, name: msg.payload.params.name });
            const text = `${renderMessage(msg.payload, msg.language)}\n\n${view.text}`;
            await api.sendMessage(msg.chat_id, text, { parse_mode: 'HTML', reply_markup: tagKeyboard(view.keyboard, msg.payload.slimeId) });
          } else {
            const text = renderMessage(msg.payload, msg.language);
            const extra = { parse_mode: 'HTML', reply_markup: renderButtons(msg.payload, msg.language) };
            if (!(await sendMapScreen(db, msg, text)) && !(await sendWithMap(db, msg, text, extra))) await api.sendMessage(msg.chat_id, text, extra);
          }
          await events.markOutboxSent(db, msg.id);
        } catch (err) {
          logger.error(`[SENDER] Не отправлено сообщение #${msg.id}:`, err.message);
          await events.markOutboxFailedAttempt(db, msg.id, config.maxAttempts);
        }
      }
      return batch.length;
    });
  }

  function start() {
    timer = setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await runOnce();
      } catch (err) {
        logger.error('[SENDER] Сбой цикла:', err);
      } finally {
        running = false;
      }
    }, config.pollIntervalMs);
  }

  async function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    while (running) await new Promise((r) => setTimeout(r, 50));
  }

  return { runOnce, start, stop };
}

module.exports = { createSender, renderMessage, renderFeed, renderButtons, shouldSkip, splitLongText, TELEGRAM_TEXT_LIMIT };
