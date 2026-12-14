'use strict';

// Спрайты объектов сцены для сайта (docs/tech/web-client.md §3.5): браузер рисует объекты окрестности
// сам — поверх слоя земли — и анимирует их. Картинку объекта по-прежнему рисует серверный рендерер
// (renderObjectSprite: тот же контур, сезонная окраска, запасные фигуры), а адрес спрайта целиком
// описывает, что рисовать: его собирает read-модель (spriteQuery), разбирает роут (parseSpriteQuery).

const { SEASON_LOOK } = require('../constants/map-render');

const TYPES = new Set(['slime', 'building', 'decor', 'monster', 'boss']);
// Ключ ассета: папка/имя (buildings/site/farm — две папки), только строчные латинские, цифры и «_».
const ASSET_RE = /^[a-z0-9_]+(\/[a-z0-9_]+){0,2}$/;
const SIZE_MIN = 4;
const SIZE_MAX = 400;
const PARTS = new Set(['body', 'shadow']);

/**
 * Строка запроса спрайта объекта сцены (без «?»). Сезон — только у декора: остальные ассеты не
 * перекрашиваются, и у них один спрайт на весь год (меньше разных адресов — лучше кеш).
 * @param {object} o — объект сцены (mapScene: type, asset, size, fallbackAsset, young, rare, overlay)
 * @param {string|null} season
 * @param {'body'|'shadow'} part
 */
function spriteQuery(o, season, part = 'body') {
  const p = new URLSearchParams();
  p.set('t', o.type);
  p.set('a', o.asset);
  p.set('h', String(Math.round(o.size)));
  if (o.fallbackAsset) p.set('f', o.fallbackAsset);
  if (o.young) p.set('y', '1');
  if (o.rare) p.set('r', '1');
  if (o.overlay) p.set('o', o.overlay);
  if (o.type === 'decor' && season) p.set('s', season);
  if (part !== 'body') p.set('p', part);
  return p.toString();
}

/**
 * Разобрать запрос спрайта (req.query) — с проверкой каждого поля: адрес приходит от клиента.
 * @returns {{spec: {type, asset, size, fallbackAsset, young, rare, overlay, season}, part, key}|null}
 *   key — каноническая строка для кеша; null — запрос неверный.
 */
function parseSpriteQuery(q) {
  const str = (v) => (typeof v === 'string' ? v : null);
  const type = str(q.t);
  const asset = str(q.a);
  const size = Number(str(q.h));
  const fallbackAsset = str(q.f);
  const overlay = str(q.o);
  const season = str(q.s);
  const part = str(q.p) || 'body';
  if (!TYPES.has(type) || !asset || !ASSET_RE.test(asset)) return null;
  if (!Number.isInteger(size) || size < SIZE_MIN || size > SIZE_MAX) return null;
  if (fallbackAsset && !ASSET_RE.test(fallbackAsset)) return null;
  if (overlay && !ASSET_RE.test(overlay)) return null;
  if (season && !Object.prototype.hasOwnProperty.call(SEASON_LOOK, season)) return null;
  if (!PARTS.has(part)) return null;
  const spec = {
    type, asset, size, fallbackAsset: fallbackAsset || null, young: q.y === '1', rare: q.r === '1',
    overlay: overlay || null, season: type === 'decor' ? season || null : null
  };
  return { spec, part, key: spriteQuery(spec, spec.season, part) };
}

module.exports = { spriteQuery, parseSpriteQuery, ASSET_RE };
