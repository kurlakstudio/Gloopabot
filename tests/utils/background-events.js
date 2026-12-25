// Фоновые события, которые не относятся к проверке конкретного слоя: сводки, срок вдохновения,
// смена сезона. Их проверяют свои тесты (digest, inspiration, world); здесь — пустые обработчики,
// чтобы планировщик в тестах слоёв 1–3 не падал на них, когда часы промотаны вперёд.
const { DIGEST_EVENT } = require('../../src/services/digestService');
const { END_EVENT, WARN_EVENT } = require('../../src/services/inspirationService');
const { SEASON_EVENT } = require('../../src/services/worldService');
const { EXPIRE_EVENT } = require('../../src/services/tradeService');
const { LAND_CHECK_EVENT } = require('../../src/services/landService');
const { UPKEEP_EVENT } = require('../../src/services/houseService');
const questService = require('../../src/services/questService');
const { TURN_EVENT: PVP_TURN } = require('../../src/services/pvpService');
const { END_EVENT: AUCTION_END } = require('../../src/services/auctionService');
const { ALLIANCE_END_EVENT } = require('../../src/services/realmService');
const { TICK_EVENT: WAR_TICK } = require('../../src/services/warService');
const { TICK_EVENT: SETTLEMENT_TICK } = require('../../src/services/settlementService');
const { CHECK_EVENT: JOBS_CHECK } = require('../../src/services/jobService');
const { UPKEEP_EVENT: DECREE_UPKEEP } = require('../../src/services/decreeService');

const noop = async () => 'done';
const BACKGROUND_NOOP = Object.freeze({
  [DIGEST_EVENT]: noop, [END_EVENT]: noop, [WARN_EVENT]: noop, [SEASON_EVENT]: noop, [EXPIRE_EVENT]: noop, [LAND_CHECK_EVENT]: noop, [UPKEEP_EVENT]: noop, [questService.EXPIRE_EVENT]: noop, [PVP_TURN]: noop, [AUCTION_END]: noop, [WAR_TICK]: noop, [ALLIANCE_END_EVENT]: noop, [SETTLEMENT_TICK]: noop, [JOBS_CHECK]: noop, [DECREE_UPKEEP]: noop
});

module.exports = { BACKGROUND_NOOP };
