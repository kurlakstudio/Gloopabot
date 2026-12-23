'use strict';

// Чужие у твоих построек (GDD §6.3.3): хозяину — сообщение, что к его усадьбе, складу рода или
// шалашу идёт чужой слайм; разбойники, которые прямо сейчас грабят постройки рода.

const land = require('../repositories/land');
const world = require('../repositories/world');
const realm = require('../repositories/realm');
const events = require('../repositories/events');
const coords = require('../sim/coords');
const intruders = require('../sim/intruders');
const { slimeLabel } = require('../sim/slime-tag');
const { escapeHtml } = require('../utils/html');
const { rulerOf } = require('./knowledgeService');

/** Постройки, куда слайм ходит по праву: место работы и ночлег (в т. ч. снятая комната). */
async function ownRightBuildings(db, slimeId) {
  const { rows } = await db.query(
    `SELECT building_id FROM jobs WHERE slime_id = $1
     UNION SELECT building_id FROM shelters WHERE slime_id = $1`, [slimeId]
  );
  return new Set(rows.map((r) => Number(r.building_id)));
}

/**
 * Слайм отправился в путь к клетке target: хозяевам усадьбы, склада рода и шалаша там —
 * «👀 … идёт к твоей постройке», не чаще раза в час на пару «слайм — род». Не в стартовой зоне
 * и не о слаймах своей страны (решение владельца 2026-12-18).
 * @param {number} etaMs через сколько мс (реальных) слайм дойдёт
 * @returns {number} сколько родов предупреждено
 */
async function onRouteStart(db, slime, target, etaMs, now) {
  if (Number(slime.q) === Number(target.q) && Number(slime.r) === Number(target.r)) return 0;
  const here = await land.buildingsAt(db, target.q, target.r);
  const candidates = intruders.alertTargets(here, slime.house_id);
  if (!candidates.length) return 0;
  if ((await world.getCellInfo(db, target.q, target.r))?.is_starter_zone) return 0; // там не грабят
  const targets = intruders.alertTargets(here, slime.house_id, await ownRightBuildings(db, slime.id));
  const moverRuler = Number(await rulerOf(db, slime.house_id));
  let sent = 0;
  for (const b of targets) {
    if (Number(await rulerOf(db, b.house_id)) === moverRuler) continue; // своя страна — не чужой
    const { rows: [last] } = await db.query(
      'SELECT sent_at FROM intruder_alerts WHERE slime_id = $1 AND house_id = $2 FOR UPDATE', [slime.id, b.house_id]
    );
    if (!intruders.alertDue(last?.sent_at, now)) continue;
    await db.query(
      `INSERT INTO intruder_alerts (slime_id, house_id, sent_at) VALUES ($1, $2, $3)
       ON CONFLICT (slime_id, house_id) DO UPDATE SET sent_at = EXCLUDED.sent_at`, [slime.id, b.house_id, now]
    );
    const { rows: [house] } = await db.query('SELECT user_id FROM houses WHERE id = $1', [b.house_id]);
    if (!house) continue;
    await events.enqueueMessage(db, {
      chatId: house.user_id,
      payload: {
        key: 'intruders.approach',
        params: {
          name: escapeHtml(slimeLabel(slime)), house: await realm.houseLabelParam(db, slime.house_id, { html: true }),
          min: intruders.etaMinutes(etaMs), ...coords.params(b)
        },
        keys: { kind: `building.${b.kind}` },
        buttons: [{ key: 'holdings.btn_open', data: 'ho:o' }]
      }
    });
    sent += 1;
  }
  return sent;
}

/**
 * Кто сейчас грабит постройки buildingIds (GDD §6.3.3): Map id постройки → [{ slimeId, name,
 * emoji, houseId, houseName, endsAt }].
 */
async function raidersOf(db, buildingIds) {
  const out = new Map();
  const ids = [...new Set(buildingIds.map(Number))];
  if (!ids.length) return out;
  const { rows } = await db.query(
    `SELECT s.id, s.name, s.emoji, s.house_id, s.activity, h.name AS house_name
       FROM slimes s JOIN houses h ON h.id = s.house_id
      WHERE s.activity->>'type' = 'banditry' AND (s.activity->>'buildingId')::int = ANY($1::int[])
      ORDER BY s.id`, [ids]
  );
  for (const s of rows) {
    const id = Number(s.activity.buildingId);
    if (!out.has(id)) out.set(id, []);
    out.get(id).push({
      slimeId: Number(s.id), name: s.name, emoji: s.emoji || null, houseId: Number(s.house_id),
      houseName: s.house_name || null, endsAt: intruders.activityEndsAt(s.activity).toISOString()
    });
  }
  return out;
}

module.exports = { onRouteStart, raidersOf };
