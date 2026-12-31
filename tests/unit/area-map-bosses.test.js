// Карта района (GDD §15.5, 2026-12-31): рейд-боссы и стражи руин в кадре — на земле страны и за ней,
// схематично фиолетовым кружком; /admin_raid_boss near — босс на ближайшей территории вне страны.

const biomeMap = require('../../src/services/biomeMap');
const reserves = require('../../src/repositories/reserves');
const world = require('../../src/repositories/world');
const land = require('../../src/repositories/land');
const { createBiomeMapService } = require('../../src/services/biomeMapService');
const { nearTerritory } = require('../../src/services/adminRaidBossService');

/** Луга -12..12 × -8..8; территория — блок 3×3 клеток: id = 100 + блок q * 10 + блок r. */
function cells() {
  const out = [];
  for (let q = -12; q <= 12; q++) {
    for (let r = -8; r <= 8; r++) {
      const tid = 100 + (Math.floor(q / 3) + 5) * 10 + (Math.floor(r / 3) + 5);
      out.push({ q, r, terrain: 'meadow', territory_id: tid, territory_ru: `Т${tid}`, territory_en: `T${tid}`, district_id: 1, district_ru: 'Р', region_id: 1, region_ru: 'Регион', biome_ru: 'Междуречье' });
    }
  }
  return out;
}
const tidOf = (q, r) => 100 + (Math.floor(q / 3) + 5) * 10 + (Math.floor(r / 3) + 5);

/** ctx canvas, который пишет вызовы. */
function recordingCtx() {
  const log = [];
  const ctx = new Proxy({ log }, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => { log.push([key, ...args]); return { width: 10 }; };
    },
    set(target, key, value) { log.push(['set', key, value]); target[key] = value; return true; }
  });
  return ctx;
}

afterEach(() => jest.restoreAllMocks());

