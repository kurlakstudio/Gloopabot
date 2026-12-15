'use strict';

// Чужие у твоих построек (GDD §6.3.3, решение владельца 2026-12-15).

const INTRUDERS = Object.freeze({
  /** К каким постройкам предупреждать о чужих: усадьба, склад рода, шалаш (их грабят разбоем). */
  alertKinds: Object.freeze(['manor', 'storage', 'hut']),
  /** Не чаще раза в столько минут (реальных) на пару «чужой слайм — род хозяина». */
  alertCooldownMinutes: 60
});

module.exports = { INTRUDERS };
