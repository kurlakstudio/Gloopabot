'use strict';

/**
 * Источник игрока (GDD §12.1): параметр ссылки t.me/Gloopabot?start=<payload>.
 * Сейчас один источник — сайт afkslime.com: `site_<страница>` (например site_ru_hero, site_alpha_20261217).
 * Telegram пропускает в payload только A-Z a-z 0-9 _ - и не длиннее 64 символов.
 */

const SOURCES = { site: 'site' };
const PAYLOAD_RE = /^([a-z]+)_([A-Za-z0-9_-]{1,58})$/;

/**
 * @param {string} [payload] — текст после /start
 * @returns {{ source: string, slug: string } | null}
 */
function parseStartPayload(payload) {
  const m = String(payload || '').trim().match(PAYLOAD_RE);
  if (!m || !SOURCES[m[1]]) return null;
  return { source: SOURCES[m[1]], slug: m[2].toLowerCase() };
}

module.exports = { parseStartPayload, SOURCES };
