'use strict';

// Куда можно пойти (GDD §15.5): один список для «🧭 Идти к…» на карте и шага «Идти» в АФК —
// центр стартовой зоны, постройки и стройки рода (по всему миру), метки слайма, территории района.
// У каждого пункта — координаты клетки.

const coords = require('../sim/coords');
const world = require('../repositories/world');
const waypoints = require('../services/waypointService');
const { bearing } = require('./map-describe');
const { buildingLabel } = require('./building-view');

const pick = (lang, ru, en) => (lang === 'en' ? (en || ru) : (ru || en));

/** «территория · ландшафт (q, r)» или «имя метки (q, r)». */
function placeName(ctx, c) {
  if (c.name) return `${c.name} (${coords.text(c)})`;
  return `${pick(ctx.lang, c.name_ru, c.name_en) || '—'} · ${ctx.t(`terrain.${c.terrain || 'field'}`)} (${coords.text(c)})`;
}

/**
 * Режим для незрячих (GDD §8.4): « — на северо-восток, шагов: 7» от клетки слайма; иначе и без клетки — ''.
 */
function wayTo(ctx, slime, cell) {
  return ctx.accessible && cell ? ` — ${bearing(ctx.t, slime, cell)}` : '';
}

/**
 * Пункты списка: { key, label } — key: start | b<id> | m<id> | t<id>.
 */
async function gotoTargets(db, ctx, slime) {
  const out = [];
  const spawn = await world.getSpawnCell(db);
  out.push({ key: 'start', label: `${ctx.t('slime.goto_starter')}${spawn ? ` (${coords.text(spawn)})` : ''}${wayTo(ctx, slime, spawn)}` });
  for (const b of await waypoints.houseBuildings(db, slime.house_id)) {
    const kind = buildingLabel(ctx, b, { html: false });
    out.push({ key: `b${b.id}`, label: ctx.t(b.status === 'site' ? 'slime.goto_site' : 'slime.goto_building', { kind, ...coords.params(b) }) + wayTo(ctx, slime, b) });
  }
  for (const w of await waypoints.list(db, slime.house_id)) out.push({ key: `m${w.id}`, label: `📍 ${placeName(ctx, w)}${wayTo(ctx, slime, w)}` });
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  for (const tr of await world.listTerritoriesOfDistrict(db, cell.district_id)) {
    const c = await world.getTerritoryCenterCell(db, tr.id);
    out.push({ key: `t${tr.id}`, label: `${pick(ctx.lang, tr.name_ru, tr.name_en)}${c ? ` (${coords.text(c)})` : ''}${wayTo(ctx, slime, c)}` });
  }
  return out;
}

module.exports = { gotoTargets, placeName, wayTo };
