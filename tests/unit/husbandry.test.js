// Фермерские постройки (GDD §3.9.11): рост поля, стадо, корм, запустение, надбавка, описания.

const h = require('../../src/sim/husbandry');
const world = require('../../src/sim/world');
const needs = require('../../src/sim/needs');
const extraction = require('../../src/sim/extraction');
const { FIELD, ANIMALS, HERD } = require('../../src/constants/husbandry');
const { BUILDINGS, YARD_KINDS, POLLUTING_KINDS, PROCESSING_KINDS } = require('../../src/constants/buildings');
const { FOODS, ITEM_TYPES } = require('../../src/constants/items');
const { RECIPES } = require('../../src/constants/recipes');
const { FOOD_POISON } = require('../../src/constants/needs');
const { MONSTERS } = require('../../src/constants/monsters');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const HOUR = 60 * 60 * 1000;
const at = (d, hours) => new Date(new Date(d).getTime() + hours * HOUR);
/** Первый час, с которого подряд hours часов выполняется ok(погода, сезон). */
function findSpan(hours, ok, from = '2026-12-07T00:00:00Z') {
  let run = 0;
  for (let i = 0; i < 24 * 200; i++) {
    const t = at(from, i);
    run = ok(world.weatherAt(t).key, world.seasonAt(t).key) ? run + 1 : 0;
    if (run === hours) return at(from, i - hours + 1);
  }
  throw new Error('нет такого отрезка');
}
const building = (kind, extra = {}) => ({ kind, status: 'active', completed_at: null, ...extra, state: extra.state || {} });
const field = (now) => ({ at: new Date(now).toISOString(), crop: h.sow(now) });

describe('поле', () => {
  test('созревает за 48 часов роста: ясной весной час за час, в дождь быстрее, в жару вдвое медленнее, зимой стоит', () => {
    const grow = (weather, season) => {
      const t = findSpan(3, (w, s) => w === weather && s === season);
      return h.advance(field(t), null, at(t, 3)).crop.growth / 3;
    };
    expect(grow('clear', 'autumn')).toBeCloseTo(1);
    expect(grow('rain', 'autumn')).toBeCloseTo(1.5);
    expect(grow('heat', 'summer')).toBeCloseTo(0.5 * 1.25);
    const winter = findSpan(3, (w, s) => s === 'winter');
    expect(h.advance(field(winter), null, at(winter, 3)).crop.growth).toBe(0);
  });

  test('полив снимает вред жары на сутки', () => {
    const t = findSpan(3, (w) => w === 'heat');
    const dry = field(t);
    const wet = { ...dry, crop: h.water(dry.crop, t) };
    expect(h.advance(wet, null, at(t, 3)).crop.growth).toBeCloseTo(2 * h.advance(dry, null, at(t, 3)).crop.growth);
    expect(h.isWatered(wet.crop, at(t, 23))).toBe(true);
    expect(h.isWatered(wet.crop, at(t, 24))).toBe(false);
  });

  test('гроза отнимает у растущего часть урожая, у спелого — нет', () => {
    const t = findSpan(2, (w) => w === 'storm');
    expect(h.advance(field(t), null, at(t, 2)).crop.health).toBeLessThan(1);
    const ripe = { ...field(t), crop: { ...h.sow(t), growth: FIELD.growHours } };
    expect(h.advance(ripe, null, at(t, 2)).crop.health).toBe(1);
  });

  test('спелое ждёт сутки, потом теряет 20 % в сутки и в конце пропадает', () => {
    const t = new Date('2026-12-09T00:00:00Z');
    const ripe = { at: t.toISOString(), crop: { ...h.sow(t), growth: FIELD.growHours } };
    expect(h.ripeNow(h.advance(ripe, null, at(t, 24)))).toBe(FIELD.yield);
    expect(h.ripeNow(h.advance(ripe, null, at(t, 48)))).toBe(32);
    expect(h.advance(ripe, null, at(t, 24 * 7)).crop).toBeNull();
  });

  test('досчитать сразу или по частям — одно и то же; остаток часа не теряется, исходное не меняется', () => {
    const t = new Date('2026-12-08T05:20:00Z');
    const start = field(t);
    const copy = JSON.stringify(start);
    const once = h.advance(start, null, at(t, 30.5));
    let y = start;
    for (let i = 1; i <= 61; i++) y = h.advance(y, null, at(t, i / 2));
    expect(y.at).toBe(once.at);
    expect(y.crop.growth).toBeCloseTo(once.crop.growth);
    expect(y.crop.health).toBeCloseTo(once.crop.health);
    expect(JSON.stringify(start)).toBe(copy);
  });

  test('прогноз совпадает с тем, что выходит на деле', () => {
    const t = new Date('2026-12-08T05:20:00Z');
    const hours = h.hoursToRipe(field(t), t);
    expect(h.isRipe(h.advance(field(t), null, at(t, hours)).crop)).toBe(true);
    expect(h.isRipe(h.advance(field(t), null, at(t, hours - 1)).crop)).toBe(false);
  });

  test('жатва по частям: сняли часть — осталась разница, сняли всё — поле пустое', () => {
    const t = new Date('2026-12-09T00:00:00Z');
    const ripe = { at: t.toISOString(), crop: { ...h.sow(t), growth: FIELD.growHours } };
    const half = h.reap(ripe, 15);
    expect(h.ripeNow(half)).toBe(25);
    expect(h.reap(half, 25).crop).toBeNull();
  });
});

