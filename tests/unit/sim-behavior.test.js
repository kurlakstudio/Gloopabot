const behavior = require('../../src/sim/behavior');
const { COMBAT } = require('../../src/constants/monsters');
const { PRESETS, AFK } = require('../../src/constants/afk');

const NOW = new Date('2026-12-08T12:00:00Z');

/** Мир слайма для decide(): по умолчанию сыт, здоров, на лугу стартовой зоны. */
function world(over = {}) {
  return {
    behavior: { scenarios: [] },
    afkState: null,
    hpPct: 100,
    fatigue: 0,
    foodSlots: [
      { food: 'berries', eaten_at: NOW.toISOString() },
      { food: 'fried_fish', eaten_at: NOW.toISOString() },
      { food: 'baked_mushrooms', eaten_at: NOW.toISOString() }
    ],
    q: 0, r: 0,
    cell: { terrain: 'meadow', is_starter_zone: true, region_key: 'mid' },
    inventory: [],
    counts: {},
    equipped: [],
    mastered: new Set(['foraging', 'hunting', 'cooking']),
    targets: {},
    now: NOW,
    ...over
  };
}

const scenario = (steps, refine = {}, extra = {}) => ({ id: 's1', name: 'Тест', enabled: true, steps, refine, ...extra });

describe('решение АФК: реакции, сон, еда (техдизайн слоя 3, §7)', () => {
  test('нечего делать — подумать позже', () => {
    expect(behavior.decide(world()).action).toEqual({ type: 'wait', minutes: AFK.idleRecheckMinutes });
  });

  test('усталость на пороге — спать', () => {
    expect(behavior.decide(world({ fatigue: AFK.sleepAtFatigue })).action.type).toBe('sleep');
  });

  test('пустой слот еды и есть еда — поесть лучшую', () => {
    const w = world({
      foodSlots: [],
      inventory: [{ id: 1, type_key: 'berries', quantity: 2 }, { id: 2, type_key: 'fried_fish', quantity: 1 }]
    });
    expect(behavior.decide(w).action).toEqual({ type: 'eat', itemId: 2 });
  });

  test('реакция «несвежая еда»: не есть ⚪ / ⚪ и 🟢 — такую еду АФК не трогает', () => {
    const inv = [{ id: 1, type_key: 'fried_fish', quantity: 1, quality: 1 }, { id: 2, type_key: 'berries', quantity: 1, quality: 2 }];
    const base = { foodSlots: [], inventory: inv };
    expect(behavior.decide(world(base)).action).toEqual({ type: 'eat', itemId: 1 }); // по умолчанию — ест всё
    const noPoor = world({ ...base, behavior: { scenarios: [], reactions: { badFood: { action: 'no_poor' } } } });
    expect(behavior.decide(noPoor).action).toEqual({ type: 'eat', itemId: 2 });
    const noBad = world({ ...base, behavior: { scenarios: [], reactions: { badFood: { action: 'no_bad' } } } });
    expect(behavior.decide(noBad).action.type).not.toBe('eat');
  });

  test('качество еды (GDD §3.5.2): лучшее — по бонусу с учётом качества; та же еда — стопка получше', () => {
    // 🟠 ягоды (15 × 1,5 = 22,5) лучше ⚪ рыбы (25 × 0,6 = 15).
    const w = world({
      foodSlots: [],
      inventory: [{ id: 1, type_key: 'berries', quantity: 2, quality: 5 }, { id: 2, type_key: 'fried_fish', quantity: 1, quality: 1 }]
    });
    expect(behavior.decide(w).action).toEqual({ type: 'eat', itemId: 1 });
    const same = world({
      foodSlots: [],
      inventory: [{ id: 3, type_key: 'berries', quantity: 5, quality: 1 }, { id: 4, type_key: 'berries', quantity: 1, quality: 2 }]
    });
    expect(behavior.decide(same).action).toEqual({ type: 'eat', itemId: 4 });
  });

  test('мало здоровья: сценарий прерван, отдых, уведомление', () => {
    const w = world({
      hpPct: 20,
      afkState: { scenario_id: 's1', step: 0, started: 1 },
      behavior: { scenarios: [scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }])] }
    });
    const d = behavior.decide(w);
    expect(d.action).toEqual({ type: 'wait', minutes: AFK.restMinutes });
    expect(d.state).toEqual({ resting: true });
    expect(d.note.key).toBe('afk.stopped_hp');
  });

  test('после остановки по здоровью отдыхает до 80 %, без повторных сообщений (баг 2026-12-08)', () => {
    const sc = [scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }])];
    // Поднялся чуть выше порога 30 % — всё ещё отдыхает и молчит.
    const mid = behavior.decide(world({ hpPct: 45, afkState: { resting: true }, behavior: { scenarios: sc } }));
    expect(mid.action).toEqual({ type: 'wait', minutes: AFK.restMinutes });
    expect(mid.state).toEqual({ resting: true });
    expect(mid.note).toBeNull();
    // Дошёл до 80 % — снова за дело.
    const back = behavior.decide(world({ hpPct: AFK.hpResumePct, afkState: { resting: true }, behavior: { scenarios: sc } }));
    expect(back.action).toEqual({ type: 'gather', resource: 'berries' });
    expect(back.state).toMatchObject({ scenario_id: 's1' });
  });
});

