'use strict';

// Read-модель рода (GDD §3.7–3.9, §3.14, §8.7, §13.8): какие действия даёт экран рода и карточка
// постройки — по владению, месту, занятости и пути новичка. Без БД.

const { houseActions, buildingActions, kindsFor } = require('../../src/views/houseView');
const { unlockedFor } = require('../../src/views/common');

const all = () => true;
const free = { id: 1, house_id: 10, state: 'alive', activity: null, q: 0, r: 0 };
const names = (list) => list.map((a) => a.name);

describe('houseActions', () => {
  const house = { slimes: [{ id: 1 }, { id: 2 }], nextSlime: { ok: false, full: false } };
  const land = { territoryId: 5, can: { hut: true, manor: false, building: false, access: false }, kinds: [], quarters: null, hutAsk: null, exit: { q: 1, r: 0, xy: { x: 1, y: 0 } }, owner: null };

  test('имя рода, значок каждому слайму, новый слайм, шалаш, выход из стартовой зоны', () => {
    const a = houseActions(free, { house, land }, all);
    expect(names(a)).toEqual(['house_rename', 'bell_ring', 'slime_emoji', 'slime_emoji', 'slime_new', 'site_new', 'goto']);
    expect(a.find((x) => x.name === 'site_new')).toMatchObject({ kind: 'hut', cost: { herbs: 30 }, ask: false });
    expect(a.find((x) => x.name === 'goto')).toMatchObject({ target: 'exit', steps: 1 });
    expect(names(houseActions(free, { house: { ...house, nextSlime: { ok: true, full: true } }, land }, all))).not.toContain('slime_new');
  });

  test('своя земля: усадьба нет, постройки по списку видов, доступ и запрет ПК; занятому слайму — не закладывать', () => {
    const mine = { ...land, can: { hut: false, manor: false, building: true, access: true }, kinds: kindsFor({ quarters: null, terrain: 'grove' }), exit: null, owner: { pkForbidden: true } };
    const a = houseActions(free, { house, land: mine }, all);
    const kinds = a.filter((x) => x.name === 'site_new').map((x) => x.kind);
    // Пока закладываются добывающие своей местности (GDD §3.9.4) и перерабатывающие — на любой (§3.9.9).
    expect(kinds.sort()).toEqual(['coop', 'eatery', 'forestry', 'mint', 'mushroom_glade', 'potter_workshop', 'smelter', 'smithy', 'sugar_house', 'weaving']);
    for (const off of ['storage', 'tavern', 'tannery', 'farm', 'pasture', 'market', 'library', 'town_hall']) expect(kinds).not.toContain(off);
    expect(kinds).not.toContain('manor'); // усадьба — только на ничьей земле
    expect(kinds).not.toContain('hut');
    expect(a.find((x) => x.name === 'land_pk')).toEqual({ name: 'land_pk', territoryId: 5, forbidden: true });
    expect(names(a)).toContain('land_access');
    const busy = houseActions({ ...free, activity: { type: 'gather' } }, { house, land: mine }, all);
    expect(names(busy)).not.toContain('site_new');
    expect(names(busy)).toContain('land_access');
  });

  test('кварталы города: пока ничего не закладывается (виды для кварталов перерабатываются, 2026-12-14)', () => {
    expect(kindsFor({ quarters: { used: 1, max: 3, buildings: [{ kind: 'smithy' }] }, terrain: 'grove' })).toEqual([]);
  });

  test('путь новичка: до конца пути — только «Идти к выходу» (с шага «eat»); на первом шаге — ничего', () => {
    let t = { steps: {} };
    const tutorialSim = require('../../src/sim/tutorial');
    expect(houseActions(free, { house, land }, unlockedFor({ tutorial: t }))).toEqual([]);
    for (const step of ['name', 'gather', 'eat', 'master', 'scenario']) t = tutorialSim.complete(t, step, new Date()).tutorial;
    expect(names(houseActions(free, { house, land }, unlockedFor({ tutorial: t })))).toEqual(['goto']);
  });
});

