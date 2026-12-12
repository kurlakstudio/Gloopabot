'use strict';

// Read-модель АФК (GDD §3.5, §13.8): действия по пути новичка и лимитам; проверка шагов с сайта —
// только значения из списков мастера.

const { afkActions, scenarioView } = require('../../src/views/afkView');
const { validateStep, validateSteps } = require('../../src/sim/behaviorSteps');
const { unlockedFor } = require('../../src/views/slimeView');

const all = () => true;
const mastered = new Set(['foraging']);
const sc = (id, steps, extra = {}) => scenarioView({ id, name: id, enabled: false, steps, refine: { repeat: true } , ...extra }, 0, {}, mastered, null);

describe('afkActions', () => {
  const limits = { scenarios: 2, steps: 4 };
  const presets = [{ key: 'forage_eat', resource: 'berries', missing: [] }];

  test('выключен — afk_on; включён — afk_off; сценарии, шаги и реакции по лимитам', () => {
    const scenarios = [sc('a', [{ type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } }])];
    const names = afkActions({ afk: false }, { scenarios, limits, presets }, all).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['afk_on', 'scenario_add', 'scenario_toggle', 'scenario_delete', 'scenario_rename', 'scenario_repeat', 'step_add', 'step_delete', 'scenario_stop_hp', 'scenario_seasons', 'scenario_stock', 'reaction']));
    expect(names).not.toContain('scenario_up'); // первый — выше некуда
    expect(afkActions({ afk: true }, { scenarios, limits, presets }, all)[0]).toEqual({ name: 'afk_off' });
    const full = [scenarios[0], { ...sc('b', [1, 2, 3, 4].map(() => ({ type: 'eat' }))), index: 1 }];
    const n2 = afkActions({ afk: false }, { scenarios: full, limits, presets }, all);
    expect(n2.some((a) => a.name === 'scenario_add')).toBe(false);
    expect(n2.some((a) => a.name === 'step_add' && a.id === 'b')).toBe(false);
    expect(n2.some((a) => a.name === 'scenario_up' && a.id === 'b')).toBe(true);
  });

  test('путь новичка: на шаге «scenario» — только сценарии без порога/сезонов/склада и без включения; выключить — всегда', () => {
    let t = { steps: {} };
    const tutorialSim = require('../../src/sim/tutorial');
    for (const step of ['name', 'gather', 'eat', 'master']) t = tutorialSim.complete(t, step, new Date()).tutorial;
    const unlocked = unlockedFor({ tutorial: t });
    const names = afkActions({ afk: false }, { scenarios: [sc('a', [])], limits, presets }, unlocked).map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['scenario_add', 'scenario_toggle', 'step_add']));
    for (const hidden of ['afk_on', 'scenario_stop_hp', 'scenario_seasons', 'scenario_stock', 'reaction']) expect(names).not.toContain(hidden);
    expect(afkActions({ afk: true }, { scenarios: [], limits, presets }, unlockedFor({ tutorial: null }))).toEqual([{ name: 'afk_off' }]);
  });

  test('scenarioView: шаги с замком по навыку, порог, сезоны, склад, текущий шаг', () => {
    const v = scenarioView({
      id: 'x', name: 'X', enabled: true, steps: [{ type: 'gather', resource: 'berries', until: { kind: 'full' } }, { type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'counter' }],
      refine: { repeat: false, stop_if: [{ field: 'hp_pct', op: '<', n: 50 }], start_if: [{ field: 'season', seasons: ['spring'] }, { field: 'stock_count', item: 'wood', op: '<', n: 20 }] }
    }, 1, {}, mastered, { scenario_id: 'x', step: 1 });
    expect(v).toMatchObject({ index: 1, repeat: false, stopHp: 50, seasons: ['spring'], stock: { item: 'wood', op: '<', n: 20 }, missing: ['hunting'], current: { step: 1 } });
    expect(v.steps.map((s) => s.locked)).toEqual([false, true]);
  });
});

describe('validateStep', () => {
  test('шаги с кнопок бота проходят как есть', () => {
    expect(validateStep({ type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } })).toEqual({ type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } });
    expect(validateStep({ type: 'craft', recipe: 'flatbread', until: { kind: 'materials' } })).toEqual({ type: 'craft', recipe: 'flatbread', until: { kind: 'materials' } });
    expect(validateStep({ type: 'hunt', until: { kind: 'wins', n: '3' }, tactic: 'melee' })).toEqual({ type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'melee' });
    expect(validateStep({ type: 'go', target: { kind: 'building', id: '7' } })).toEqual({ type: 'go', target: { kind: 'building', id: 7 } });
    expect(validateStep({ type: 'go', target: { kind: 'origin', id: 5 } })).toEqual({ type: 'go', target: { kind: 'origin' } });
    expect(validateStep({ type: 'sell', resource: 'berries', n: 10, coin: 'coin_copper', price: 5 })).toMatchObject({ type: 'sell', price: 5 });
    expect(validateStep({ type: 'city', role: 'guard' })).toEqual({ type: 'city', role: 'guard', until: { kind: 'times', n: 3 } });
    expect(validateSteps([{ type: 'go', target: { kind: 'building', id: 1 } }, { type: 'deliver' }, { type: 'build' }])).toHaveLength(3);
  });

  test('чужие значения — bad_step: число не из списка, снаряжение на продажу, неизвестный тип, лишние поля отбрасываются', () => {
    expect(() => validateStep({ type: 'gather', resource: 'berries', until: { kind: 'count', n: 999 } })).toThrow('bad_step');
    expect(() => validateStep({ type: 'gather', resource: 'gold', until: { kind: 'full' } })).toThrow('bad_step');
    expect(() => validateStep({ type: 'sell', resource: 'club', n: 5, coin: 'coin_copper', price: 1 })).toThrow('bad_step');
    expect(() => validateStep({ type: 'sell', resource: 'berries', n: 5, coin: 'coin_copper', price: 4 })).toThrow('bad_step');
    expect(() => validateStep({ type: 'dance' })).toThrow('bad_step');
    expect(() => validateStep({ type: 'go', target: { kind: 'building' } })).toThrow('bad_step');
    expect(() => validateSteps([])).toThrow('bad_step');
    expect(validateStep({ type: 'eat', evil: true })).toEqual({ type: 'eat' });
    expect(validateStep({ type: 'store', resource: 'berries' })).toEqual({ type: 'store', resource: 'all' });
  });
});
