'use strict';

// Read-модель «остального» экрана 🟢 Слайм (GDD §13.8, docs/tech/web-client.md §3.1): путь новичка
// (§9.2, §9.4), книги и теория (§5.1.2, §5.3), вдохновение (§7.1), уведомления и сводки (§8.1),
// режим для незрячих (§8.4). Числа и ключи — без текста и кнопок; действия — по занятости и пути.

const items = require('../repositories/items');
const inspirationRepo = require('../repositories/inspiration');
const bookService = require('../services/bookService');
const { STEP_BUTTON } = require('../services/tutorialService');
const tutorialSim = require('../sim/tutorial');
const inspirationSim = require('../sim/inspiration');
const digestSim = require('../sim/digest');
const { MILESTONES, MASTERY_SUCCESSES } = require('../constants/skills');
const { BOOKS } = require('../constants/books');
const { INSPIRATION_ITEMS } = require('../constants/inspiration');
const { DIGEST_HOURS, ALERT_CATEGORIES } = require('../constants/digest');
const renames = require('../services/renameService');
const { resolveSlime, unlockedFor, slimeCore, freeForWork } = require('./common');

/** Виды вдохновения — от долгого к короткому, как кнопки бота. */
const ITEM_KEYS = Object.keys(INSPIRATION_ITEMS).sort((a, b) => INSPIRATION_ITEMS[b].days - INSPIRATION_ITEMS[a].days);
/** Пределы часового пояса — как у кнопок бота (notify-handlers). */
const TZ_LIMIT = Object.freeze({ min: -12 * 60, max: 14 * 60 });

/**
 * Путь новичка игрока: шаг, номер, список шагов с отметками, на шаге освоения — лучший навык
 * (удач из MASTERY_SUCCESSES), раздел сайта для кнопки шага. Путь пройден — null.
 */
function tutorialBlock(user, skills = []) {
  const t = tutorialSim.normalize(user?.tutorial);
  if (tutorialSim.isDone(t)) return null;
  const step = tutorialSim.currentStep(t);
  let progress = null;
  if (step === 'master' && skills.length) {
    const best = skills.reduce((a, s) => (Number(s.manual_successes) > Number(a?.manual_successes ?? -1) ? s : a), null);
    if (best) progress = { n: Number(best.manual_successes), total: MASTERY_SUCCESSES, skill: best.skill };
  }
  const data = STEP_BUTTON[step];
  const section = data ? (data.startsWith('m:') ? data.slice(2) : 'inspiration') : null;
  return {
    step, n: tutorialSim.stepNumber(step), total: tutorialSim.STEPS.length,
    steps: tutorialSim.STEPS.map((key) => ({ key, done: Boolean(t.steps[key]) })),
    progress, section
  };
}

/** Книги и теория слайма: перк «Грамотность», книги в сумке, что можно написать, цены из BOOKS. */
async function booksOf(db, slime) {
  const [perks, books, writable, ready] = await Promise.all([
    bookService.perksOf(db, slime.id), bookService.booksOf(db, slime.id), bookService.writable(db, slime.id), bookService.literacyReady(db, slime.id)
  ]);
  return {
    literate: perks.has('literacy'),
    literacyReady: ready,
    books: books.map((b) => ({ id: Number(b.id), skill: b.attrs.skill, milestone: b.attrs.milestone, author: b.attrs.author || null, copyist: b.attrs.copyist || null })),
    writable: writable.map((w) => ({ skill: w.skill, milestone: w.milestone })),
    milestones: MILESTONES,
    cost: { write: BOOKS.write.cost, copy: BOOKS.copy.cost },
    minutes: { write: BOOKS.write.minutes, copy: BOOKS.copy.minutes, readPerMilestone: BOOKS.readMinutesPerMilestone }
  };
}

/** Вдохновение слайма и запас рода (GDD §7.1): срок, автопродление, запас, виды с ценой в Stars. */
async function inspirationOf(db, slime, now) {
  const stock = await inspirationRepo.listStock(db, slime.house_id);
  return {
    testMode: inspirationSim.testMode(),
    active: inspirationSim.isActive(slime, now),
    until: slime.inspired_until ? new Date(slime.inspired_until).toISOString() : null,
    source: slime.inspiration_source || null,
    autoRenew: Boolean(slime.auto_renew),
    stock: ITEM_KEYS.map((k) => ({ typeKey: k, quantity: Number(stock.find((s) => s.type_key === k)?.quantity || 0), days: INSPIRATION_ITEMS[k].days })).filter((x) => x.quantity > 0),
    items: ITEM_KEYS.map((k) => ({ typeKey: k, days: INSPIRATION_ITEMS[k].days, price: INSPIRATION_ITEMS[k].price }))
  };
}