describe('сценарии: шаги, уточнения, приоритет', () => {
  test('заготовка «Собирать»: собирать ягоды, пока их меньше 20; отдельного шага «есть» нет', () => {
    const w = world({ behavior: { scenarios: [scenario(PRESETS.forage_eat.steps, { repeat: true })] } });
    const d = behavior.decide(w);
    expect(d.action).toEqual({ type: 'gather', resource: 'berries' });
    expect(d.state).toMatchObject({ scenario_id: 's1', step: 0, started: 1 });
    expect(PRESETS.forage_eat.steps.map((s) => s.type)).toEqual(['gather']);
  });

  test('шаг выполнен (ягод уже 20) — следующий шаг', () => {
    const w = world({
      foodSlots: [],
      behavior: { scenarios: [scenario(PRESETS.forage_eat.steps)] },
      inventory: [{ id: 7, type_key: 'berries', quantity: 20 }]
    });
    // Пустой слот еды: сначала потребность «еда» (до сценария).
    expect(behavior.decide(w).action).toEqual({ type: 'eat', itemId: 7 });
  });

  test('«Инструмент сломан → пропустить»: и когда топор исчез (GDD §3.13.1); без поломки — рубит руками', () => {
    const sc = scenario([{ type: 'gather', resource: 'wood', until: { kind: 'times', n: 5 } }], { repeat: true });
    const at = (over, action = 'skip') => behavior.decide(world({
      cell: { terrain: 'grove', is_starter_zone: true, region_key: 'mid' }, mastered: new Set(['woodcutting', 'foraging']),
      behavior: { scenarios: [sc], reactions: { toolBroken: { action } } }, ...over
    })).action.type;
    expect(at({})).toBe('gather');
    expect(at({ brokenTool: 'woodcutting' })).not.toBe('gather');
    expect(at({ brokenTool: 'woodcutting' }, 'continue')).toBe('gather');
    expect(at({ brokenTool: 'mining' })).toBe('gather');
    expect(at({ brokenTool: 'woodcutting', equipped: [{ type_key: 'stone_axe', durability: 9 }] })).toBe('gather');
    expect(at({ equipped: [{ type_key: 'stone_axe', durability: 0 }] })).not.toBe('gather');
  });

  test('«N раз»: после N запусков шаг завершён', () => {
    const sc = scenario([{ type: 'gather', resource: 'herbs', until: { kind: 'times', n: 2 } }]);
    const w = world({ behavior: { scenarios: [sc] }, afkState: { scenario_id: 's1', step: 0, started: 2, acted: true } });
    const d = behavior.decide(w);
    expect(d.action.type).toBe('wait'); // сценарий закончен, повтора нет
    expect(d.state).toBeNull();
  });

  test('повтор: сценарий начинается заново, если за проход что-то делал', () => {
    const sc = scenario([{ type: 'gather', resource: 'herbs', until: { kind: 'times', n: 1 } }], { repeat: true });
    const w = world({ behavior: { scenarios: [sc] }, afkState: { scenario_id: 's1', step: 1, started: 0, acted: true } });
    expect(behavior.decide(w).action).toEqual({ type: 'gather', resource: 'herbs' });
  });

  test('ресурса нет на клетке — сценарий остановлен с причиной', () => {
    const sc = scenario([{ type: 'gather', resource: 'mushrooms', until: { kind: 'times', n: 1 } }]);
    const d = behavior.decide(world({ behavior: { scenarios: [sc] } }));
    expect(d.note.key).toBe('afk.fail_not_here');
    expect(d.action.type).toBe('wait');
  });

  test('неосвоенный шаг — сценарий не запускается вовсе', () => {
    const sc = scenario([{ type: 'gather', resource: 'wood', until: { kind: 'times', n: 1 } }]);
    expect(behavior.missingMastery(sc, new Set(['foraging']))).toEqual(['woodcutting']);
    expect(behavior.decide(world({ behavior: { scenarios: [sc] } })).action.type).toBe('wait');
  });

  test('приоритет и «запускать, если»: первый подходящий сценарий', () => {
    const a = scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 1 } }],
      { start_if: [{ field: 'item_count', item: 'berries', op: '<', n: 5 }] }, { id: 'a' });
    const b = scenario([{ type: 'gather', resource: 'herbs', until: { kind: 'times', n: 1 } }], {}, { id: 'b' });
    const rich = world({ behavior: { scenarios: [a, b] }, inventory: [{ id: 1, type_key: 'berries', quantity: 9 }] });
    expect(behavior.decide(rich).action).toEqual({ type: 'gather', resource: 'herbs' });
    const poor = world({ behavior: { scenarios: [a, b] } });
    expect(behavior.decide(poor).action).toEqual({ type: 'gather', resource: 'berries' });
  });

  test('«остановить, если здоровье < 50 %» прерывает сценарий', () => {
    const sc = scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 9 } }],
      { stop_if: [{ field: 'hp_pct', op: '<', n: 50 }] });
    const d = behavior.decide(world({ hpPct: 40, behavior: { scenarios: [sc] }, afkState: { scenario_id: 's1', step: 0 } }));
    expect(d.note.key).toBe('afk.stopped_cond');
  });

  test('«Идти»: двигаться к цели, на месте — шаг выполнен', () => {
    const sc = scenario([{ type: 'go', target: { kind: 'starter' } }, { type: 'gather', resource: 'berries', until: { kind: 'times', n: 1 } }]);
    const far = world({ behavior: { scenarios: [sc] }, targets: { 's1:0': { q: 3, r: 0 } } });
    expect(behavior.decide(far).action).toEqual({ type: 'move', to: { q: 3, r: 0 } });
    const here = world({ behavior: { scenarios: [sc] }, targets: { 's1:0': { q: 0, r: 0 } } });
    expect(behavior.decide(here).action).toEqual({ type: 'gather', resource: 'berries' });
  });

  test('«Охотиться» с тактикой; полный инвентарь — стоп', () => {
    const sc = scenario([{ type: 'hunt', until: { kind: 'wins', n: 3 }, tactic: 'counter' }]);
    expect(behavior.decide(world({ behavior: { scenarios: [sc] } })).action).toEqual({ type: 'hunt', tactic: 'counter' });
    const full = Array.from({ length: 12 }, (_, i) => ({ id: i, type_key: ['berries', 'herbs', 'wild_grain', 'flax', 'mushrooms', 'reed', 'clay', 'wood', 'fish', 'stone', 'seaweed', 'copper_ore'][i], quantity: 1 }));
    const d = behavior.decide(world({ behavior: { scenarios: [sc] }, inventory: full }));
    expect(d.note.key).toBe('afk.fail_inventory_full');
  });
});

