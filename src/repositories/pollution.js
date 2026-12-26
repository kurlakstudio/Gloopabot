'use strict';

// Загрязнение (GDD §3.9.9) — не хранится: считается по действующим перерабатывающим постройкам рядом.

const { BUILDINGS, PROCESSING_KINDS } = require('../constants/buildings');

const MAX_RADIUS = Math.max(...PROCESSING_KINDS.map((k) => BUILDINGS[k].pollution.radius));
const perKind = (value) => `CASE pb.kind ${PROCESSING_KINDS.map((k) => `WHEN '${k}' THEN ${value(BUILDINGS[k].pollution)}`).join(' ')} END`;

/**
 * SQL-выражение: загрязнение клетки по монстрам — { монстр: доля встреч }; доли соседних построек
 * складываются (предел 100 % на всех — в combat.pickMonster). Чисто — {}.
 * @param {string} cell алиас таблицы cells в запросе
 */
function pollutionSql(cell) {
  return `(SELECT COALESCE(jsonb_object_agg(p.monster, p.share), '{}'::jsonb) FROM (
            SELECT ${perKind((p) => `'${p.monster}'`)} AS monster, SUM(${perKind((p) => Number(p.share))}) AS share FROM buildings pb
             WHERE pb.status = 'active' AND pb.kind IN (${PROCESSING_KINDS.map((k) => `'${k}'`).join(', ')})
               AND pb.q BETWEEN ${cell}.q - ${MAX_RADIUS} AND ${cell}.q + ${MAX_RADIUS}
               AND pb.r BETWEEN ${cell}.r - ${MAX_RADIUS} AND ${cell}.r + ${MAX_RADIUS}
               AND GREATEST(abs(pb.q - ${cell}.q), abs(pb.r - ${cell}.r), abs(pb.q + pb.r - ${cell}.q - ${cell}.r)) <= ${perKind((p) => Number(p.radius))}
             GROUP BY 1) p)`;
}

module.exports = { pollutionSql };