/** Настройки уведомлений (GDD §8.1): частота сводок, категории, тихие часы, часовой пояс и местное время. */
function notifyOf(user, now) {
  const s = digestSim.normalizeSettings(user.notification_settings);
  const offset = digestSim.tzOffset(user);
  return {
    digestPerDay: s.digestPerDay,
    options: Object.keys(DIGEST_HOURS).map(Number).sort((a, b) => b - a),
    categories: ALERT_CATEGORIES.map((c) => ({ key: c, on: Boolean(s.categories[c]) })),
    dnd: { enabled: Boolean(s.dnd.enabled), start: s.dnd.start, end: s.dnd.end },
    tzOffset: offset, tzLimit: TZ_LIMIT, localTime: digestSim.localTime(now, offset).text
  };
}

/**
 * Действия экрана: имя слайма и путь новичка — всегда; книги (books), вдохновение (inspiration),
 * сводка (digest) и настройки (notify) — по пути новичка. Книги пишутся и читаются свободным слаймом.
 */
function profileActions(slime, { tutorial, books, inspiration, notify }, unlocked = () => true) {
  const a = [{ name: 'slime_rename' }];
  if (tutorial) {
    if (tutorial.step === 'name') a.push({ name: 'tutorial_keep_name' });
    a.push({ name: 'tutorial_skip' });
  }
  if (books && unlocked('books')) {
    if (!books.literate && books.literacyReady) a.push({ name: 'book_literacy' });
    if (freeForWork(slime)) {
      for (const b of books.books) {
        a.push({ name: 'book_read', id: b.id, skill: b.skill, milestone: b.milestone });
        if (books.literate) a.push({ name: 'book_copy', id: b.id, skill: b.skill, milestone: b.milestone });
      }
      if (books.literate) for (const w of books.writable) a.push({ name: 'book_write', skill: w.skill, milestone: w.milestone });
    }
  }
  if (inspiration && unlocked('inspiration')) {
    for (const s of inspiration.stock) a.push({ name: 'inspiration_activate', typeKey: s.typeKey, quantity: s.quantity, days: s.days });
    a.push({ name: 'inspiration_auto', on: !inspiration.autoRenew });
  }
  if (unlocked('digest')) a.push({ name: 'digest_now' });
  if (notify && unlocked('notify')) {
    for (const n of notify.options) if (n !== notify.digestPerDay) a.push({ name: 'notify_freq', n });
    for (const c of notify.categories) a.push({ name: 'notify_category', category: c.key, on: !c.on });
    a.push({ name: 'notify_dnd', enabled: !notify.dnd.enabled });
    if (notify.dnd.enabled) a.push({ name: 'notify_dnd_hours', start: notify.dnd.start, end: notify.dnd.end });
    if (notify.tzOffset > notify.tzLimit.min) a.push({ name: 'notify_tz', offset: notify.tzOffset - 60, delta: -60 });
    if (notify.tzOffset < notify.tzLimit.max) a.push({ name: 'notify_tz', offset: notify.tzOffset + 60, delta: 60 });
  }
  a.push({ name: 'accessible', on: !slime.__accessible });
  return a;
}

/**
 * Модель экрана для слайма и его игрока. unlocked(feature) — путь новичка.
 * Разделы до своего шага пути — null (клиент их не рисует).
 */
async function profileModel(db, slime, user, { now = new Date(), unlocked = () => true } = {}) {
  const skills = await items.listSkills(db, slime.id);
  const tutorial = tutorialBlock(user, skills);
  const [books, inspiration] = await Promise.all([
    unlocked('books') ? booksOf(db, slime) : null,
    unlocked('inspiration') ? inspirationOf(db, slime, now) : null
  ]);
  const notify = unlocked('notify') ? notifyOf(user, now) : null;
  const accessible = Boolean(user.accessible);
  return {
    now: now.toISOString(),
    slime: slimeCore(slime, now),
    nameRules: await renames.rules(db, slime.house_id, renames.slimePrice(slime)),
    tutorial,
    books,
    inspiration,
    notify,
    accessible,
    actions: profileActions({ ...slime, __accessible: accessible }, { tutorial, books, inspiration, notify }, unlocked)
  };
}

/** Экран для игрока: слайм рода по slimeId (чужой или нет — свой). Рода без слаймов — null. */
async function profileView(db, { user, house }, slimeId, { now = new Date() } = {}) {
  const { slime } = await resolveSlime(db, { user, house }, slimeId);
  if (!slime) return null;
  return profileModel(db, slime, user, { now, unlocked: unlockedFor(user) });
}

module.exports = { profileView, profileModel, profileActions, tutorialBlock, booksOf, inspirationOf, notifyOf, TZ_LIMIT, ITEM_KEYS };