describe('тактика боя и лимиты', () => {
  test('«по повадке» бьёт любимый ход монстра', () => {
    expect(behavior.tacticAction('counter', 'block', COMBAT.beats)).toBe('melee');
    expect(behavior.tacticAction('counter', 'melee', COMBAT.beats)).toBe('ranged');
    expect(behavior.tacticAction('ranged', 'melee', COMBAT.beats)).toBe('ranged');
  });

  test('лимиты растут от освоенных навыков и вех', () => {
    expect(behavior.behaviorLimits([])).toEqual({ scenarios: 2, steps: 4 });
    const skills = [
      { skill: 'foraging', practice: 25, mastered_at: NOW },
      { skill: 'cooking', practice: 3, mastered_at: NOW },
      { skill: 'melee', practice: 60, mastered_at: NOW }
    ];
    const l = behavior.behaviorLimits(skills);
    expect(l.scenarios).toBe(4); // foraging, cooking — работа; melee не считается
    expect(l.steps).toBeGreaterThan(4);
  });

  test('«Сложное поведение» страны — +1 сценарий и +2 шага сверх потолка (слой 9c)', () => {
    expect(behavior.behaviorLimits([], { scenarios: 1, steps: 2 })).toEqual({ scenarios: 3, steps: 6 });
  });
});

