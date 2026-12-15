'use strict';

// /admin_chronicle — пример записи летописи о клетке выбранного слайма (GDD §8.2.3): на стенде
// летопись в группу не шлётся, а проверить приписку страны (« (страна «…»)») надо. Ничего не пишет.

const world = require('../repositories/world');
const realm = require('../repositories/realm');
const worldFeed = require('./worldFeedService');
const { translate } = require('../locales');
const { renderFeed } = require('../worker/sender');

/**
 * Аргументы: пусто — территория клетки выбранного слайма; число — id территории.
 * @returns {{ territoryId: number|null } | null} null — неверный аргумент
 */
function parseChronicleArgs(arg) {
  const a = String(arg || '').trim();
  if (!a) return { territoryId: null };
  return /^\d+$/.test(a) ? { territoryId: Number(a) } : null;
}

/**
 * Летопись «род слайма заложил усадьбу» на территории (territoryId или клетки слайма) — тем же
 * путём, что и в группу.
 * @returns {{ ok: true, text: string } | { ok: false, reason: 'no_territory' }}
 */
async function previewChronicle(db, slime, lang, { territoryId = null } = {}, random = Math.random) {
  let t = null;
  if (territoryId) {
    const { rows: [r] } = await db.query('SELECT id, name_ru, name_en FROM territories WHERE id = $1', [territoryId]);
    t = r || null;
  } else {
    const cell = await world.getCellInfo(db, slime.q, slime.r);
    t = cell?.territory_id ? { id: cell.territory_id, name_ru: cell.territory_ru, name_en: cell.territory_en } : null;
  }
  if (!t) return { ok: false, reason: 'no_territory' };
  const event = 'site_started';
  const payload = await worldFeed.buildPayload(db, {
    event, section: 'build',
    localized: { territory: { ru: t.name_ru, en: t.name_en } },
    place: { territoryId: t.id },
    params: { house: await realm.houseLabelParam(db, slime.house_id, { html: true }) },
    keys: { kind: 'building.manor' }
  });
  const pool = translate(lang, `feed_joke.${event}`);
  const i = Math.floor(random() * (Array.isArray(pool) ? pool.length : 1));
  return { ok: true, text: renderFeed({ ...payload, lang, joke: { key: `feed_joke.${event}`, i } }) };
}

module.exports = { parseChronicleArgs, previewChronicle };
