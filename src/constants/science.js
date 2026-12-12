'use strict';

// Наука страны (GDD §3.10; техдизайн слоя 9, §4). Стартовые значения.

const KNOWLEDGE = Object.freeze({
  conquest:         { branch: 'war', tier: 1 },          // повод «завоевание» — соседу
  fortifications:   { branch: 'war', tier: 2 },          // осада усадеб страны −⅓ урона
  tax_law:          { branch: 'rule', tier: 1 },         // налог вассалам до 30 %
  complex_behavior: { branch: 'rule', tier: 2 },         // +1 сценарий, +2 шага в АФК
  big_storage:      { branch: 'economy', tier: 1 },      // склад рода 90 ячеек
  building_up:      { branch: 'economy', tier: 2 },      // лимит построек +1
  copper_casting:   { branch: 'craft', tier: 1 },        // рецепт медного меча (было «Бронзовое литьё»)
  mastery:          { branch: 'craft', tier: 2 }         // мастерские: +2 к качеству
});

const SCIENCE = Object.freeze({
  cost: { 1: 30, 2: 60 },
  research: { minutes: 60, base: 1, perPractice: 1 / 20 },
  lossOnDestroy: 0.25,
  effects: {
    fortificationsFactor: 2 / 3,
    taxMax: { base: 20, tax_law: 30 },
    behaviorBonus: { scenarios: 1, steps: 2 },
    storageSlots: 90,
    extraBuildings: 1,
    masteryQuality: 2
  }
});

module.exports = { KNOWLEDGE, SCIENCE };