describe('решение АФК: исследование в библиотеке (слой 9c)', () => {
  const step = { type: 'research', until: { kind: 'times', n: 2 } };
  test('не в библиотеке — шаг не выполнить; в библиотеке — исследовать; n раз — дальше', () => {
    const sc = [scenario([step])];
    const w = (over) => world({ behavior: { scenarios: sc }, mastered: new Set(['scholarship']), ...over });
    expect(behavior.stepSkill(step)).toBe('scholarship');
    expect(behavior.decide(w({})).action.type).not.toBe('research');
    expect(behavior.decide(w({ here: { library: { id: 1 } } })).action).toEqual({ type: 'research' });
    const done = behavior.decide(w({ here: { library: { id: 1 } }, afkState: { scenario_id: 's1', step: 0, started: 2 } }));
    expect(done.action.type).not.toBe('research');
  });
});

describe('решение АФК: сезоны и истощение (техдизайн слоя 6, §3)', () => {
  test('истощённый ресурс — сценарий не идёт, игрок узнаёт причину', () => {
    const d = behavior.decide(world({
      behavior: { scenarios: [scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }])] },
      blocked: { berries: 'depleted' }
    }));
    expect(d.action.type).toBe('wait');
    expect(d.note).toMatchObject({ key: 'afk.fail_depleted' });
  });

  test('сценарий вне своих сезонов не запускается', () => {
    // NOW — 2026-12-08, весна.
    const steps = [{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }];
    const summerOnly = scenario(steps, { start_if: [{ field: 'season', seasons: ['summer'] }] });
    expect(behavior.decide(world({ behavior: { scenarios: [summerOnly] } })).action.type).toBe('wait');
    const spring = scenario(steps, { start_if: [{ field: 'season', seasons: ['spring', 'summer'] }] });
    expect(behavior.decide(world({ behavior: { scenarios: [spring] } })).action).toEqual({ type: 'gather', resource: 'berries' });
  });
});

describe('решение АФК: городские дела (слой 9d)', () => {
  test('в ратуше — дело роли; без ратуши — шаг не выполнить', () => {
    const step = { type: 'city', role: 'sweeper', until: { kind: 'times', n: 1 } };
    const w = (over) => world({ behavior: { scenarios: [scenario([step])] }, mastered: new Set(['sweeping']), ...over });
    expect(behavior.stepSkill(step)).toBe('sweeping');
    expect(behavior.stepSkill({ type: 'city', role: 'guard' })).toBe('guarding');
    expect(behavior.decide(w({ here: { hall: { id: 1 } } })).action).toEqual({ type: 'city', role: 'sweeper' });
    expect(behavior.decide(w({})).action.type).not.toBe('city');
  });
});

describe('условие «на складе рода» (долг слоя 7c)', () => {
  test('≥ n — есть что везти; < n — запас мал; нет данных — 0', () => {
    const ge = { field: 'stock_count', item: 'flax', op: '>=', n: 10 };
    const lt = { field: 'stock_count', item: 'flax', op: '<', n: 10 };
    expect(behavior.checkCondition(ge, { stock: { flax: 10 } })).toBe(true);
    expect(behavior.checkCondition(ge, { stock: { flax: 9 } })).toBe(false);
    expect(behavior.checkCondition(lt, { stock: {} })).toBe(true);
    expect(behavior.checkCondition(ge, {})).toBe(false);
  });

  test('сценарий с условием склада не запускается, пока условие не выполнено', () => {
    const sc = scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }], {
      start_if: [{ field: 'stock_count', item: 'berries', op: '<', n: 20 }]
    });
    expect(behavior.decide(world({ behavior: { scenarios: [sc] }, stock: { berries: 50 } })).action.type).toBe('wait');
    expect(behavior.decide(world({ behavior: { scenarios: [sc] }, stock: { berries: 5 } })).action.type).toBe('gather');
  });
});

