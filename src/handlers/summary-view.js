'use strict';

// «📊 Сводка» по слаймам рода (GDD §8.3): одна строка на слайма, вкладки. s:sum:<вкладка>[:<стр.>].

const { InlineKeyboard } = require('grammy');
const coords = require('../sim/coords');
const players = require('../repositories/players');
const world = require('../repositories/world');
const { statusOf } = require('../views/common');
const { gearOf, bagOf } = require('../views/summaryView');
const { durText } = require('./item-view');
const { pageOf, pageSuffix } = require('./paging');
const { escapeHtml } = require('../utils/html');

const TABS = Object.freeze(['where', 'doing', 'gear', 'bag', 'state']);
const PAGE = 10;       // строк на страницу: шесть надетых вещей у каждого влезают в 4096 знаков
const BAG_ITEMS = 3;   // видов вещей в строке сумки

async function lineOf(db, ctx, s, tab, now) {
  // screens.js подключает общие части — берём отложенно, чтобы не замкнуть require.
  const { activityText, pick } = require('./screens');
  if (tab === 'gear') {
    const gear = await gearOf(db, s.id);
    return gear.length ? gear.map((g) => `${ctx.t(`item.${g.typeKey}`)} ${durText(ctx.t, g.durability, g.durMax)}`).join(', ') : ctx.t('slimes.sum_nothing');
  }
  if (tab === 'bag') {
    const b = await bagOf(db, s.id);
    const top = b.items.slice(0, BAG_ITEMS).map((i) => `${ctx.t(`item.${i.typeKey}`)} ×${i.quantity}`).join(', ');
    const more = b.items.length > BAG_ITEMS ? ` ${ctx.t('slimes.sum_more', { n: b.items.length - BAG_ITEMS })}` : '';
    return ctx.t('slimes.sum_bag', { weight: b.weight, weightMax: b.weightMax, slots: b.slots, slotsMax: b.slotsMax }) + (top ? ` · ${top}${more}` : '');
  }
  if (tab === 'state') {
    const st = statusOf(s, now);
    const mode = s.hold ? 'hold' : s.afk ? (s.autoplay_since ? 'afk_idle' : 'afk') : s.autoplay_since ? 'autoplay' : 'manual';
    return ctx.t('slimes.sum_state', { mode: ctx.t(`slimes.sum_mode_${mode}`), fatigue: st.fatigue, hp: st.hp, hpMax: st.hpMax });
  }
  const cell = await world.getCellInfo(db, s.q, s.r);
  if (tab === 'doing') return activityText(db, ctx, s, cell);
  return ctx.t('slimes.sum_where', {
    territory: escapeHtml(pick(ctx.lang, cell?.territory_ru, cell?.territory_en) || '—'), terrain: ctx.t(`terrain.${cell?.terrain || 'field'}`), ...coords.params(s)
  });
}

/** Экран сводки. slime — выбранный (отмечен 🔸); ряд слаймов внизу открывает экран слайма. */
async function summaryScreen(db, ctx, slime, tab, page = 0, now = new Date()) {
  const { slimeSwitcher } = require('./screens');
  const all = await players.listSlimesOfHouse(db, slime.house_id);
  const p = pageOf(all, page, PAGE);
  const lines = [ctx.t('slimes.sum_title', { tab: ctx.t(`slimes.sum_tab_${tab}`) }) + (p.pages > 1 ? ` · ${ctx.t('slimes.page', { page: p.page + 1, pages: p.pages })}` : ''), ''];
  for (const s of p.items) {
    lines.push(`${s.id === slime.id ? '🔸 ' : ''}${s.emoji ? `${s.emoji} ` : ''}<b>${escapeHtml(s.name)}</b> — ${await lineOf(db, ctx, s, tab, now)}`);
  }
  const kb = new InlineKeyboard();
  TABS.forEach((x, i) => {
    kb.text(`${x === tab ? '• ' : ''}${ctx.t(`slimes.sum_tab_${x}`)}`, `s:sum:${x}`);
    if (i === 2) kb.row();
  });
  kb.row();
  if (p.page > 0) kb.text('◀️', `s:sum:${tab}${pageSuffix(p.page - 1)}`);
  if (p.page < p.pages - 1) kb.text('▶️', `s:sum:${tab}${pageSuffix(p.page + 1)}`);
  if (p.pages > 1) kb.row();
  await slimeSwitcher(db, kb, ctx, slime, 'slime', now);
  kb.text(ctx.t('common.back'), 's:list');
  return { text: lines.join('\n'), keyboard: kb };
}

module.exports = { summaryScreen, TABS };
