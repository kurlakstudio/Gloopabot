// Указы правителя (GDD §3.15): ступень «Указ» в лестнице АФК и самоиграйки, строка на экранах,
// строка в сводке. Решения — чистые функции.

const behavior = require('../../src/sim/behavior');
const autoplay = require('../../src/sim/autoplay');
const digest = require('../../src/sim/digest');
const { decreeLineOf, decreeAbout } = require('../../src/handlers/decree-view');
const { translate } = require('../../src/locales');
const { AFK } = require('../../src/constants/afk');
const { DECREES } = require('../../src/constants/decrees');

const NOW = new Date('2026-12-18T12:00:00Z');
const fed = ['berries', 'fried_fish', 'baked_mushrooms'].map((food) => ({ food, eaten_at: NOW.toISOString() }));

/** Мир слайма для behavior.decide(): сыт, здоров, на лугу (0, 0). */
function world(over = {}) {
  return {
    behavior: { scenarios: [] }, afkState: null, hpPct: 100, fatigue: 0, foodSlots: fed,
    q: 0, r: 0, cell: { terrain: 'meadow', is_starter_zone: false, region_key: 'mid' },
    inventory: [], counts: {}, equipped: [], mastered: new Set(['foraging']), targets: {}, now: NOW, ...over
  };
}

const playerScenario = { id: 's1', name: 'Ягоды', enabled: true, steps: [{ type: 'gather', resource: 'berries', until: { kind: 'count', n: 10 } }], refine: { repeat: true } };

/** Сценарий указа «Стройматериалы»: глина на клетке (2, 0), склад на (0, 0). */
function clayDecree() {
  const id = 'decree:materials:clay:2,0:5';
  return {
    kind: 'materials',
    scenario: {
      id, name: 'decree:materials', enabled: true, refine: { repeat: true },
      steps: [{ type: 'go', target: { kind: 'decree' } }, { type: 'gather', resource: 'clay', until: { kind: 'full' } }, { type: 'go', target: { kind: 'decree' } }, { type: 'store', resource: 'clay' }]
    },
    targets: { [`${id}:0`]: { q: 2, r: 0 }, [`${id}:2`]: { q: 0, r: 0 } }
  };
}

