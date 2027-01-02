'use strict';

// /admin_mint [качество] — для проверки на стенде (пожелание владельца 2027-01-02: чеканка ×3 по качеству):
// у рода выбранного слайма — усадьба (как /admin_manor_hut) и готовый монетный двор на той же территории;
// на складе двора ровно 1 медный слиток и 1 дерево качества 1–5 (по умолчанию 1), больше ничего; выбранный
// слайм нанят на двор и стоит у него. Дальше /admin_shift и /admin_finish — круги смены: удачная попытка
// даёт качество × 3 монет в казну рода (GDD §3.9.9). Повтор — тот же двор и то же сырьё. Только свой живой
// свободный слайм; других родов не трогает.

const { placeProcessor } = require('./adminSmelterService');

const ADMIN_MINT_KIND = 'mint';
const ADMIN_MINT_RAW = Object.freeze({ copper_ingot: 1, wood: 1 });

/** Аргумент: пусто → 1, целое 1–5 → оно; иное → null (подсказка синтаксиса). */
function parseMintArgs(match) {
  const a = String(match || '').trim();
  if (!a) return 1;
  return /^[1-5]$/.test(a) ? Number(a) : null;
}

function placeMint(db, slimeId, quality, now = new Date()) {
  return placeProcessor(db, slimeId, now, { kind: ADMIN_MINT_KIND, raw: ADMIN_MINT_RAW, quality, rawAt: 'self' });
}

module.exports = { parseMintArgs, placeMint, ADMIN_MINT_KIND, ADMIN_MINT_RAW };
