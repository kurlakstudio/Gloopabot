'use strict';

// Работа и наём (GDD §3.14.1): экран должности постройки, заявки, наём, увольнение.
//
// Callback-данные: j:o:<buildingId> — должность постройки; j:new:<buildingId> — открыть вакансию;
//   j:mp:<jobId> / j:sa:<jobId> — порог практики / оклад по кругу; j:x:<jobId> — закрыть вакансию;
//   j:ap:<jobId> — подать заявку; j:ok:<appId> / j:no:<appId> — нанять / отказать;
//   j:own:<jobId> — выбрать своего слайма; j:ho:<jobId>:<slimeId> — нанять своего;
//   j:fire:<jobId> — уволить; j:quit — уволиться (слайм); j:shift — на смену;
//   j:or:<jobId> / j:oc:<jobId> — заказ ремесленнику: рецепт / сколько (по кругу).

const { InlineKeyboard } = require('grammy');
const coords = require('../sim/coords');
const land = require('../repositories/land');
const jobs = require('../repositories/jobs');
const items = require('../repositories/items');
const players = require('../repositories/players');
const jobService = require('../services/jobService');
const { ActivityError } = require('../services/activityService');
const { escapeHtml } = require('../utils/html');
const { RECIPES } = require('../constants/recipes');

