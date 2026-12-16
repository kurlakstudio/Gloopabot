'use strict';

// Навык «Бегство» (GDD §3.12.3, §5.2; пожелание игрока 2026-12-16): шанс сбежать 50 % + 1 п. п.
// за 10 практики, не выше 80 %; навык — боевая база.

const combat = require('../../src/sim/combat');
const { COMBAT } = require('../../src/constants/monsters');
const { SKILLS } = require('../../src/constants/skills');
const { SECTIONS } = require('../../src/views/guideView');
const { translate } = require('../../src/locales');

const rng = (x) => ({ next: () => x });

describe('навык «Бегство»', () => {
  test('шанс: 50 % без практики, +1 п. п. за 10 практики, потолок 80 %', () => {
    expect(combat.fleeChance(0)).toBeCloseTo(0.5);
    expect(combat.fleeChance(20)).toBeCloseTo(0.52);
    expect(combat.fleeChance(100)).toBeCloseTo(0.6);
    expect(combat.fleeChance(300)).toBeCloseTo(0.8);
    expect(combat.fleeChance(1000)).toBeCloseTo(0.8);
    expect(combat.fleeChance(undefined)).toBeCloseTo(0.5);
    expect(combat.fleeChance(-5)).toBeCloseTo(0.5);
  });

  test('регрессия: tryFlee без практики — прежние 50 %', () => {
    expect(combat.tryFlee(rng(0.49))).toBe(true);
    expect(combat.tryFlee(rng(0.5))).toBe(false);
    expect(COMBAT.fleeChance).toBe(0.5);
  });

  test('практика поднимает шанс: 0,55 — неудача у новичка, удача при практике 100', () => {
    expect(combat.tryFlee(rng(0.55), 0)).toBe(false);
    expect(combat.tryFlee(rng(0.55), 100)).toBe(true);
    expect(combat.tryFlee(rng(0.85), 1000)).toBe(false);
  });

  test('навык — в боевой базе, у него есть имя на обоих языках', () => {
    expect(SKILLS.flee).toEqual({ branch: 'combat_core' });
    expect(translate('ru', 'skill.flee')).toBe('Бегство');
    expect(translate('en', 'skill.flee')).toBe('Flee');
  });

  test('справочник «Охота»: числа бегства из констант', () => {
    const params = SECTIONS.hunt();
    expect(params).toMatchObject({ flee: 50, fleeStep: 10, fleeMax: 80 });
    const ru = translate('ru', 'guide.text_hunt', params);
    expect(ru).toContain('Бегство удаётся в 50 % случаев, навык «Бегство» добавляет 1 п. п. за 10 практики, до 80 %');
    expect(translate('en', 'guide.text_hunt', params)).toContain('up to 80%');
  });
});