describe('buildingActions', () => {
  const base = { id: 7, kind: 'hut', status: 'active', q: 0, r: 0, steps: 0, here: true, own: true, site: null, storage: null, shelter: null, jobPost: null };

  test('стройка: сдать — когда в сумке есть нужное, строить — когда на стройке что-то лежит и слайм свободен; отменить — свою', () => {
    const site = { ...base, status: 'site', site: { need: [{ type: 'herbs', used: 0, stock: 0, total: 30, have: 30 }] } };
    expect(names(buildingActions(free, site, all))).toEqual(['building_name', 'site_deliver', 'site_cancel']);
    const stocked = { ...site, site: { need: [{ type: 'herbs', used: 0, stock: 10, total: 30, have: 0 }] } };
    expect(names(buildingActions(free, stocked, all))).toEqual(['building_name', 'build', 'site_cancel']);
    expect(names(buildingActions({ ...free, activity: { type: 'gather' } }, stocked, all))).toEqual(['building_name', 'site_cancel']);
    const foreign = { ...stocked, own: false, site: { need: [{ type: 'herbs', used: 0, stock: 10, total: 30, have: 5 }] } };
    expect(buildingActions(free, foreign, all)).toEqual([{ name: 'site_deliver', id: 7, foreign: true }, { name: 'build', id: 7, kind: 'hut', foreign: true }]);
    expect(names(buildingActions(free, { ...stocked, here: false }, all))).toEqual(['building_name', 'site_cancel']);
  });

  test('склад на месте: взять каждую стопку, положить каждую из сумки, всё/кроме еды; издалека — «Идти сюда», выбросить, что принимать', () => {
    const storage = { content: [{ id: 1, typeKey: 'wood', quality: 3, quantity: 2 }], inventory: [{ id: 9, typeKey: 'berries', quality: 1, quantity: 5 }], accepts: [{ typeKey: 'wood', accept: true }], usable: true };
    const a = buildingActions(free, { ...base, storage }, all);
    expect(a).toEqual([
      { name: 'building_name', id: 7 }, // своя постройка — назвать (GDD §3.9.8)
      { name: 'storage_discard', storageId: 7, itemId: 1, typeKey: 'wood', quality: 3, max: 2 },
      { name: 'storage_accept', storageId: 7, typeKey: 'wood', accept: false }, // принимает — кнопка выключает
      { name: 'storage_take', storageId: 7, itemId: 1, typeKey: 'wood', quality: 3, max: 2 },
      { name: 'storage_put', storageId: 7, itemId: 9, typeKey: 'berries', quality: 1, max: 5 },
      { name: 'storage_put_all', storageId: 7, mode: 'all' }, { name: 'storage_put_all', storageId: 7, mode: 'nofood' },
      { name: 'demolish', id: 7, kind: 'hut', refund: { herbs: 15 } } // своя постройка — снос (GDD §3.9.7)
    ]);
    const far = buildingActions({ ...free, q: 3 }, { ...base, here: false, steps: 3, storage: { ...storage, usable: false } }, all);
    expect(names(far)).toEqual(expect.arrayContaining(['storage_discard', 'storage_accept'])); // издалека — выбросить и что принимать (GDD §4.4.2)
    expect(far.filter((x) => !['storage_discard', 'storage_accept'].includes(x.name))).toEqual([{ name: 'building_name', id: 7 }, { name: 'goto', target: 'b7', kind: 'building', q: 0, r: 0, steps: 3 }, { name: 'demolish', id: 7, kind: 'hut', refund: { herbs: 15 } }]);
    expect(buildingActions(free, { ...base, storage }, unlockedFor({ tutorial: { steps: { name: 1 } } }))).toEqual([]);
  });

  test('ночлег: своя усадьба — заселиться, чужая/таверна — снять, владельцу — цена', () => {
    const manor = { ...base, kind: 'manor', shelter: { home: true, mine: null, rent: { coin: 'coin_copper', price: 2, forMe: false } } };
    expect(names(buildingActions(free, manor, all))).toEqual(['building_name', 'settle', 'room_price']);
    expect(names(buildingActions(free, { ...manor, shelter: { ...manor.shelter, mine: { until: null } } }, all))).toEqual(['building_name', 'room_price']);
    const tavern = { ...base, kind: 'tavern', own: false, shelter: { home: false, mine: null, rent: { coin: 'coin_copper', price: 2, forMe: true } } };
    expect(buildingActions(free, tavern, all)).toEqual([{ name: 'rent', id: 7, coin: 'coin_copper', price: 2 }]);
    expect(names(buildingActions(free, { ...tavern, here: false, steps: 2 }, all))).toEqual([]);
    // Выселить — только своих: не снявших за монеты и не гостей (GDD §3.5.1).
    const residents = [{ id: 1, name: 'Я', until: null, guest: false }, { id: 2, name: 'Съёмщик', until: '2026-12-24T00:00:00Z', guest: false }, { id: 3, name: 'Гость', until: null, guest: true }];
    expect(buildingActions(free, { ...manor, here: false, shelter: { ...manor.shelter, residents } }, all).filter((a) => a.name === 'evict'))
      .toEqual([{ name: 'evict', id: 7, residentId: 1, residentName: 'Я' }]);
  });

  test('должность: открыть — владельцу; вакансия — условия, заявки, свои слаймы, закрыть; работник — уволить; чужому на месте — заявка; работнику — уволиться и смена', () => {
    const post = { post: 'storekeeper', job: null, myApplication: false };
    const demolishStorage = { name: 'demolish', id: 7, kind: 'storage', refund: { wood: 25, stone: 15 } };
    expect(buildingActions(free, { ...base, kind: 'storage', jobPost: post }, all)).toEqual([{ name: 'building_name', id: 7 }, { name: 'job_open', buildingId: 7, post: 'storekeeper' }, demolishStorage]);
    const vacancy = { ...post, job: { id: 3, slimeId: null, order: null, applications: [{ id: 11, name: 'Гость' }], candidates: [{ id: 2, name: 'Свой' }] } };
    expect(buildingActions(free, { ...base, kind: 'storage', jobPost: vacancy }, all)).toEqual([
      { name: 'building_name', id: 7 },
      { name: 'job_terms', jobId: 3 }, { name: 'job_decide', applicationId: 11, slimeName: 'Гость' },
      { name: 'job_hire_own', jobId: 3, workerId: 2, workerName: 'Свой' }, { name: 'job_close', jobId: 3 }, demolishStorage
    ]);
    const taken = { ...post, job: { ...vacancy.job, slimeId: 1, workerName: 'Я', order: { recipe: null, left: 0 } } };
    expect(names(buildingActions(free, { ...base, kind: 'smithy', jobPost: taken }, all))).toEqual(['building_name', 'job_terms', 'job_order', 'job_fire', 'job_quit', 'shift', 'demolish']);
    expect(buildingActions(free, { ...base, kind: 'storage', own: false, jobPost: vacancy }, all)).toEqual([{ name: 'job_apply', jobId: 3, post: 'storekeeper' }]);
    expect(buildingActions(free, { ...base, kind: 'storage', own: false, jobPost: { ...vacancy, myApplication: true } }, all)).toEqual([]);
  });
});
