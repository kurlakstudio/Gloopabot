'use strict';

// Куда можно пойти (GDD §15.5): один список для «🧭 Идти к…» на карте и шага «Идти» в АФК —
// центр стартовой зоны, постройки и стройки рода (по всему миру), метки слайма, территории района.
// У каждого пункта — координаты клетки.

const world = require('../repositories/world');
const waypoints = require('../services/waypointService');

const pick = (lang, ru, en) => (lang === 'en' ? (en || ru) : (ru || en));

/** «территория · ландшафт (q, r)» или «имя метки (q, r)». */
function placeName(ctx, c) {
  if (c.name) return `${c.name} (${c.q}, ${c.r})`;
  return `${pick(ctx.lang, c.name_ru, c.name_en) || '—'} · ${ctx.t(`terrain.${c.terrain || 'field'}`)} (${c.q}, ${c.r})`;
}

/**
 * Пункты списка: { key, label } — key: start | b<id> | m<id> | t<id>.
 */
async function gotoTargets(db, ctx, slime) {
  const out = [];
  const spawn = await world.getSpawnCell(db);
  out.push({ key: 'start', label: `${ctx.t('slime.goto_starter')}${spawn ? ` (${spawn.q}, ${spawn.r})` : ''}` });
  for (const b of await waypoints.houseBuildings(db, slime.house_id)) {
    const kind = ctx.t(`building.${b.kind}`);
    out.push({ key: `b${b.id}`, label: ctx.t(b.status === 'site' ? 'slime.goto_site' : 'slime.goto_building', { kind, q: b.q, r: b.r }) });
  }
  for (const w of await waypoints.list(db, slime.house_id)) out.push({ key: `m${w.id}`, label: `📍 ${placeName(ctx, w)}` });
  const cell = await world.getCellInfo(db, slime.q, slime.r);
  for (const tr of await world.listTerritoriesOfDistrict(db, cell.district_id)) {
    const c = await world.getTerritoryCenterCell(db, tr.id);
    out.push({ key: `t${tr.id}`, label: `${pick(ctx.lang, tr.name_ru, tr.name_en)}${c ? ` (${c.q}, ${c.r})` : ''}` });
  }
  return out;
}

module.exports = { gotoTargets, placeName };