function registerJobHandlers(bot, { database, activity, showSection, currentSlime }) {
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

  /** Выполнить действие; ошибка правил — всплывающее окно с причиной. */
  async function attempt(ctx, fn, okKey, okParams = () => ({})) {
    try {
      const res = await database.transaction(fn);
      await ctx.answerCallbackQuery(okKey ? ctx.t(okKey, okParams(res)) : undefined);
      return { ok: true, res };
    } catch (err) {
      if (!(err instanceof jobService.JobError)) throw err;
      await ctx.answerCallbackQuery({ text: ctx.t(`job.error_${err.code}`, { min: err.details?.min }), show_alert: true });
      return { ok: false };
    }
  }

  const postName = (ctx, job) => ctx.t(`job.post_${job.post}`);
  const salaryText = (ctx, job) => (Number(job.salary_amount) > 0
    ? ctx.t('job.salary', { amount: job.salary_amount, coin: ctx.t(`item.${job.salary_coin}`) })
    : ctx.t('job.salary_none'));

  function requirementText(ctx, def, job) {
    const parts = [def.skill ? ctx.t('job.req_skill', { skill: ctx.t(`skill.${def.skill}`), min: job.min_practice }) : ctx.t('job.req_none')];
    if (def.perk) parts.push(ctx.t('job.req_perk', { perk: ctx.t(`job.perk_${def.perk}`) }));
    return parts.join(' · ');
  }

  /** Род и страна слайма для строки экрана (GDD §3.14.1): «род Тестовые, страна «…»». */
  async function signText(ctx, houseId) {
    const sign = await jobService.signOf(database, houseId);
    return {
      house: sign.house ? escapeHtml(sign.house) : ctx.t('common.house_nameless'),
      realm: sign.realm ? ctx.t('job.realm_part', { realm: escapeHtml(sign.realm) }) : ''
    };
  }

  // ── Экран должности постройки ───────────────────────────────────────────────
  async function showJob(ctx, slime, buildingId) {
    const b = await land.getBuilding(database, buildingId);
    const def = jobService.postOf(b);
    if (!def) return showSection(ctx, 'work', { edit: true });
    const now = new Date();
    const job = await jobService.liveJob(database, await jobs.jobOfBuilding(database, b.id), now);
    const mine = Number(b.house_id) === Number(slime.house_id);
    const here = Number(b.q) === Number(slime.q) && Number(b.r) === Number(slime.r);
    const lines = [ctx.t('job.title', { post: ctx.t(`job.post_${def.post}`), building: ctx.t(`building.${b.kind}`), ...coords.params(b) }),
      `<i>${ctx.t(`job.duty_${def.post}`)}</i>`, ''];
    const kb = new InlineKeyboard();
    if (!job) {
      lines.push(ctx.t('job.no_vacancy'));
      if (mine && b.status === 'active') kb.text(ctx.t('job.btn_open'), `j:new:${b.id}`).row();
    } else {
      lines.push(ctx.t('job.requirements', { list: requirementText(ctx, def, job) }), ctx.t('job.salary_line', { salary: salaryText(ctx, job) }));
      // Заказ ремесленнику (GDD §3.14.3): что и сколько сделать из материалов склада рода.
      if (def.craft) {
        const recipe = RECIPES[job.order_recipe];
        lines.push(recipe && Number(job.order_left) > 0
          ? ctx.t('job.order_line', { item: ctx.t(`item.${recipe.output}`), n: job.order_left, inputs: Object.entries(recipe.inputs).map(([k, n]) => `${ctx.t(`item.${k}`)} ×${n}`).join(', ') })
          : ctx.t('job.order_none'));
        if (mine) {
          kb.text(ctx.t('job.btn_order_recipe', { item: recipe ? ctx.t(`item.${recipe.output}`) : '—' }), `j:or:${job.id}`)
            .text(ctx.t('job.btn_order_count', { n: Number(job.order_left) || 0 }), `j:oc:${job.id}`).row();
        }
      }
      if (job.slime_id) {
        const w = await players.getSlime(database, job.slime_id);
        lines.push(ctx.t('job.worker_line', { name: escapeHtml(w.name), ...(await signText(ctx, w.house_id)) }));
        if (mine) kb.text(ctx.t('job.btn_fire'), `j:fire:${job.id}`).row();
      } else {
        lines.push(ctx.t('job.vacant'));
      }
      if (mine) {
        kb.text(ctx.t('job.btn_practice', { min: job.min_practice }), `j:mp:${job.id}`)
          .text(ctx.t('job.btn_salary', { salary: salaryText(ctx, job) }), `j:sa:${job.id}`).row();
        if (!job.slime_id) {
          const apps = await jobs.pendingApplications(database, job.id, jobService.applicationsSince(now));
          lines.push('', apps.length ? ctx.t('job.applications', { n: apps.length }) : ctx.t('job.applications_none'));
          for (const a of apps) {
            const practice = def.skill ? Math.floor(Number((await items.getSkill(database, a.slime_id, def.skill)).practice)) : null;
            lines.push(ctx.t(practice === null ? 'job.application_line_noskill' : 'job.application_line', {
              name: escapeHtml(a.slime_name), ...(await signText(ctx, a.house_id)), practice
            }));
            kb.text(ctx.t('job.btn_accept_named', { name: a.slime_name }), `j:ok:${a.id}`).text(ctx.t('job.btn_reject'), `j:no:${a.id}`).row();
          }
          kb.text(ctx.t('job.btn_own'), `j:own:${job.id}`).text(ctx.t('job.btn_close'), `j:x:${job.id}`).row();
        }
      } else if (!job.slime_id) {
        const mineApp = await jobs.pendingOfSlime(database, slime.id, jobService.applicationsSince(now));
        if (mineApp && Number(mineApp.job_id) === Number(job.id)) lines.push('', ctx.t('job.applied'));
        else if (here) kb.text(ctx.t('job.btn_apply'), `j:ap:${job.id}`).row();
        else lines.push('', `<i>${ctx.t('job.go_there')}</i>`);
      }
    }
    kb.text(ctx.t('common.back'), `h:bd:${b.id}`);
    return edit(ctx, lines.join('\n'), kb);
  }

  bot.callbackQuery(/^j:o:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    return showJob(ctx, slime, Number(ctx.match[1]));
  }));

  bot.callbackQuery(/^j:new:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await attempt(ctx, (db) => jobService.openVacancy(db, slime, Number(ctx.match[1])), 'job.opened');
    return showJob(ctx, slime, Number(ctx.match[1]));
  }));

  async function onJob(ctx, slime, jobId, fn, okKey, okParams) {
    const job = await jobs.getJob(database, jobId);
    const r = await attempt(ctx, fn, okKey, okParams);
    if (job) return showJob(ctx, slime, job.building_id);
    return r;
  }

  bot.callbackQuery(/^j:mp:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.cycleTerm(db, slime, Number(ctx.match[1]), 'practice'), 'notify.saved')));
  bot.callbackQuery(/^j:sa:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.cycleTerm(db, slime, Number(ctx.match[1]), 'salary'), 'notify.saved')));
  bot.callbackQuery(/^j:or:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.cycleOrder(db, slime, Number(ctx.match[1]), 'recipe'), 'notify.saved')));
  bot.callbackQuery(/^j:oc:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.cycleOrder(db, slime, Number(ctx.match[1]), 'count'), 'notify.saved')));
  bot.callbackQuery(/^j:x:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.closeVacancy(db, slime, Number(ctx.match[1])), 'job.closed_toast')));
  bot.callbackQuery(/^j:ap:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.apply(db, slime, Number(ctx.match[1])), 'job.applied_toast')));
  bot.callbackQuery(/^j:fire:(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.fire(db, slime, Number(ctx.match[1])), 'job.fired_toast', (w) => ({ name: w.name }))));

  // Ответ на заявку — и из сообщения, и с экрана должности.
  async function answer(ctx, slime, accept) {
    const app = await jobs.getApplication(database, Number(ctx.match[1]));
    const r = await attempt(ctx, (db) => jobService.decide(db, slime, Number(ctx.match[1]), accept),
      accept ? 'job.hired_toast' : 'job.rejected_toast', (res) => ({ name: res.slime.name }));
    const job = app && await jobs.getJob(database, app.job_id);
    if (job) return showJob(ctx, slime, job.building_id); // и сообщение-заявка становится экраном должности
    return r;
  }
  bot.callbackQuery(/^j:ok:(\d+)$/, (ctx) => withSlime(ctx, (slime) => answer(ctx, slime, true)));
  bot.callbackQuery(/^j:no:(\d+)$/, (ctx) => withSlime(ctx, (slime) => answer(ctx, slime, false)));

  // Свой слайм — без заявки: список слаймов рода.
  bot.callbackQuery(/^j:own:(\d+)$/, (ctx) => withSlime(ctx, async (slime) => {
    await ctx.answerCallbackQuery();
    const job = await jobs.getJob(database, Number(ctx.match[1]));
    if (!job) return showSection(ctx, 'work', { edit: true });
    const kb = new InlineKeyboard();
    for (const s of await players.listSlimesOfHouse(database, slime.house_id)) {
      if (await jobs.jobOfSlime(database, s.id)) continue;
      kb.text(`${s.emoji ? `${s.emoji} ` : ''}${s.name}`, `j:ho:${job.id}:${s.id}`).row();
    }
    kb.text(ctx.t('common.back'), `j:o:${job.building_id}`);
    return edit(ctx, ctx.t('job.own_title', { post: postName(ctx, job) }), kb);
  }));

  bot.callbackQuery(/^j:ho:(\d+):(\d+)$/, (ctx) => withSlime(ctx, (slime) => onJob(ctx, slime, Number(ctx.match[1]),
    (db) => jobService.hireOwn(db, slime, Number(ctx.match[1]), Number(ctx.match[2])), 'job.hired_toast', (s) => ({ name: s.name }))));

  // На смену (GDD §3.14.2) — из Дел или «Ещё смену» из итога.
  bot.callbackQuery('j:shift', (ctx) => withSlime(ctx, async (slime) => {
    try {
      await activity.startShift(slime.id);
    } catch (err) {
      if (!(err instanceof ActivityError)) throw err;
      return ctx.answerCallbackQuery({ text: ctx.t(`activity.error_${err.code}`, { type: err.details?.type }), show_alert: true });
    }
    await ctx.answerCallbackQuery(ctx.t('action.started'));
    return showSection(ctx, 'work', { edit: true });
  }));

  // Уволиться — с экрана слайма.
  bot.callbackQuery('j:quit', (ctx) => withSlime(ctx, async (slime) => {
    const r = await attempt(ctx, (db) => jobService.quit(db, slime), 'job.quit_toast');
    if (r.ok) return showSection(ctx, 'slime', { edit: true });
    return undefined;
  }));
}

module.exports = { registerJobHandlers };