describe('полная сумка в сценарии (баг 2026-12-08)', () => {
  const fullBag = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, type_key: ['stone', 'clay', 'reed', 'flax', 'herbs', 'chitin', 'hide', 'meat', 'fish', 'wood', 'seaweed', 'copper_ore'][i], quantity: 1 }));
  const gather = { type: 'gather', resource: 'berries', until: { kind: 'count', n: 20 } };
  test('дальше есть «сдать на стройку» — добыча завершена, сценарий идёт к стройке', () => {
    const sc = scenario([gather, { type: 'go', target: { kind: 'building', id: 1 } }, { type: 'deliver' }]);
    const d = behavior.decide(world({ behavior: { scenarios: [sc] }, inventory: fullBag, targets: { 's1:1': { q: 5, r: 5 } } }));
    expect(d.action).toEqual({ type: 'move', to: { q: 5, r: 5 } });
    expect(d.note).toBeNull();
  });
  test('разгрузить некуда — сообщение: сколько несёт, сколько влезает, до какого числа не дойти', () => {
    const d = behavior.decide(world({ behavior: { scenarios: [scenario([gather])] }, inventory: fullBag, limits: { baseSlots: 12, baseWeightKg: 30 } }));
    expect(d.note).toMatchObject({ key: 'afk.fail_inventory_full', params: { item: 'berries', n: 0, want: 20, max: 30 } });
  });
  test('шаг разгрузки раньше добычи при повторе тоже считается', () => {
    const sc = scenario([{ type: 'go', target: { kind: 'building', id: 1 } }, { type: 'deliver' }, gather], { repeat: true });
    const d = behavior.decide(world({
      behavior: { scenarios: [sc] }, inventory: fullBag, targets: { 's1:0': { q: 5, r: 5 } },
      afkState: { scenario_id: 's1', step: 2, started: 0, acted: true }
    }));
    expect(d.note).toBeNull();
    expect(d.action).toEqual({ type: 'move', to: { q: 5, r: 5 } });
  });
});

describe('«пока сумка не заполнится»', () => {
  test('сумка полна — шаг выполнен, без сообщения', () => {
    const fullBag = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, type_key: ['stone', 'clay', 'reed', 'flax', 'herbs', 'chitin', 'hide', 'meat', 'fish', 'wood', 'seaweed', 'copper_ore'][i], quantity: 1 }));
    const sc = scenario([{ type: 'gather', resource: 'berries', until: { kind: 'full' } }]);
    const d = behavior.decide(world({ behavior: { scenarios: [sc] }, inventory: fullBag }));
    expect(d.note).toBeNull();
    expect(d.action.type).toBe('wait');
    expect(behavior.decide(world({ behavior: { scenarios: [sc] } })).action).toEqual({ type: 'gather', resource: 'berries' });
  });
});


describe('ступень «Работа» (GDD §3.14.6)', () => {
  const work = { q: 3, r: -1, left: 480 };
  test('норма не выполнена: далеко — идти к постройке, на клетке — смена; выполнена — к сценариям', () => {
    expect(behavior.decide(world({ work })).action).toEqual({ type: 'move', to: { q: 3, r: -1 }, toWork: true });
    expect(behavior.decide(world({ work, q: 3, r: -1 })).action).toEqual({ type: 'shift' });
    expect(behavior.decide(world({ work: { ...work, left: 0 } })).action.type).toBe('wait');
    expect(behavior.workAction(null, { q: 0, r: 0 })).toBeNull();
  });

  test('сон и еда — выше работы: усталость 90 — спать, пустой слот — поесть', () => {
    expect(behavior.decide(world({ work, fatigue: AFK.sleepAtFatigue })).action.type).toBe('sleep');
    const hungry = world({ work, foodSlots: [], inventory: [{ id: 5, type_key: 'berries', quantity: 1 }] });
    expect(behavior.decide(hungry).action).toEqual({ type: 'eat', itemId: 5 });
  });

  test('работа — выше сценария: начатый сценарий сброшен (начнётся заново после нормы)', () => {
    const sc = scenario([{ type: 'gather', resource: 'berries', until: { kind: 'times', n: 5 } }]);
    const w = world({ work, behavior: { scenarios: [sc] }, afkState: { scenario_id: 's1', step: 0, started: 2 } });
    expect(behavior.decide(w)).toMatchObject({ action: { type: 'move', toWork: true }, state: null });
  });
});