describe('ступень «Указ» в АФК (GDD §3.15.2)', () => {
  test('указ выше сценариев игрока: слайм идёт на клетку указа, а не собирает ягоды', () => {
    const decree = clayDecree();
    const d = behavior.decide(world({ behavior: { scenarios: [playerScenario] }, decree, targets: decree.targets }));
    expect(d.action).toEqual({ type: 'move', to: { q: 2, r: 0 } });
    expect(d.decree).toBe(true);
    expect(d.state.scenario_id).toBe(decree.scenario.id);
  });

  test('без указа — как раньше (регрессия): сценарий игрока', () => {
    const d = behavior.decide(world({ behavior: { scenarios: [playerScenario] } }));
    expect(d.action).toEqual({ type: 'gather', resource: 'berries' });
    expect(d.decree).toBeUndefined();
    expect(d.decreeFailed).toBeUndefined();
  });

  test('сценарий игрока, прерванный указом, начинается заново; снятый указ — сценарий игрока', () => {
    const decree = clayDecree();
    const midPlayer = { scenario_id: 's1', step: 0, started: 3, acted: true };
    const d = behavior.decide(world({ behavior: { scenarios: [playerScenario] }, afkState: midPlayer, decree, targets: decree.targets }));
    expect(d.decree).toBe(true);
    // Указ отменили, а в состоянии — шаг указа: слайм возвращается к своему сценарию.
    const back = behavior.decide(world({ behavior: { scenarios: [playerScenario] }, afkState: d.state }));
    expect(back.action).toEqual({ type: 'gather', resource: 'berries' });
    expect(back.state.scenario_id).toBe('s1');
  });

  test('неосвоенное — указ пропускается молча, слайм идёт к своим сценариям', () => {
    const decree = clayDecree();
    const d = behavior.decide(world({ behavior: { scenarios: [playerScenario] }, mastered: new Set(['woodcutting']), decree, targets: decree.targets }));
    expect(d.decree).toBeUndefined();
    expect(d.decreeFailed).toBe(true);
    expect(d.note).toBeNull();
  });

  test('указ не вышел по дороге (нет пути) — молча к сценариям игрока, с пометкой «пропустить»', () => {
    const decree = clayDecree();
    const stuck = { scenario_id: decree.scenario.id, step: 0, started: 1, acted: true };
    const d = behavior.decide(world({ behavior: { scenarios: [playerScenario] }, afkState: stuck, decree, targets: decree.targets }));
    expect(d.action).toEqual({ type: 'gather', resource: 'berries' });
    expect(d.decreeFailed).toBe(true);
    expect(d.note).toBeNull(); // GDD §3.15.4: без уведомлений
  });

  test('сон, еда и смена — выше указа', () => {
    const decree = clayDecree();
    expect(behavior.decide(world({ decree, targets: decree.targets, fatigue: AFK.sleepAtFatigue })).action.type).toBe('sleep');
    const hungry = world({ decree, targets: decree.targets, foodSlots: [], inventory: [{ id: 9, type_key: 'berries', quantity: 1 }] });
    expect(behavior.decide(hungry).action).toEqual({ type: 'eat', itemId: 9 });
    const worker = behavior.decide(world({ decree, targets: decree.targets, work: { q: 5, r: 5, left: 60 } }));
    expect(worker.action).toMatchObject({ type: 'move', toWork: true });
    expect(worker.decree).toBeUndefined();
  });

  test('«📍 Сбор»: идти к месту сбора, на месте — стоять и перепроверять', () => {
    const go = behavior.decide(world({ decree: { kind: 'rally', rally: { q: 3, r: -1 } } }));
    expect(go.action).toEqual({ type: 'move', to: { q: 3, r: -1 }, toRally: true });
    expect(go.decree).toBe(true);
    expect(behavior.isDecreeScenario(go.state.scenario_id)).toBe(true);
    const stay = behavior.decide(world({ q: 3, r: -1, decree: { kind: 'rally', rally: { q: 3, r: -1 } } }));
    expect(stay.action).toEqual({ type: 'wait', minutes: DECREES.rallyRecheckMinutes, rally: true });
    expect(stay.decree).toBe(true);
  });

  describe('«📍 Сбор»: на месте — свои сценарии АФК, не уходя с клетки (пожелание владельца 2027-01-02)', () => {
    const rally = { kind: 'rally', rally: { q: 3, r: -1 } };
    const goScenario = { id: 's0', name: 'К складу', enabled: true, steps: [{ type: 'go', target: { kind: 'waypoint', id: 1 } }, { type: 'gather', resource: 'berries', until: { kind: 'count', n: 10 } }], refine: { repeat: true } };
    const away = { 's0:0': { q: 9, r: 9 } };

    test('сценарию не надо уходить — слайм делает его на месте сбора', () => {
      const d = behavior.decide(world({ q: 3, r: -1, decree: rally, behavior: { scenarios: [playerScenario] } }));
      expect(d.action).toEqual({ type: 'gather', resource: 'berries' });
      expect(d.scenarioId).toBe('s1');
      expect(d.decree).toBeUndefined();
      expect(d.state.scenario_id).toBe('s1');
      // следующий круг: состояние сценария сохраняется, слайм продолжает
      const next = behavior.decide(world({ q: 3, r: -1, decree: rally, behavior: { scenarios: [playerScenario] }, afkState: d.state }));
      expect(next.action).toEqual({ type: 'gather', resource: 'berries' });
    });

    test('сценарию надо уйти — пропущен, берётся следующий; уйти надо всем — стоит', () => {
      const both = behavior.decide(world({ q: 3, r: -1, decree: rally, targets: away, behavior: { scenarios: [goScenario, playerScenario] } }));
      expect(both.action).toEqual({ type: 'gather', resource: 'berries' });
      expect(both.scenarioId).toBe('s1');
      const only = behavior.decide(world({ q: 3, r: -1, decree: rally, targets: away, behavior: { scenarios: [goScenario] } }));
      expect(only.action).toEqual({ type: 'wait', minutes: DECREES.rallyRecheckMinutes, rally: true });
      expect(only.decree).toBe(true);
    });

    test('в пути к месту сбора сценарии не берутся; самоиграйка (decreeOnly) на месте — стоит, как раньше', () => {
      const go = behavior.decide(world({ decree: rally, behavior: { scenarios: [playerScenario] } }));
      expect(go.action).toMatchObject({ type: 'move', toRally: true });
      const auto = behavior.decide(world({ q: 3, r: -1, decree: rally, decreeOnly: true, behavior: { scenarios: [playerScenario] } }));
      expect(auto.action).toEqual({ type: 'wait', minutes: DECREES.rallyRecheckMinutes, rally: true });
    });

    test('ягоды на клетке не растут — сценарий не вышел, слайм стоит по указу', () => {
      const d = behavior.decide(world({ q: 3, r: -1, cell: { terrain: 'hills', is_starter_zone: false, region_key: 'mid' }, decree: rally, behavior: { scenarios: [playerScenario] } }));
      expect(d.action).toEqual({ type: 'wait', minutes: DECREES.rallyRecheckMinutes, rally: true });
    });
  });

  test('«🏗 Стройка»: сдать на ремонт — один раз за проход, после дороги к постройке', () => {
    const id = 'decree:build:repair:d:7';
    const decree = {
      kind: 'build', targets: {},
      scenario: { id, name: 'decree:build', enabled: true, refine: { repeat: true }, steps: [{ type: 'go', target: { kind: 'decree' } }, { type: 'restore', buildingId: 7 }] }
    };
    const targets = { [`${id}:0`]: { q: 1, r: 0 } };
    const walk = behavior.decide(world({ decree, targets }));
    expect(walk.action).toEqual({ type: 'move', to: { q: 1, r: 0 } });
    const here = behavior.decide(world({ decree, targets, q: 1, afkState: walk.state }));
    expect(here).toMatchObject({ decree: true, action: { type: 'restore', buildingId: 7 } });
  });

  test('decreeOnly (самоиграйка): сон и еду не решает — только указ', () => {
    const decree = clayDecree();
    const d = behavior.decide(world({ decreeOnly: true, fatigue: AFK.sleepAtFatigue, foodSlots: [], decree, targets: decree.targets }));
    expect(d.action).toEqual({ type: 'move', to: { q: 2, r: 0 } });
    expect(d.decree).toBe(true);
  });
});