describe('стадо', () => {
  const WARM = new Date('2026-12-07T00:00:00Z'); // весна: три недели до зимы
  const herd = (animal, extra = {}) => ({ at: WARM.toISOString(), heads: ANIMALS[animal].start, breed: 0, goods: 0, trough: 0, ...extra });

  test('весной пасётся само и растёт; продукции копится не больше суточной', () => {
    expect(world.seasonAt(WARM).key).toBe('spring');
    const y = h.advance(herd('sheep'), 'sheep', at(WARM, 72));
    expect(y.heads).toBe(3);
    expect(h.advance(herd('sheep'), 'sheep', at(WARM, 24 * 20)).heads).toBe(ANIMALS.sheep.max);
    expect(h.advance(herd('cow'), 'cow', at(WARM, 24 * 3)).goods).toBeLessThanOrEqual(2 * 2);
  });

  test('без корма куры не растут и не несутся, но не гибнут; с кормом — растут и едят', () => {
    const hungry = h.advance(herd('chicken'), 'chicken', at(WARM, 48));
    expect(hungry).toMatchObject({ heads: 4, goods: 0, trough: 0 });
    const fed = h.advance(herd('chicken', { trough: 9 }), 'chicken', at(WARM, 24));
    expect(fed.heads).toBe(5);
    expect(fed.goods).toBeGreaterThan(1);
    expect(fed.trough).toBeCloseTo(8);
  });

  test('зимой корм нужен и скоту', () => {
    expect(h.needsFeed('cow', 'spring')).toBe(false);
    expect(h.needsFeed('cow', 'winter')).toBe(true);
    expect(h.needsFeed('chicken', 'summer')).toBe(true);
    const winter = findSpan(6, (w, s) => s === 'winter');
    expect(h.advance({ ...herd('cow'), at: winter.toISOString() }, 'cow', at(winter, 6))).toMatchObject({ goods: 0, breed: 0 });
  });

  test('последнюю пару не забить; кормушка вмещает 3 дня; у свиней собирать нечего', () => {
    const b = building('pasture', { state: { animal: 'pig' } });
    expect(h.refusal(b, herd('pig'), 'slaughter', WARM)).toBe('last_pair');
    expect(h.refusal(b, herd('pig', { heads: 3 }), 'slaughter', WARM)).toBeNull();
    expect(h.refusal(b, herd('pig'), 'collect', WARM)).toBe('no_goods');
    expect(h.refusal(b, herd('pig'), 'harvest', WARM)).toBe('not_here');
    expect(h.troughMax('pig')).toBe(8 * HERD.troughDays);
    expect(h.refusal(b, herd('pig', { trough: 24 }), 'feed', WARM)).toBe('trough_full');
  });

  test('сколько оставлять: по умолчанию предел без одной, в границах', () => {
    expect(h.keepOf(building('pasture'))).toBe(5);
    expect(h.keepOf(building('pasture', { state: { animal: 'cow', keep: 99 } }))).toBe(3);
    expect(h.keepOf(building('coop', { state: { keep: 1 } }))).toBe(2);
  });

  test('запустение — двора нет; только что построена — первые животные', () => {
    expect(h.yardOf(building('pasture', { status: 'neglected' }), WARM)).toBeNull();
    expect(h.yardOf(building('smelter'), WARM)).toBeNull();
    expect(h.yardOf(building('coop', { completed_at: WARM }), WARM)).toMatchObject({ heads: 4 });
    expect(h.yardOf(building('farm', { completed_at: WARM }), WARM).crop).toBeNull();
  });
});

