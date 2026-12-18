'use strict';

// Путь новичка (GDD §9.2, §9.4): закрытие шагов по событиям игры, реплики голоса слайма,
// подсказка самоиграйки. Состояние — users.tutorial (документ одного владельца).
// Реплика шага — через очередь воркера (outbox), как остальные уведомления: один путь и для
// шагов из обработчиков (еда, сценарий), и для шагов из воркера (сбор, сводка).

const events = require('../repositories/events');
const { EVENTS } = require('../constants/analytics');
const players = require('../repositories/players');
const sim = require('../sim/tutorial');

/** Кнопка строки шага: куда идти (GDD §9.2). */
const STEP_BUTTON = Object.freeze({
  gather: 'm:work', eat: 'm:items', master: 'm:work', scenario: 'm:afk', inspiration: 'i:open', afk: 'm:afk'
});

async function loadForUpdate(db, userId) {
  const { rows } = await db.query('SELECT tutorial FROM users WHERE user_id = $1 FOR UPDATE', [userId]);
  return rows[0] ? rows[0].tutorial : null;
}

async function save(db, userId, tutorial) {
  await db.query('UPDATE users SET tutorial = $2 WHERE user_id = $1', [userId, JSON.stringify(tutorial)]);
}

/** Кнопки под репликой: к следующему шагу (новым сообщением — m:* редактируют, поэтому отдельные ключи «*:new»). */
function nextButtons(next) {
  const data = STEP_BUTTON[next];
  if (!data) return [];
  const key = `tutorial.btn_${next}`;
  // Из уведомления экран раздела — новым сообщением (как i:new): для m:* есть s:open/… — используем tu:go:<раздел>.
  return [{ key, data: data.startsWith('m:') ? `tu:go:${data.slice(2)}` : (data === 'i:open' ? 'i:new' : data) }];
}

/**
 * Закрыть шаг пути игрока. Если шаг закрылся — реплика голоса (шутка шага), что открылось,
 * следующий шаг с кнопкой; последний шаг — «путь пройден». Повтор, пропуск, пройденный путь — ничего.
 * @returns {boolean} закрылся ли шаг сейчас
 */
async function complete(db, { userId, step, now = new Date(), notify = true, random = Math.random, platform = null }) {
  const current = await loadForUpdate(db, userId);
  if (current === null) return false;
  const r = sim.complete(current, step, now);
  if (!r.changed) return false;
  await save(db, userId, r.tutorial);
  // Аналитика (GDD §12.2): шаг закрыт; клиент — если шаг закрыло нажатие в боте или на сайте.
  require('./analytics').analytics().track(userId, EVENTS.tutorialStep, { step, n: sim.stepNumber(step), platform });
  const house = await players.getHouseByUser(db, userId);
  if (house) await events.addJournalEntry(db, { houseId: house.id, slimeId: null, type: 'tutorial.step', params: { step } });
  if (!notify) return true;
  const i = Math.floor(random() * 1e6);
  if (r.finished) {
    await events.enqueueMessage(db, { chatId: userId, payload: { key: 'tutorial.finished', params: {}, joke: { key: `tutorial.voice_${step}`, i } } });
    return true;
  }
  await events.enqueueMessage(db, {
    chatId: userId,
    payload: {
      key: 'tutorial.step_done',
      params: { n: sim.stepNumber(r.next), total: sim.STEPS.length },
      keys: { next: `tutorial.hint_${r.next}`, opened: `tutorial.opened_${r.next}` },
      joke: { key: `tutorial.voice_${step}`, i },
      buttons: nextButtons(r.next)
    }
  });
  return true;
}

/** Шаг «сводка» закрывает сама сводка: строки голоса в её текст (без отдельного сообщения). */
async function completeDigest(db, { userId, now = new Date(), t, random = Math.random }) {
  const current = await loadForUpdate(db, userId);
  if (current === null || sim.isDone(current) || sim.currentStep(current) !== 'digest') return null;
  // Сводка — последний шаг: он не раньше АФК (или самоиграйки — тоже считается, GDD §9.4).
  await complete(db, { userId, step: 'digest', now, notify: false });
  const pool = t('tutorial.voice_digest');
  const line = Array.isArray(pool) ? pool[Math.floor(random() * pool.length)] : String(pool);
  return `${line}\n${t('tutorial.finished_short')}`;
}

/** «⏭ Пропустить путь»: открыть всё. @returns {boolean} был ли путь ещё не пройден */
async function skip(db, userId, now = new Date()) {
  const current = await loadForUpdate(db, userId);
  if (current === null) return false;
  const r = sim.skip(current, now);
  if (r.changed) await save(db, userId, r.tutorial);
  return r.changed;
}

/**
 * Слайм ушёл в самоиграйку, а шаг «АФК» не пройден (GDD §9.4): один раз — реплика с текущим
 * шагом и кнопкой. @returns {boolean} отправлена ли подсказка
 */
async function onAutoplay(db, { userId, now = new Date(), random = Math.random }) {
  const current = await loadForUpdate(db, userId);
  if (current === null) return false;
  const t = sim.normalize(current);
  if (sim.isDone(t) || t.steps.afk || t.hints.autoplay) return false;
  t.hints.autoplay = now.toISOString();
  await save(db, userId, t);
  const next = sim.currentStep(t);
  await events.enqueueMessage(db, {
    chatId: userId,
    payload: {
      key: 'tutorial.autoplay_hint',
      params: { n: sim.stepNumber(next), total: sim.STEPS.length },
      keys: { next: `tutorial.hint_${next}` },
      joke: { key: 'tutorial.voice_autoplay', i: Math.floor(random() * 1e6) },
      buttons: nextButtons(next)
    }
  });
  return true;
}

/** Закрыть шаг по слайму (владелец — из БД): для сервисов, где под рукой только слайм. */
async function completeForSlime(db, slimeId, step, opts = {}) {
  const owner = await players.getSlimeOwner(db, slimeId);
  if (!owner) return false;
  return complete(db, { userId: owner.user_id, step, ...opts });
}

/** Админ (/admin_path): путь на шаг N (все до него закрыты, остальное открыто), done или reset. */
async function setPath(db, userId, target, now = new Date()) {
  let t = sim.normalize({});
  if (target === 'done') t.skipped = now.toISOString();
  else if (target !== 'reset') {
    const n = Number(target);
    if (!Number.isInteger(n) || n < 1 || n > sim.STEPS.length) return false;
    for (const s of sim.STEPS.slice(0, n - 1)) t.steps[s] = now.toISOString();
  }
  await save(db, userId, t);
  return true;
}

module.exports = { complete, completeDigest, completeForSlime, skip, onAutoplay, setPath, STEP_BUTTON };
