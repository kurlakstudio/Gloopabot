// Путь новичка и поэтапное открытие (GDD §9.2, §9.4): чистые правила.

const sim = require('../../src/sim/tutorial');

const at = (now) => new Date(now);

describe('sim/tutorial', () => {
  test('новый игрок: первый шаг — имя, открыты только 🟢 🔨 🎒 и базовые кнопки', () => {
    expect(sim.currentStep({})).toBe('name');
    expect(sim.visibleSections({}, ['slime', 'map', 'work', 'items', 'afk'])).toEqual(['slime', 'work', 'items']);
    expect(sim.unlocked({}, 'skills')).toBe(false);
    expect(sim.unlocked({}, 'hunt')).toBe(false);
    expect(sim.unlocked({}, 'stop')).toBe(true); // неизвестное — открыто всегда
  });

  test('шаги закрываются по событиям; имя — необязательно, закрывается любым следующим шагом', () => {
    let t = {};
    let r = sim.complete(t, 'gather', at('2026-12-12T10:00:00Z'));
    expect(r.changed).toBe(true);
    expect(r.tutorial.steps.name).toBeDefined();
    expect(r.next).toBe('eat');
    t = r.tutorial;
    // Карта, навыки и ремесло открываются после сбора: злаки, грибы и рыбу едят только
    // приготовленными (баг 2026-12-14), выбросить — после еды.
    expect(sim.unlocked(t, 'menu.map')).toBe(true);
    expect(sim.unlocked(t, 'skills')).toBe(true);
    expect(sim.unlocked(t, 'cook')).toBe(true);
    expect(sim.unlocked(t, 'drop')).toBe(false);
    expect(sim.unlocked({}, 'cook')).toBe(false);
    expect(sim.unlocked(t, 'menu.afk')).toBe(false);
    // Повтор шага — ничего.
    expect(sim.complete(t, 'gather', at('2026-12-12T11:00:00Z')).changed).toBe(false);
    // Не по порядку: освоил до еды — засчитано, строка показывает еду.
    t = sim.complete(t, 'master', at('2026-12-12T11:00:00Z')).tutorial;
    expect(sim.currentStep(t)).toBe('eat');
    t = sim.complete(t, 'eat', at('2026-12-12T11:00:00Z')).tutorial;
    expect(sim.currentStep(t)).toBe('scenario');
    expect(sim.unlocked(t, 'menu.afk')).toBe(true);
    expect(sim.unlocked(t, 'afk_on')).toBe(false);
    expect(sim.unlocked(t, 'inspiration')).toBe(false);
    for (const s of ['scenario', 'inspiration', 'afk']) t = sim.complete(t, s, at('2026-12-12T12:00:00Z')).tutorial;
    expect(sim.currentStep(t)).toBe('digest');
    expect(sim.unlocked(t, 'digest')).toBe(true);
    expect(sim.unlocked(t, 'hunt')).toBe(false);
    r = sim.complete(t, 'digest', at('2026-12-12T13:00:00Z'));
    expect(r.finished).toBe(true);
    expect(sim.isDone(r.tutorial)).toBe(true);
    expect(sim.unlocked(r.tutorial, 'hunt')).toBe(true);
    expect(sim.currentStep(r.tutorial)).toBe(sim.DONE);
  });

  test('пропуск и «старые» игроки (legacy) — открыто всё, шаги больше не закрываются', () => {
    const s = sim.skip({}, at('2026-12-12T10:00:00Z'));
    expect(s.changed).toBe(true);
    expect(sim.isDone(s.tutorial)).toBe(true);
    expect(sim.unlocked(s.tutorial, 'realm')).toBe(true);
    expect(sim.complete(s.tutorial, 'gather', at('2026-12-12T11:00:00Z')).changed).toBe(false);
    expect(sim.skip(s.tutorial, at('2026-12-12T11:00:00Z')).changed).toBe(false);
    const legacy = { skipped: '2026-12-12T07:00:00Z', legacy: true };
    expect(sim.isDone(legacy)).toBe(true);
    expect(sim.visibleSections(legacy, ['slime', 'map', 'work', 'items', 'afk'])).toHaveLength(5);
  });

  test('callback-данные скрытых возможностей узнаются; бой, «Стоп», уведомления, режим незрячих — нет', () => {
    expect(sim.featureOfCallback('a:skills')).toBe('skills');
    expect(sim.featureOfCallback('s:goto:exit')).toBe('goto');
    expect(sim.featureOfCallback('k:on')).toBe('afk_on');
    expect(sim.featureOfCallback('k:sea:abc')).toBe('scenario_extras');
    expect(sim.featureOfCallback('k:add')).toBe('menu.afk');
    expect(sim.featureOfCallback('l:b:5')).toBe('land');
    expect(sim.featureOfCallback('p:list')).toBe('pvp');
    expect(sim.featureOfCallback('n:digest')).toBe('digest');
    expect(sim.featureOfCallback('n:acc:go')).toBeNull();
    for (const d of ['s:stop:work', 'f:view', 'f:a', 'p:v', 'm:slime', 'm:work', 'a:g:berries', 'a:eat:7', 'a:sleep', 's:rename', 'g:o', 'tu:skip', 's:open@3']) {
      expect([d, sim.featureOfCallback(d)]).toEqual([d, null]);
    }
  });

  test('что открывается на шаге — для реплики', () => {
    expect(sim.opensAt('eat')).toEqual(expect.arrayContaining(['menu.map', 'skills', 'goto', 'map_move']));
    expect(sim.opensAt('scenario')).toEqual(expect.arrayContaining(['menu.afk', 'scenarios']));
  });
});