describe('постройки, продукты и блюда', () => {
  test('надбавка за практику: +5 % за 100, не больше 25 %', () => {
    expect(h.withBonus(40, 0, () => 0.99)).toBe(40);
    expect(h.withBonus(40, 100, () => 0.99)).toBe(42);
    expect(h.withBonus(40, 5000, () => 0.99)).toBe(50);
  });

  test('местность: ферма и пастбище — на своей, курятник и переработка — на любой', () => {
    expect(extraction.fitsTerrain('farm', 'field')).toBe(true);
    expect(extraction.fitsTerrain('farm', 'hill')).toBe(false);
    expect(extraction.fitsTerrain('pasture', 'hill')).toBe(true);
    expect(extraction.fitsTerrain('coop', 'grove')).toBe(true);
    expect(extraction.fitsTerrain('smelter', 'grove')).toBe(true); // регрессия
    expect(extraction.fitsTerrain('quarry', 'meadow')).toBe(false); // регрессия
  });

  test('влияние на округу — тем же механизмом: у пастбища монстр по виду животных', () => {
    expect(YARD_KINDS).toEqual(['farm', 'pasture', 'coop']);
    expect([...POLLUTING_KINDS].sort()).toEqual([...PROCESSING_KINDS, ...YARD_KINDS].sort());
    expect(h.wildOf(building('farm'))).toBe('rogue_weed');
    for (const a of ['sheep', 'cow', 'pig']) {
      expect(h.wildOf(building('pasture', { state: { animal: a } }))).toBe(`feral_${a}`);
      expect(BUILDINGS.pasture.pollution.byAnimal[a]).toBe(ANIMALS[a].monster);
    }
    expect(h.wildOf(building('coop'))).toBe('feral_rooster');
    expect(h.wildOf(building('smelter'))).toBe('soot_imp');
    for (const k of ['rogue_weed', 'feral_sheep', 'feral_cow', 'feral_pig', 'feral_rooster']) expect(MONSTERS[k]).toMatchObject({ pollution: true, loot: [] });
  });

  test('склад постройки принимает зерно и всё, что она даёт', () => {
    for (const kind of ['pasture', 'coop']) {
      for (const a of BUILDINGS[kind].yard.animals) {
        const out = [...Object.keys(ANIMALS[a].slaughter), ...(ANIMALS[a].goods ? [ANIMALS[a].goods.item] : []), 'wheat', 'wild_grain'];
        for (const type of out) { expect(BUILDINGS[kind].storage.only).toContain(type); expect(ITEM_TYPES[type]).toBeTruthy(); }
      }
      expect(BUILDINGS[kind].storage.slots).toBe(BUILDINGS[kind].storage.only.length);
    }
  });

  test('блюда из фермерских продуктов действуют 2 часа и сильнее дикой еды; обычная еда — час (регрессия)', () => {
    const farm = Object.keys(FOODS).filter((k) => FOODS[k].minutes);
    expect(farm).toHaveLength(10);
    const power = (k) => (FOODS[k].hp || 0) + (FOODS[k].stamina || 0);
    const wild = Math.max(...Object.keys(FOODS).filter((k) => !FOODS[k].minutes).map(power));
    const now = Date.now();
    const slot = (food, minutes) => ({ food, eaten_at: new Date(now - minutes * 60000) });
    for (const k of farm) {
      expect(RECIPES[k]).toMatchObject({ skill: 'cooking', output: k });
      expect(FOOD_POISON.kinds[k]).toBeTruthy();
      if (!FOODS[k].temperament) expect(power(k)).toBeGreaterThan(wild); // чай бонуса не даёт
      expect(needs.foodStrength(slot(k, 59), now)).toBe(1);
      expect(needs.foodStrength(slot(k, 90), now)).toBeCloseTo(0.5);
      expect(needs.foodStrength(slot(k, 121), now)).toBe(0);
    }
    expect(needs.foodStrength(slot('fried_meat', 45), now)).toBeCloseTo(0.5);
    expect(needs.foodStrength(slot('fried_meat', 61), now)).toBe(0);
  });

  test('сок и пиво: поднимают один максимум и восполняют именно его; прочая еда ничего не восполняет (регрессия)', () => {
    expect(FOODS.vital_juice).toEqual({ hp: 70, stamina: 0, minutes: 120, restore: 'hp' });
    expect(FOODS.primitive_beer).toEqual({ hp: 0, stamina: 70, minutes: 120, restore: 'stamina' });
    expect(Object.keys(FOODS).filter((k) => FOODS[k].restore)).toEqual(['vital_juice', 'primitive_beer']);
  });

  test('травяной чай: без бонуса, 2 часа; сам слайм его не пьёт; характер — всегда другой, любой из остальных (GDD §3.5.7)', () => {
    expect(FOODS.herbal_tea).toEqual({ hp: 0, stamina: 0, minutes: 120, temperament: true });
    const now = new Date('2026-12-26T12:00:00Z');
    const { bestFood } = require('../../src/sim/behavior');
    const tea = { id: 1, type_key: 'herbal_tea', quality: 3, quantity: 1 };
    expect(bestFood([tea], [], now, undefined, { allowJunk: true })).toBeNull();
    expect(bestFood([tea, { id: 2, type_key: 'berries', quality: 3, quantity: 1 }], [], now).id).toBe(2);
    expect(require('../../src/sim/behaviorSteps').STORE_FOODS).not.toContain('herbal_tea');
    const { TEMPERAMENT_KEYS } = require('../../src/constants/autoplay');
    const { anotherTemperament } = require('../../src/sim/temperament');
    for (const from of [...TEMPERAMENT_KEYS, null]) {
      const got = new Set(Array.from({ length: 100 }, (_, i) => anotherTemperament({ next: () => i / 100 }, from)));
      expect([...got].sort()).toEqual(TEMPERAMENT_KEYS.filter((k) => k !== (from || 'glutton')).sort());
    }
  });

  test('все строки описания есть в обеих локалях', () => {
    const has = (d, key) => key.split('.').reduce((o, k) => o?.[k], d);
    const t = new Date('2026-12-08T00:00:00Z');
    const seen = new Set();
    for (const kind of YARD_KINDS) {
      for (const animal of BUILDINGS[kind].yard.animals || [undefined]) {
        for (const status of ['active', 'neglected']) {
          for (const yard of [undefined, field(t), { at: t.toISOString(), heads: 2, breed: 0, goods: 0, trough: 3 }]) {
            if (yard && Boolean(yard.crop) === Boolean(animal)) continue;
            for (const days of [0, 1, 2, 5, 21]) {
              for (const l of h.describe(building(kind, { status, completed_at: t, state: { animal, yard } }), at(t, days * 24))) {
                seen.add(l.key);
                for (const key of [l.key, ...Object.values(l.keys || {})]) { expect(has(ru, key)).toBeTruthy(); expect(has(en, key)).toBeTruthy(); }
              }
            }
          }
        }
      }
    }
    expect(seen.size).toBeGreaterThan(10);
  });
});