describe('указ в самоиграйке (GDD §3.15.2)', () => {
  const aw = (over = {}) => ({
    fatigue: 0, hpPct: 100, foodSlots: fed, inventory: [], counts: {}, gatherHere: ['berries'], steps: [{ q: 1, r: 0 }],
    shelter: null, here: { q: 0, r: 0 }, reactions: undefined, now: NOW, nextWanderAt: null, rng: { next: () => 0 }, ...over
  });

  test('указ — до характера, после сна и еды', () => {
    const decree = { action: { type: 'move', to: { q: 2, r: 0 } } };
    expect(autoplay.decide('glutton', aw({ decree }))).toEqual({ action: { type: 'move', to: { q: 2, r: 0 } }, decree: true });
    expect(autoplay.decide('glutton', aw({ decree, fatigue: AFK.sleepAtFatigue })).action.type).toBe('sleep');
    const hungry = aw({ decree, foodSlots: [], inventory: [{ id: 3, type_key: 'berries', quantity: 1, quality: 3 }] });
    expect(autoplay.decide('glutton', hungry).action).toEqual({ type: 'eat', itemId: 3 });
  });

  test('без указа — характер (регрессия)', () => {
    expect(autoplay.decide('glutton', aw({ foodSlots: [] })).action).toEqual({ type: 'gather', resource: 'berries' });
  });

  test('смена — выше указа', () => {
    const d = autoplay.decide('glutton', aw({ decree: { action: { type: 'wait', minutes: 30 } }, work: { q: 4, r: 4, left: 60 } }));
    expect(d).toMatchObject({ action: { type: 'move', toWork: true }, work: true });
  });
});