describe('дело не началось и разгрузка (баги игроков 2026-12-25)', () => {
  const two = { scenarios: [scenario([{ type: 'gather', resource: 'berries', until: { kind: 'full' } }]), scenario([{ type: 'gather', resource: 'herbs', until: { kind: 'full' } }], {}, { id: 's2' })] };

  test('failed — сценарий пропускается, scenarioId говорит, чьё это действие', () => {
    expect(behavior.decide(world({ behavior: two }))).toMatchObject({ action: { resource: 'berries' }, scenarioId: 's1' });
    expect(behavior.decide(world({ behavior: two, failed: new Set(['s1']) }))).toMatchObject({ action: { resource: 'herbs' }, scenarioId: 's2' });
    const none = behavior.decide(world({ behavior: two, failed: new Set(['s1', 's2']) }));
    expect(none.action).toEqual({ type: 'wait', minutes: AFK.idleRecheckMinutes });
    expect(none.scenarioId).toBeUndefined();
  });

  test('сон посреди сценария — не действие сценария', () => {
    const r = behavior.decide(world({ behavior: two, fatigue: AFK.sleepAtFatigue, afkState: { scenario_id: 's1', step: 0, started: 1 } }));
    expect(r.action.type).toBe('sleep');
    expect(r.scenarioId).toBeUndefined();
  });

  test('«Отнести» с keep: лишнее есть — несёт, нет — шаг выполнен; без keep — как раньше', () => {
    const go = (quantity, keep) => behavior.decide(world({
      behavior: { scenarios: [] }, here: { storage: { counts: {} } }, inventory: [{ id: 1, type_key: 'berries', quantity }], counts: { berries: quantity },
      decree: { kind: 'food', scenario: { id: 'decree:food:unload:1', name: 'x', enabled: true, steps: [{ type: 'store', resource: 'berries', ...(keep ? { keep } : {}) }], refine: { repeat: true } } }
    })).action;
    expect(go(10, 3)).toEqual({ type: 'store', resource: 'berries', keep: 3 });
    expect(go(3, 3).type).toBe('wait');
    expect(go(3)).toEqual({ type: 'store', resource: 'berries' });
  });
});

describe('склад не принимает вид и инструмент по указу (GDD §4.4.2, §3.15.3)', () => {
  const run = (step, over) => behavior.decide(world({
    decree: { kind: 'materials', scenario: { id: 'decree:materials:wood:tool:x', name: 'x', enabled: true, steps: [step], refine: { repeat: true } } }, ...over
  }));
  const bag = (...keys) => keys.map(([type_key, quantity, durability = null], i) => ({ id: i + 1, type_key, quantity, quality: 3, durability }));

  test('«положить всё»: непринимаемое пропускает — кладёт, пока есть что ещё', () => {
    const here = { storage: { id: 1, counts: {}, foods: [], refused: ['herbs'] } };
    const own = (inventory, resource) => behavior.decide(world({
      here, inventory, counts: Object.fromEntries(inventory.map((i) => [i.type_key, i.quantity])),
      behavior: { scenarios: [{ id: 's1', name: 'Склад', enabled: true, steps: [{ type: 'store', resource }] }] }
    }));
    expect(own(bag(['herbs', 5], ['stone', 2]), 'all').action).toMatchObject({ type: 'store', resource: 'all' });
    expect(own(bag(['herbs', 5]), 'all').action?.type).not.toBe('store');
    expect(own(bag(['herbs', 5]), 'herbs').note).toMatchObject({ key: 'afk.fail_storage_refused', params: { item: 'herbs' } });
  });

  test('взять рабочий инструмент: сломанный в сумке не в счёт', () => {
    const here = { storage: { id: 1, counts: { stone_axe: 1 }, foods: [] } };
    const step = { type: 'fetch', resource: 'stone_axe', n: 1, working: true };
    expect(run(step, { here, inventory: bag(['stone_axe', 1, 0]), counts: { stone_axe: 1 } }).action).toEqual(step);
    expect(run(step, { here, inventory: bag(['stone_axe', 1, 9]), counts: { stone_axe: 1 } }).action?.type).not.toBe('fetch');
  });

  test('надеть инструмент под навык: для дерева — топор, а не кирку', () => {
    const inventory = bag(['copper_pick', 1, 50], ['stone_axe', 1, 9]);
    expect(run({ type: 'equip', slot: 'tool', skill: 'woodcutting' }, { inventory, counts: { copper_pick: 1, stone_axe: 1 } }).action).toMatchObject({ type: 'equip', itemId: 2 });
  });
});
