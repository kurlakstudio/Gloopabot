'use strict';

// Помощь чужому роду на стройке (GDD §3.9.2): уведомление хозяину стройки
// «🤝 … помог строить» / «📦 … сдал материалы» с шуткой — не чаще раза в
// CONSTRUCTION.helpNotifyHours на пару стройка + помощник (отдельно для стройки и сдачи).

const players = require('../repositories/players');
const land = require('../repositories/land');
const realm = require('../repositories/realm');
const events = require('../repositories/events');
const coords = require('../sim/coords');
const { escapeHtml } = require('../utils/html');
const { CONSTRUCTION } = require('../constants/buildings');
const { practice } = require('./practice');
const { isAuto } = require('../sim/autoplay');

const HOUR = 3600 * 1000;

/**
 * @param {object} site    стройка (buildings row): id, house_id, kind, q, r
 * @param {object} helper  слайм-помощник: id, name, house_id
 * @param {'step'|'delivered'} kind
 * @param {{ pct?: number, moved?: Object<string, number>, now: Date }} info
 * @returns {Promise<boolean>} отправлено ли
 */
async function notifyHelp(db, site, helper, kind, { pct = null, moved = {}, now }) {
  if (!site || !helper || Number(site.house_id) === Number(helper.house_id)) return false;
  const chatId = await players.getHouseUser(db, site.house_id);
  if (!chatId) return false;
  const since = new Date(now.getTime() - CONSTRUCTION.helpNotifyHours * HOUR);
  if (!(await land.claimHelpNotice(db, { buildingId: site.id, helperSlimeId: helper.id, kind, now, since }))) return false;
  const params = {
    helper: escapeHtml(helper.name), house: await realm.houseLabelParam(db, helper.house_id, { html: true }), pct, ...coords.params(site)
  };
  const step = kind === 'step';
  await events.enqueueMessage(db, {
    chatId,
    payload: {
      key: step ? 'build.helped' : 'build.helped_delivered',
      params,
      keys: { kind: `building.${site.kind}` },
      lists: step ? undefined : { list: Object.entries(moved).map(([typeKey, quantity]) => ({ typeKey, quantity })) },
      joke: { key: step ? 'journal.build_helped' : 'journal.build_helped_delivered', i: Math.floor(Math.random() * 1e6) },
      buttons: [{ key: 'build.btn_site', data: `l:s:${site.id}` }]
    }
  });
  return true;
}

/**
 * Помощь чужой стройке растит «Поручения» (GDD §5.2): одно действие практики за сдачу или шаг.
 * Своя стройка — не в счёт. Освоение — только вручную (не АФК и не самоиграйка).
 * @returns {Promise<object|null>} навык после или null, если стройка своя
 */
async function practiceHelp(db, site, helper, now) {
  if (!site || !helper || Number(site.house_id) === Number(helper.house_id)) return null;
  return practice(db, helper, 'questing', { manual: !isAuto(helper), now });
}

module.exports = { notifyHelp, practiceHelp };