describe('строка указа на экранах (GDD §3.15.4)', () => {
  const ctx = (lang) => ({ t: (k, p) => translate(lang, k, p) });

  test('выполняет, пропускает с причиной, вне указов, ручная игра, место сбора', () => {
    const t = ctx('ru');
    expect(decreeLineOf(t, null)).toBeNull();
    expect(decreeLineOf(t, { kind: 'build', status: 'busy' })).toBe('📜 Указ: 🏗 Стройка — выполняет');
    expect(decreeLineOf(t, { kind: 'food', status: 'skip', reason: 'no_storage' })).toBe('📜 Указ: 🍖 Еда — пропускает: на земле страны нет склада');
    expect(decreeLineOf(t, { kind: 'materials', status: 'exempt' })).toContain('🙉 вне указов');
    expect(decreeLineOf(t, { kind: 'build', status: 'manual' })).toContain('АФК');
    expect(decreeLineOf(t, { kind: 'rally', point: { q: 2, r: -1 }, status: 'ready' })).toMatch(/^📜 Указ: 📍 Сбор \(клетка /);
    expect(decreeLineOf(ctx('en'), { kind: 'materials', status: 'busy' })).toBe('📜 Decree: 🪵 Building materials — carrying it out');
  });

  test('«Сбор», слайм на месте — строка «занимается делами АФК здесь» (2027-01-02)', () => {
    const line = decreeLineOf(ctx('ru'), { kind: 'rally', point: { q: 2, r: -1 }, status: 'busy', here: true });
    expect(line).toMatch(/^📜 Указ: 📍 Сбор \(клетка .+\) — на месте сбора — занимается делами АФК здесь, не уходя/);
    expect(decreeLineOf(ctx('en'), { kind: 'rally', point: { q: 2, r: -1 }, status: 'busy', here: true })).toContain('doing AFK tasks right here');
    // в пути и прочие статусы — как раньше
    expect(decreeLineOf(ctx('ru'), { kind: 'rally', point: { q: 2, r: -1 }, status: 'busy' })).toMatch(/— выполняет$/);
    expect(decreeLineOf(ctx('ru'), { kind: 'rally', point: { q: 2, r: -1 }, status: 'ready' })).toContain('возьмётся, когда поспит');
    expect(decreeLineOf(ctx('ru'), { kind: 'food', status: 'busy' })).toBe('📜 Указ: 🍖 Еда — выполняет');
  });

  test('описание действующего указа: алгоритм по шагам, запас к цели, строка про пропуск (RU/EN)', () => {
    const t = ctx('ru');
    const build = decreeAbout(t, 'build', { sites: 2, broken: 1 });
    expect(build).toContain('Что делают:');
    expect(build).toContain(`не дальше ${DECREES.borderCells} клеток`);
    expect(build).toContain('4. Иначе добывает недостающее сам');
    expect(build).toContain('стройплощадок у рода — 2, построек под ремонт — 1');
    expect(build).toContain(`через ${DECREES.skipMinutes} мин`);
    expect(decreeAbout(t, 'food', { food: 40, goal: 100 })).toContain('еды на складах — 40/100');
    expect(decreeAbout(t, 'materials', { stock: { wood: 120, stone: 40, clay: 0 }, goal: 200 }))
      .toContain('🪵 Древесина 120/200 · 🪨 Камень 40/200 · 🧱 Глина 0/200');
    const rally = decreeAbout(t, 'rally', null);
    expect(rally).toContain(`раз в ${DECREES.rallyRecheckMinutes} мин`);
    expect(rally).toContain('не нужно уходить с клетки');
    expect(rally).not.toContain('Выше указа'); // у сбора нет пропуска
    expect(decreeAbout(t, 'food')).not.toContain('Сейчас'); // без запаса — без строки
    for (const kind of DECREES.kinds) {
      expect(decreeAbout(ctx('en'), kind)).toContain('What they do:');
      expect(decreeAbout(ctx('en'), kind)).not.toMatch(/decree\.[a-z_]|\{\{/);
    }
  });

  test('перерыв между указами выключен на время теста: nextIssueAt — null без запроса к базе (GDD §3.15.1)', async () => {
    const decreeService = require('../../src/services/decreeService');
    const db = { query: jest.fn(async () => ({ rows: [{ decree_changed_at: NOW }] })) };
    expect(DECREES.changeCooldownHours).toBe(0);
    expect(await decreeService.nextIssueAt(db, 1, NOW)).toBeNull();
    expect(db.query).not.toHaveBeenCalled();
  });

  test('справочник «Страна»: без перерыва — ни «0 ч», ни пустого шаблона', () => {
    const { guideView } = require('../../src/views/guideView');
    for (const lang of ['ru', 'en']) {
      const realm = guideView(lang).find((s) => s.key === 'realm').text;
      expect(realm).not.toMatch(/\{\{|в 0 ч|every 0 h/);
    }
  });

  test('у каждой причины пропуска есть текст на обоих языках', () => {
    for (const reason of ['bag_full', 'goal_reached', 'no_storage', 'storage_refused', 'no_place', 'no_sites', 'paused_sites', 'builder_skill', 'nothing_to_do', 'no_bosses']) {
      for (const lang of ['ru', 'en']) expect(translate(lang, `decree.reason_${reason}`)).not.toBe(`decree.reason_${reason}`);
    }
  });
});

describe('сводка рода: строка указа (GDD §3.15.4)', () => {
  const t = (k, p) => translate('ru', k, p);

  test('слаймы по указу и сданное — одной строкой на вид указа', () => {
    const entries = [
      { slime_id: 1, type: 'decree.acted', params: { kind: 'build', action: 'move' } },
      { slime_id: 1, type: 'decree.acted', params: { kind: 'build', action: 'deliver', moved: { wood: 20 } } },
      { slime_id: 2, type: 'decree.acted', params: { kind: 'build', action: 'deliver', moved: { wood: 5, stone: 3 } } }
    ];
    expect(digest.decreeLine(t, entries)).toBe('📜 по указу «🏗 Стройка»: слаймов — 2; сдано: 🪵 Древесина ×25, 🪨 Камень ×3');
    expect(digest.decreeLine(t, [{ slime_id: 1, type: 'gather.success', params: {} }])).toBeNull();
  });
});