describe('карта района: боссы (GDD §15.5)', () => {
  test('кружок босса — в левом верхнем углу клетки; клетки вне раскладки нет', () => {
    const L = biomeMap.buildAreaLayout(cells(), 'ru', { q: 0, r: 0 });
    const c = biomeMap.cellPoint(L, 1, 1);
    const p = biomeMap.bossPoint(L, { q: 1, r: 1 });
    expect(p.x).toBeCloseTo(c.x - L.size * 0.42);
    expect(p.y).toBeCloseTo(c.y - L.size * 0.42);
    expect(biomeMap.bossPoint(L, { q: 99, r: 99 })).toBeNull();
  });

  test('рисует фиолетовый кружок с картинкой; молодой — картинкой взрослого, без картинки — «!»', () => {
    const L = biomeMap.buildAreaLayout(cells(), 'ru', { q: 0, r: 0 });
    const asked = [];
    const img = { width: 40, height: 20 };
    const kit = { font: 'sans', loadAsset: (a) => { asked.push(a); return a === 'monsters/old_oak' ? img : null; } };
    const ctx = recordingCtx();
    biomeMap.drawBosses(ctx, L, [{ key: 'old_oak_young', q: 1, r: 1 }, { key: 'nobody', q: 2, r: 0 }, { key: 'old_oak', q: 99, r: 99 }], kit);
    expect(asked).toEqual(['monsters/old_oak_young', 'monsters/old_oak', 'monsters/nobody']);
    expect(ctx.log.filter((x) => x[0] === 'arc')).toHaveLength(2);
    expect(ctx.log.filter((x) => x[0] === 'set' && x[1] === 'fillStyle' && x[2] === biomeMap.BOSS_LOOK.fill)).toHaveLength(2);
    expect(ctx.log.filter((x) => x[0] === 'drawImage')).toHaveLength(1);
    expect(ctx.log.filter((x) => x[0] === 'fillText').map((x) => x[1])).toEqual(['!']);
    // Пусто — ничего не рисуется.
    const empty = recordingCtx();
    biomeMap.drawBosses(empty, L, [], kit);
    expect(empty.log).toEqual([]);
  });

  test('сервис: боссы в кадре — и свои, и чужие территории; ближайшие первыми; дальние — нет; страж — на руинах', async () => {
    jest.spyOn(world, 'listBiomeCells').mockResolvedValue(cells());
    const near = tidOf(1, 1);   // территория (0..2, 0..2): середина — (1, 1)
    const far = tidOf(-4, 0);   // (-6..-4, 0..2): середина (-5, 1), 5 шагов — в кадре
    const off = tidOf(12, -8);  // за краем кадра
    jest.spyOn(reserves, 'listAllAliveBosses').mockResolvedValue([
      { id: 3, territory_id: far, resource: 'game', boss_key: 'pack_leader', hp: 40, max_hp: 90 },
      { id: 1, territory_id: near, resource: 'wood', boss_key: 'old_oak', hp: 10, max_hp: 50 },
      { id: 2, territory_id: off, resource: 'game', boss_key: 'pack_leader', hp: 5, max_hp: 90 },
      { id: 4, territory_id: near, resource: 'ruins', boss_key: 'x', hp: 7, max_hp: 30 }
    ]);
    jest.spyOn(land, 'listBuildings').mockResolvedValue([{ q: 2, r: 0, status: 'abandoned' }, { q: 0, r: 2, status: 'active' }]);
    const list = await createBiomeMapService().bossesInArea(null, { q: 0, r: 0, house_id: null }, 'ru');
    expect(list.map((b) => [b.id, b.key, b.q, b.r, b.steps])).toEqual([
      [1, 'old_oak', 1, 1, 2],
      [4, 'ruin_guardian', 2, 0, 2],
      [3, 'pack_leader', -5, 1, 5]
    ]);
    expect(list[0]).toMatchObject({ hp: 10, maxHp: 50, territoryId: near });
    expect(land.listBuildings).toHaveBeenCalledTimes(1); // руины — только для стража
  });

  test('сервис: живых боссов нет — пусто, клетки мира не читаются', async () => {
    jest.spyOn(reserves, 'listAllAliveBosses').mockResolvedValue([]);
    const spy = jest.spyOn(world, 'listBiomeCells');
    expect(await createBiomeMapService().bossesInArea(null, { q: 0, r: 0 }, 'ru')).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('/admin_raid_boss near: ближайшая территория вне страны', () => {
  const fakeDb = () => ({
    query: async () => ({ rows: cells().map((c) => ({ q: c.q, r: c.r, terrain: c.terrain, territory_id: c.territory_id, is_starter_zone: false, name_ru: c.territory_ru, name_en: c.territory_en })) })
  });

  test('не своя территория и не земля страны (правитель и вассалы); без рода — просто соседняя', async () => {
    const own = tidOf(0, 0);
    const vassal = tidOf(-3, 0); // середина (-2, 1), 2 шага — земля вассала: страна та же
    const ruler = tidOf(0, -3);   // (0..2, -3..-1): середина (1, -2), 2 шага
    jest.spyOn(world, 'listRealmOwnership').mockResolvedValue({
      territories: [{ id: own, owner_house_id: 7 }, { id: vassal, owner_house_id: 8 }, { id: ruler, owner_house_id: 7 }],
      houses: [{ id: 7, liege_house_id: null }, { id: 8, liege_house_id: 7 }]
    });
    const slime = { q: 1, r: 1, house_id: 8, territory_id: own };
    const t = await nearTerritory(fakeDb(), slime);
    expect([own, vassal, ruler]).not.toContain(t.id);
    expect(t.steps).toBeLessThanOrEqual(biomeMap.AREA_MAP.radius);
    expect(t.name_ru).toBe(`Т${t.id}`);
    // Без рода страны нет: ближайшая — любая чужая для слайма территория, вассальная тоже годится.
    const free = await nearTerritory(fakeDb(), { ...slime, house_id: null });
    expect(free.id).not.toBe(own);
    expect(free.steps).toBeLessThanOrEqual(t.steps);
  });

  test('вся округа — страна слайма: null', async () => {
    const all = [...new Set(cells().map((c) => c.territory_id))];
    jest.spyOn(world, 'listRealmOwnership').mockResolvedValue({
      territories: all.map((id) => ({ id, owner_house_id: 7 })), houses: [{ id: 7, liege_house_id: null }]
    });
    expect(await nearTerritory(fakeDb(), { q: 0, r: 0, house_id: 7, territory_id: tidOf(0, 0) })).toBeNull();
  });
});
