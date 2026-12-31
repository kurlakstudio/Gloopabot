// Сцена картинки «окрестность слайма» (GDD §15.5; docs/art/map-assets.md): чистая сборка.

const { buildMapScene, sceneSignature, cellsInRadius, buildingAssets, splitCellBuildings, bossCell } = require('../../src/services/mapScene');
const { MAP_RENDER, OBJECT_SIZE, TOWN_HALL_SCALE } = require('../../src/constants/map-render');
const hex = require('../../src/sim/hex');

const NOW = new Date('2026-06-10T12:00:00Z');

/** Мир 7×7 вокруг (0,0): ландшафт по функции, территория по функции. */
function world(terrainOf, territoryOf = () => 1) {
  const cells = [];
  for (let q = -4; q <= 4; q++) {
    for (let r = -4; r <= 4; r++) {
      const terrain = terrainOf(q, r);
      const tid = ['river', 'mountain', 'sea'].includes(terrain) ? null : territoryOf(q, r);
      cells.push({
        q, r, terrain, territory_id: tid,
        territory_ru: tid ? `Земля ${tid}` : null, territory_en: tid ? `Land ${tid}` : null,
        is_starter_zone: false, region_key: 'center'
      });
    }
  }
  return cells;
}

function scene(extra = {}) {
  return buildMapScene({
    center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 },
    cells: world(() => 'meadow'), lang: 'ru', now: NOW, ...extra
  });
}

const tileAt = (s, q, r) => s.tiles.find((t) => t.q === q && t.r === r);
const objectsAt = (s, q, r) => tileAt(s, q, r).objects;

describe('mapScene', () => {
  test('радиус 2 — 19 клеток, центр — клетка слайма в середине картинки', () => {
    expect(cellsInRadius({ q: 5, r: -3 }, 2)).toHaveLength(19);
    const s = scene();
    expect(s.tiles).toHaveLength(19);
    expect(s.tiles.every((t) => hex.distance({ q: 0, r: 0 }, t) <= 2)).toBe(true);
    const c = tileAt(s, 0, 0);
    expect(c.x).toBeCloseTo(MAP_RENDER.width / 2);
    expect(c.y).toBeCloseTo(MAP_RENDER.originY);
  });

  test('за краем мира клеток нет — их не рисуем', () => {
    const cells = world(() => 'meadow').filter((c) => c.q >= 0);
    const s = scene({ cells });
    expect(s.tiles.every((t) => t.q >= 0)).toBe(true);
    expect(s.tiles.length).toBeLessThan(19);
  });

  test('порядок: ряды сзади вперёд (3-4-5-4-3), в ряду слева направо', () => {
    const s = scene();
    expect(s.rows.map((r) => r.r)).toEqual([-2, -1, 0, 1, 2]);
    expect(s.rows.map((r) => r.tiles.length)).toEqual([3, 4, 5, 4, 3]);
    for (const row of s.rows) {
      const xs = row.tiles.map((t) => t.x);
      expect(xs).toEqual([...xs].sort((a, b) => a - b));
    }
  });

  test('высота плитки: река ниже, горы — на общем уровне (пик картинкой); боковая грань по ландшафту', () => {
    const s = scene({ cells: world((q) => (q < 0 ? 'river' : q > 0 ? 'mountain' : 'meadow')) });
    const river = tileAt(s, -1, 0);
    const mountain = tileAt(s, 1, 0);
    expect(river.y).toBeGreaterThan(MAP_RENDER.originY);
    expect(mountain.y).toBeCloseTo(MAP_RENDER.originY);
    expect([river.side, mountain.side, tileAt(s, 0, 0).side]).toEqual(['water', 'rock', 'earth']);
  });

  test('граница — только между видимыми клетками разных территорий', () => {
    const s = scene({ cells: world(() => 'meadow', (q) => (q < 0 ? 1 : 2)) });
    const total = s.tiles.reduce((n, t) => n + t.borders.length, 0);
    expect(total).toBeGreaterThan(0);
    // Клетка в глубине своей территории границ не имеет.
    expect(tileAt(s, 2, -1).borders).toHaveLength(0);
    // Клетки по обе стороны шва рисуют своё ребро.
    expect(tileAt(s, 0, 0).borders.length).toBeGreaterThan(0);
    expect(tileAt(s, -1, 0).borders.length).toBeGreaterThan(0);
  });

  test('река (без территории) границ не даёт', () => {
    const s = scene({ cells: world((q) => (q === -1 ? 'river' : 'meadow')) });
    expect(s.tiles.every((t) => t.borders.length === 0)).toBe(true);
  });

  test('подписи территорий по языку, без наложений', () => {
    const cells = world(() => 'meadow', (q, r) => (r < 0 ? 1 : r === 0 ? 2 : 3));
    const ru = scene({ cells });
    expect(ru.labels.map((l) => l.text).sort()).toEqual(['Земля 1', 'Земля 2', 'Земля 3']);
    const en = scene({ cells, lang: 'en' });
    expect(en.labels.map((l) => l.text).sort()).toEqual(['Land 1', 'Land 2', 'Land 3']);
    for (let i = 0; i < ru.labels.length; i++) {
      for (let j = i + 1; j < ru.labels.length; j++) {
        const a = ru.labels[i];
        const b = ru.labels[j];
        const overlap = Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2;
        expect(overlap).toBe(false);
      }
    }
  });

  test('свой слайм — в центре своей клетки; при постройке — спереди', () => {
    expect(objectsAt(scene(), 0, 0).find((o) => o.self).slot).toBe('center');
    const s = scene({ buildings: [{ q: 0, r: 0, kind: 'tavern', status: 'active' }] });
    const objs = objectsAt(s, 0, 0);
    expect(objs.find((o) => o.type === 'building')).toMatchObject({ asset: 'buildings/tavern', slot: 'center' });
    expect(objs.find((o) => o.self).slot).toBe('front');
  });

  test('чужие слаймы: свой род / чужой, метка преступника, больше трёх — «+N»', () => {
    const slimes = [
      { id: 2, q: 1, r: 0, house_id: 10, outlaw: false },
      { id: 3, q: 1, r: 0, house_id: 11, outlaw: true },
      { id: 4, q: 1, r: 0, house_id: 11 }, { id: 5, q: 1, r: 0, house_id: 11 }, { id: 6, q: 1, r: 0, house_id: 11 }
    ];
    const s = scene({ slimes });
    const figures = objectsAt(s, 1, 0).filter((o) => o.type === 'slime');
    expect(figures).toHaveLength(3);
    expect(figures.map((o) => o.asset).sort()).toEqual(['slimes/enemy', 'slimes/house', 'slimes/stranger']);
    expect(figures.find((o) => o.overlay === 'slimes/_outlaw')).toBeTruthy();
    expect(tileAt(s, 1, 0).more).toBe(2);
  });

  test('цвета слаймов: свой — по характеру, чужой — по отношению (K4)', () => {
    const s = scene({
      self: { id: 1, house_id: 10, temperament: 'sleepy' },
      slimes: [
        { id: 2, q: 1, r: 0, house_id: 10, temperament: 'minstrel', relation: 'own' },
        { id: 3, q: 1, r: 0, house_id: 11, temperament: 'glutton', relation: 'ally' },
        { id: 4, q: 0, r: 1, house_id: 12, relation: 'enemy' }, { id: 5, q: 0, r: 1, house_id: 13, relation: 'stranger' }
      ]
    });
    const assets = (q, r) => objectsAt(s, q, r).filter((o) => o.type === 'slime').map((o) => o.asset).sort();
    expect(assets(0, 0)).toEqual(['slimes/own_sleepy']);
    expect(assets(1, 0)).toEqual(['slimes/ally', 'slimes/own_minstrel']); // характер чужого на карте не виден
    expect(assets(0, 1)).toEqual(['slimes/enemy', 'slimes/stranger']);
  });

  test('слайм не прячется за постройкой клетки спереди (K4)', () => {
    const slot = (buildings) => objectsAt(scene({ buildings, slimes: [{ id: 3, q: 0, r: -1, house_id: 11 }] }), 0, -1).find((o) => o.type === 'slime').slot;
    const at = (dir) => ({ ...hex.neighbor(0, -1, dir), kind: 'tavern', status: 'active' });
    expect(slot([])).toBe('frontLeft');
    expect(slot([at('sw')])).toBe('frontRight');
    expect(slot([at('se')])).toBe('frontLeft');
  });

  test('свой слайм в списке чужих не дублируется', () => {
    const s = scene({ slimes: [{ id: 1, q: 0, r: 0, house_id: 10 }] });
    expect(objectsAt(s, 0, 0).filter((o) => o.type === 'slime')).toHaveLength(1);
  });

  test('постройки по статусу: стройка, запустение, руины; разрушенные и улучшения не рисуются', () => {
    expect(buildingAssets({ kind: 'smithy', status: 'site' })).toEqual({ asset: 'buildings/site/smithy', fallback: 'buildings/_site', overlay: null });
    expect(buildingAssets({ kind: 'smithy', status: 'neglected' })).toEqual({ asset: 'buildings/smithy', overlay: 'buildings/_neglected' });
    expect(buildingAssets({ kind: 'smithy', status: 'abandoned' })).toEqual({ asset: 'buildings/ruins/smithy', fallback: 'buildings/_ruins', overlay: null });
    expect(buildingAssets({ kind: 'town_hall', status: 'abandoned', state: { level: 3 } }).asset).toBe('buildings/ruins/town_hall_city');
    expect(buildingAssets({ kind: 'smithy', status: 'ruined' })).toBeNull();
    expect(buildingAssets({ kind: 'smithy', status: 'cancelled' })).toBeNull();
    expect(buildingAssets({ kind: 'town_hall_town', status: 'site', upgrade_of: 5 })).toBeNull();
  });

  test('ратуша — по размеру поселения из state.level', () => {
    const asset = (level) => buildingAssets({ kind: 'town_hall', status: 'active', state: level ? { level } : {} }).asset;
    expect([asset(null), asset(1), asset(2), asset(3), asset(4)]).toEqual([
      'buildings/town_hall', 'buildings/town_hall', 'buildings/town_hall_town', 'buildings/town_hall_city', 'buildings/town_hall_capital'
    ]);
  });

  test('рейд-босс — на ближайшей к слайму клетке своей территории с ландшафтом ресурса', () => {
    const cells = world((q, r) => ((q === 2 && r === -1) || (q === -2 && r === 0) ? 'grove' : 'meadow'));
    const territories = { 1: { counts: { grove: 2, meadow: 40 }, reserves: [], bosses: [{ resource: 'wood', boss_key: 'old_oak', hp: 300, max_hp: 600 }] } };
    const s = scene({ cells, territories });
    const withBoss = s.tiles.filter((t) => t.objects.some((o) => o.type === 'boss'));
    expect(withBoss).toHaveLength(1);
    expect(withBoss[0].terrain).toBe('grove');
    expect(withBoss[0].objects.find((o) => o.type === 'boss')).toMatchObject({ asset: 'monsters/old_oak', hp: 300, maxHp: 600 });
  });

  test('молодой босс: свой PNG, запасной — взрослый спрайт', () => {
    const territories = { 1: { counts: { meadow: 40 }, reserves: [], bosses: [{ resource: 'herbs', boss_key: 'thorn_giant_young', hp: 10, max_hp: 100 }] } };
    const boss = scene({ territories }).tiles.flatMap((t) => t.objects).find((o) => o.type === 'boss');
    expect(boss).toMatchObject({ asset: 'monsters/thorn_giant_young', fallbackAsset: 'monsters/thorn_giant', young: true });
  });

  test('страж руин — на клетке заброшенной постройки; без видимых руин не рисуется', () => {
    const bosses = [{ resource: 'ruins', boss_key: 'ruin_guardian', hp: 100, max_hp: 150 }];
    const s = scene({
      territories: { 1: { counts: {}, reserves: [], bosses } },
      buildings: [{ q: 1, r: -1, kind: 'manor', status: 'abandoned' }]
    });
    const objs = objectsAt(s, 1, -1);
    expect(objs.find((o) => o.type === 'building')).toMatchObject({ asset: 'buildings/ruins/manor', fallbackAsset: 'buildings/_ruins' });
    expect(objs.find((o) => o.type === 'boss').asset).toBe('monsters/ruin_guardian');
    const none = scene({ territories: { 1: { counts: {}, reserves: [], bosses } } });
    expect(none.tiles.flatMap((t) => t.objects).some((o) => o.type === 'boss')).toBe(false);
  });

  test('монстры охоты — по ландшафту, детерминированно; редкий (монетный голем) — всегда, и на клетке с постройкой', () => {
    const a = scene({ cells: world(() => 'hill') });
    const b = scene({ cells: world(() => 'hill') });
    const kinds = (s) => s.tiles.map((t) => t.objects.filter((o) => o.type === 'monster').map((o) => o.asset));
    expect(kinds(a)).toEqual(kinds(b));
    // На холме вне стартовой зоны: каменный краб и монетный голем — оба на клетке, голем помечен редким.
    const t = tileAt(a, 1, 0);
    const mobs = t.objects.filter((o) => o.type === 'monster');
    expect(mobs.map((o) => o.asset).sort()).toEqual(['monsters/coin_golem', 'monsters/stone_crab']);
    expect(mobs.find((o) => o.asset === 'monsters/coin_golem').rare).toBe(true);
    const built = scene({ cells: world(() => 'hill'), buildings: [{ q: 0, r: 1, kind: 'smithy', status: 'active' }] });
    expect(objectsAt(built, 0, 1).filter((o) => o.type === 'monster').map((o) => o.asset)).toContain('monsters/coin_golem');
    // Река — непроходима, охоты нет.
    const water = scene({ cells: world(() => 'river') });
    expect(water.tiles.flatMap((t) => t.objects).some((o) => o.type === 'monster')).toBe(false);
  });

  test('значки ресурсов: по ландшафту, уровень запаса территории', () => {
    const territories = {
      1: { counts: { hill: 61 }, reserves: [{ resource: 'stone', amount: 1, max: 100 }, { resource: 'copper_ore', amount: 0, max: 100 }], bosses: [] }
    };
    const s = scene({ cells: world(() => 'hill'), territories });
    const icons = tileAt(s, 0, 0).icons;
    // Оловянной руды нет (2026-12-12): на холме — камень и медь.
    expect(icons.map((i) => i.resource)).toEqual(['stone', 'copper_ore']);
    expect(Object.fromEntries(icons.map((i) => [i.resource, i.level]))).toEqual({ stone: 'low', copper_ore: 'depleted' });
    expect(icons[0].asset).toBe('resources/stone');
  });

  test('зимой ягоды и травы — «не сезон»', () => {
    const territories = { 1: { counts: { meadow: 61 }, reserves: [], bosses: [] } };
    const winter = scene({ territories, now: new Date('2026-06-20T12:00:00Z') });
    expect(tileAt(winter, 0, 0).icons.map((i) => [i.resource, i.level])).toEqual([['berries', 'out_of_season'], ['herbs', 'out_of_season']]);
    const autumn = scene({ territories });
    expect(tileAt(autumn, 0, 0).icons.map((i) => i.level)).toEqual(['plenty', 'plenty']);
  });

  test('клетка без территории — без значков', () => {
    const s = scene({ cells: world(() => 'river'), territories: { 1: { counts: {}, reserves: [], bosses: [] } } });
    expect(s.tiles.every((t) => t.icons.length === 0)).toBe(true);
  });

  test('декор детерминирован по координатам; горы — пик картинкой на общем уровне', () => {
    const a = scene({ cells: world(() => 'grove') });
    const b = scene({ cells: world(() => 'grove') });
    const decor = (s) => s.tiles.map((t) => t.objects.filter((o) => o.type === 'decor').map((o) => o.asset));
    expect(decor(a)).toEqual(decor(b));
    expect(decor(a).every((list) => list.every((k) => /^decor\/grove_[123]$/.test(k)))).toBe(true);
    // Горы — как холмы: пик картинкой на клетке общего уровня, без отдельного декора.
    const mountains = scene({ cells: world(() => 'mountain') }).tiles;
    expect(mountains.every((t) => t.elevation === 0 && /^decor\/mountain_[12]$/.test(t.mound.asset))).toBe(true);
    expect(mountains.every((t) => !t.objects.some((o) => o.type === 'decor'))).toBe(true);
  });

  test('декор моря и лугов — не в каждой клетке и не в одном месте клетки (не ровная сетка)', () => {
    const big = (terrain) => {
      const cells = [];
      for (let q = -12; q <= 12; q++) for (let r = -12; r <= 12; r++) cells.push({ q, r, terrain, territory_id: null });
      return cells;
    };
    for (const terrain of ['sea', 'meadow']) {
      // Много сцен — много клеток: доля клеток с декором близка к DECOR.chance.
      const seen = new Map();   // клетка → смещение декора или null (сцены перекрываются)
      for (let cq = -6; cq <= 6; cq += 3) {
        for (let cr = -6; cr <= 6; cr += 3) {
          const s = buildMapScene({ center: { q: cq, r: cr }, self: { id: 1, house_id: 1 }, cells: big(terrain), lang: 'ru', now: NOW });
          for (const t of s.tiles) {
            if (t.q === cq && t.r === cr) continue;   // на клетке слайма слоты заняты им
            const d = t.objects.find((o) => o.type === 'decor');
            seen.set(`${t.q},${t.r}`, d ? `${Math.round(d.x - t.x)},${Math.round(d.y - t.y)}` : null);
          }
        }
      }
      const all = [...seen.values()];
      const withDecor = all.filter(Boolean).length;
      const offsets = new Set(all.filter(Boolean));
      const share = withDecor / all.length;
      expect(share).toBeGreaterThan(0.05);
      expect(share).toBeLessThan(terrain === 'sea' ? 0.4 : 0.65);
      expect(offsets.size).toBeGreaterThan(withDecor * 0.6);   // почти у каждого — своё место в клетке
    }
  });

  test('подпись сцены: та же обстановка — та же подпись; новый слайм рядом — другая', () => {
    expect(sceneSignature(scene())).toBe(sceneSignature(scene()));
    expect(sceneSignature(scene({ slimes: [{ id: 9, q: 1, r: 1, house_id: 3 }] }))).not.toBe(sceneSignature(scene()));
  });

  test('фон-карта: клетки за радиусом острова — плоские, в кадре, без объектов и не в острове', () => {
    const s = scene();
    expect(s.context.length).toBeGreaterThan(0);
    expect(s.context.every((c) => c.distance > MAP_RENDER.radius && c.distance <= MAP_RENDER.contextRadius)).toBe(true);
    expect(s.context.some((c) => tileAt(s, c.q, c.r))).toBe(false);
    const m = MAP_RENDER.hexSize;
    expect(s.context.every((c) => c.x >= -m && c.x <= MAP_RENDER.width + m && c.y >= -m && c.y <= MAP_RENDER.height + m)).toBe(true);
    // Плоские: холм за краем острова стоит на общем уровне, без высоты.
    const hills = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, cells: world(() => 'hill'), lang: 'ru', now: NOW
    });
    const c = hills.context.find((x) => x.q === 0 && x.r === 3);
    expect(c.y).toBeCloseTo(MAP_RENDER.originY + MAP_RENDER.hexSize * 1.5 * 3 * MAP_RENDER.squash);
  });

  test('рёбра клетки: соседи острова с ландшафтом и высотой, за краем острова — null', () => {
    const s = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world((q, r) => (q === 1 && r === 0 ? 'river' : q === 0 && r === 1 ? 'hill' : 'meadow'))
    });
    const c = tileAt(s, 0, 0);
    expect(c.edges).toHaveLength(6);
    const byDir = Object.fromEntries(c.edges.map((e) => [e.dir, e]));
    expect(byDir.e.neighbor).toEqual({ terrain: 'river', elevation: -6 });
    expect(byDir.se.neighbor).toEqual({ terrain: 'hill', elevation: 0 });   // холм — картинкой на общем уровне
    expect(byDir.w.neighbor).toEqual({ terrain: 'meadow', elevation: 0 });
    expect(byDir.e.vertices).toEqual([1, 2]);
    const rim = tileAt(s, 0, 2);
    expect(rim.edges.find((e) => e.dir === 'se').neighbor).toBeNull();
  });

  test('подпись сцены учитывает фон-карту', () => {
    const a = scene();
    const b = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world((q, r) => (hex.distance({ q: 0, r: 0 }, { q, r }) === 3 ? 'sea' : 'meadow'))
    });
    expect(sceneSignature(a)).not.toBe(sceneSignature(b));
  });

  test('сезон и погода: строки плашки без эмодзи, по языку игрока', () => {
    const { climateOf } = require('../../src/services/mapScene');
    const worldSim = require('../../src/sim/world');
    const ru = climateOf(NOW, 'ru');
    expect(ru.season).toBe(worldSim.seasonAt(NOW).key);
    expect(ru.weather).toBe(worldSim.weatherAt(NOW).key);
    expect(ru.lines).toHaveLength(2);
    expect(ru.lines[0]).toMatch(/^[А-ЯЁ][а-яё]+, день \d+$/);
    expect(ru.lines[1]).toMatch(/^[А-ЯЁ].* до \d{2}:\d{2}$/);
    expect(climateOf(NOW, 'en').lines[0]).toMatch(/^[A-Z][a-z]+, day \d+$/);
    expect(scene().climate).toEqual(ru);
  });

  test('весной пойма в разливе (шаг вдвое дольше) — клетка помечена, в другой сезон — нет', () => {
    const worldSim = require('../../src/sim/world');
    const cells = world((q, r) => (q === 1 && r === 0 ? 'floodplain' : 'meadow'));
    let spring = null;
    let summer = null;
    for (let d = 0; d < 28 && (!spring || !summer); d++) {
      const at = new Date(Date.parse('2026-12-07T12:00:00Z') + d * worldSim.DAY);
      const key = worldSim.seasonAt(at).key;
      if (key === 'spring' && !spring) spring = at;
      if (key === 'summer' && !summer) summer = at;
    }
    const at = (now) => buildMapScene({ center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, cells, lang: 'ru', now });
    expect(tileAt(at(spring), 1, 0).flooded).toBe(true);
    expect(tileAt(at(spring), 0, 0).flooded).toBe(false);
    expect(tileAt(at(summer), 1, 0).flooded).toBe(false);
  });

  test('подпись сцены меняется со сменой погоды', () => {
    const a = scene();
    const b = scene();
    b.climate = { ...b.climate, weather: b.climate.weather === 'fog' ? 'rain' : 'fog' };
    expect(sceneSignature(a)).not.toBe(sceneSignature(b));
  });

  test('подпись территории не закрывает своего слайма — уходит под него', () => {
    // Территория 2 — ряд над слаймом: её подпись по умолчанию легла бы на клетку слайма.
    const s = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world(() => 'meadow', (q, r) => (r === -1 ? 2 : 1))
    });
    const me = objectsAt(s, 0, 0).find((o) => o.self);
    for (const l of s.labels) {
      const overlapX = Math.abs(l.x - me.x) < (l.w + me.size * 1.2) / 2;
      const overlapY = Math.abs(l.y - (me.y - me.size / 2)) < (l.h + me.size + 8) / 2;
      expect(overlapX && overlapY).toBe(false);
    }
  });

  test('холм — на общем уровне, с картинкой холма; объекты на нём подняты на склон', () => {
    const { moundLift } = require('../../src/services/mapScene');
    const { MOUND } = require('../../src/constants/map-render');
    const flat = scene();
    const s = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world((q, r) => (q === 1 && r === 0 ? 'hill' : 'meadow'))
    });
    const hill = tileAt(s, 1, 0);
    expect(hill.elevation).toBe(0);
    expect(hill.y).toBeCloseTo(tileAt(flat, 1, 0).y);          // не поднят плитой
    expect(hill.mound.asset).toMatch(/^hills\/hill_[12]$/);
    for (const o of hill.objects) {
      const dx = o.x - hill.x;
      // До подъёма объект был в своём слоте; после — выше ровно на профиль купола.
      expect(o.y).toBeLessThan(hill.y + MAP_RENDER.hexSize);
      expect(moundLift(MOUND.hill, dx, 0)).toBeGreaterThanOrEqual(0);
    }
    expect(moundLift(MOUND.hill, 0, 0)).toBe(MOUND.hill.height);
    expect(moundLift(MOUND.hill, MAP_RENDER.hexSize, 0)).toBe(0);
  });

  test('граница территорий — одна линия на ребро, а не две встречные', () => {
    const s = buildMapScene({
      center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world(() => 'meadow', (q) => (q <= 0 ? 1 : 2))
    });
    const key = (b) => [[Math.round(b.x1), Math.round(b.y1)], [Math.round(b.x2), Math.round(b.y2)]]
      .map((p) => p.join(',')).sort().join('|');
    const all = s.tiles.flatMap((t) => t.borders.map(key));
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all).size).toBe(all.length);
  });

  test('дичь — запас территории: плашка под каждым монстром охоты; нет записи — полный запас, выбита — истощено', () => {
    const base = { center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW, cells: world(() => 'meadow') };
    const monsters = (s) => s.tiles.flatMap((t) => t.objects.filter((o) => o.type === 'monster'));
    const at = (reserves) => buildMapScene({ ...base, territories: { 1: { counts: { meadow: 30 }, reserves, bosses: [] } } });
    const full = at([]);
    expect(monsters(full).length).toBeGreaterThan(0);
    expect(monsters(full).every((o) => o.reserve === 'plenty')).toBe(true);
    const low = at([{ resource: 'game', amount: 5, max: 100 }]);
    expect(monsters(low).every((o) => o.reserve === 'low')).toBe(true);
    const gone = at([{ resource: 'game', amount: 0, max: 100 }]);
    expect(monsters(gone).every((o) => o.reserve === 'depleted')).toBe(true);
    expect(sceneSignature(low)).not.toBe(sceneSignature(full));
  });

  test('проснулся вожак стаи — монстров охоты на его территории нет, на соседней — есть', () => {
    const base = { center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world(() => 'meadow', (q) => (q <= 0 ? 1 : 2)) };
    const monstersOf = (s, tid) => s.tiles.filter((t) => t.territoryId === tid).flatMap((t) => t.objects.filter((o) => o.type === 'monster'));
    const calm = buildMapScene({ ...base, territories: {
      1: { counts: { meadow: 30 }, reserves: [], bosses: [] }, 2: { counts: { meadow: 30 }, reserves: [], bosses: [] }
    } });
    expect(monstersOf(calm, 1).length).toBeGreaterThan(0);
    const raid = buildMapScene({ ...base, territories: {
      1: { counts: { meadow: 30 }, reserves: [{ resource: 'game', amount: 0, max: 240 }],
        bosses: [{ resource: 'game', boss_key: 'pack_leader', hp: 400, max_hp: 500 }] },
      2: { counts: { meadow: 30 }, reserves: [], bosses: [] }
    } });
    expect(monstersOf(raid, 1)).toEqual([]);
    expect(monstersOf(raid, 2).length).toBeGreaterThan(0);
    // Сам вожак на карте есть.
    const bosses = raid.tiles.flatMap((t) => t.objects.filter((o) => o.type === 'boss'));
    expect(bosses.map((o) => o.asset)).toEqual(['monsters/pack_leader']);
    // Другой рейд-босс (не дичь) охоту не отменяет.
    const oak = buildMapScene({ ...base, territories: {
      1: { counts: { meadow: 30 }, reserves: [], bosses: [{ resource: 'wood', boss_key: 'old_oak', hp: 5, max_hp: 600 }] },
      2: { counts: { meadow: 30 }, reserves: [], bosses: [] }
    } });
    expect(monstersOf(oak, 1).length).toBeGreaterThan(0);
  });

  test('холм с постройкой — постройка на вершине (холм — сама клетка, как в Civilization)', () => {
    const plain = buildMapScene({ center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world(() => 'meadow'), buildings: [{ q: 1, r: 0, kind: 'hut', status: 'site' }] });
    const onHill = buildMapScene({ center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells: world((q, r) => (q === 1 && r === 0 ? 'hill' : 'meadow')), buildings: [{ q: 1, r: 0, kind: 'hut', status: 'site' }] });
    const b = tileAt(onHill, 1, 0).objects.find((o) => o.type === 'building');
    const b0 = tileAt(plain, 1, 0).objects.find((o) => o.type === 'building');
    expect(b0.y - b.y).toBeGreaterThan(MAP_RENDER.hexSize * 0.2);   // поднята на вершину
  });

  test('город (клетка ратуши): ни зверей, ни значков ресурсов, ни декора; ратуша крупнее с размером', () => {
    const terr = { 1: { counts: { meadow: 30 }, reserves: [], bosses: [] } };
    const cells = world(() => 'meadow').map((c) => ({ ...c, is_town: c.q === 1 && c.r === 0 }));
    const hall = (level) => buildMapScene({ center: { q: 0, r: 0 }, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW,
      cells, territories: terr, buildings: [{ id: 7, q: 1, r: 0, kind: 'town_hall', status: 'active', state: { level } }] });
    const s = hall(1);
    const town = tileAt(s, 1, 0);
    expect(town.objects.filter((o) => ['monster', 'decor'].includes(o.type))).toEqual([]);
    expect(town.icons).toEqual([]);
    // Соседняя клетка — обычная: звери и ресурсы на месте.
    expect(tileAt(s, -1, 0).objects.some((o) => o.type === 'monster')).toBe(true);
    expect(tileAt(s, -1, 0).icons.length).toBeGreaterThan(0);
    const sizeOf = (sc) => tileAt(sc, 1, 0).objects.find((o) => o.type === 'building').size;
    expect(sizeOf(s)).toBe(OBJECT_SIZE.building);
    expect(sizeOf(hall(4))).toBe(Math.round(OBJECT_SIZE.building * TOWN_HALL_SCALE[4]));
    expect(sizeOf(hall(4))).toBeGreaterThan(sizeOf(hall(2)));
    expect(sceneSignature(hall(4))).not.toBe(sceneSignature(hall(1)));
  });

  test('кварталы — маленькие домики вокруг ратуши; ратуша — основная в центре', () => {
    const s = scene({ buildings: [
      { id: 3, q: 1, r: 0, kind: 'market', status: 'active', quarter_of: 7 },
      { id: 7, q: 1, r: 0, kind: 'town_hall', status: 'active', state: { level: 2 } },
      { id: 4, q: 1, r: 0, kind: 'tavern', status: 'active', quarter_of: 7 }
    ] });
    const b = objectsAt(s, 1, 0).filter((o) => o.type === 'building');
    expect(b.find((o) => o.slot === 'center').asset).toBe('buildings/town_hall_town');
    const q = b.filter((o) => o.quarter);
    expect(q.map((o) => o.asset).sort()).toEqual(['buildings/market', 'buildings/tavern']);
    expect(q.every((o) => o.size === OBJECT_SIZE.quarter && o.slot !== 'center')).toBe(true);
    // Без колонки quarter_of — ратуша всё равно основная.
    expect(splitCellBuildings([{ kind: 'market' }, { kind: 'town_hall' }]).main.kind).toBe('town_hall');
  });

  test('шалаш клетку не занимает: рядом с постройкой — сбоку и меньше; один — в центре', () => {
    const both = scene({ buildings: [
      { id: 1, q: 1, r: 0, kind: 'hut', status: 'active' },
      { id: 2, q: 1, r: 0, kind: 'storage', status: 'active' }
    ] });
    const b = objectsAt(both, 1, 0).filter((o) => o.type === 'building');
    expect(b.find((o) => o.slot === 'center').asset).toBe('buildings/storage');
    const hut = b.find((o) => o.asset === 'buildings/hut');
    expect(hut.slot).not.toBe('center');
    expect(hut.size).toBe(OBJECT_SIZE.hutBeside);
    const alone = scene({ buildings: [{ id: 1, q: 1, r: 0, kind: 'hut', status: 'active' }] });
    expect(objectsAt(alone, 1, 0).find((o) => o.type === 'building')).toMatchObject({ slot: 'center', size: OBJECT_SIZE.building });
    // Стройка улучшения отдельно не рисуется.
    const up = scene({ buildings: [
      { id: 7, q: 1, r: 0, kind: 'town_hall', status: 'active', state: { level: 1 } },
      { id: 8, q: 1, r: 0, kind: 'town_hall_town', status: 'site', upgrade_of: 7 }
    ] });
    expect(objectsAt(up, 1, 0).filter((o) => o.type === 'building')).toHaveLength(1);
  });

  test('рейд-босс — на постоянной клетке территории: слайм перешёл — босс на той же клетке', () => {
    // Территория 1 — полоса q от -4 до 4, r от -1 до 1; вожак ходит по лугам — середина (0, 0).
    const cells = world(() => 'meadow', (q, r) => (Math.abs(r) <= 1 ? 1 : 2));
    const all = cells.filter((c) => c.territory_id === 1).map((c) => ({ q: c.q, r: c.r, terrain: c.terrain }));
    const info = { counts: {}, reserves: [], bosses: [{ resource: 'game', boss_key: 'pack_leader', hp: 400, max_hp: 500 }], cells: all, ruins: [] };
    const at = (center) => buildMapScene({ center, self: { id: 1, house_id: 10 }, lang: 'ru', now: NOW, cells, territories: { 1: info } })
      .tiles.filter((t) => t.objects.some((o) => o.type === 'boss')).map((t) => [t.q, t.r]);
    expect(at({ q: 0, r: 0 })).toEqual([[0, 0]]);
    expect(at({ q: 1, r: 0 })).toEqual([[0, 0]]);
    expect(at({ q: -1, r: 1 })).toEqual([[0, 0]]);
    // Постоянная клетка вне острова — босса на этой картинке нет.
    expect(at({ q: 4, r: 0 })).toEqual([]);
  });

  test('bossCell: середина, если подходит по ландшафту; иначе первая подходящая по (q, r); руины — первая по (q, r)', () => {
    const cells = [
      { q: -1, r: 0, terrain: 'meadow' }, { q: 0, r: 0, terrain: 'meadow' }, { q: 1, r: 0, terrain: 'grove' },
      { q: 2, r: 0, terrain: 'grove' }
    ];
    expect(bossCell({ resource: 'game' }, cells)).toMatchObject({ q: 0, r: 0 });
    const wood = 'wood';   // лес — роща (grove), не луг
    expect(bossCell({ resource: wood }, cells)).toMatchObject({ q: 1, r: 0 });
    // Порядок клеток на входе не важен.
    expect(bossCell({ resource: wood }, [...cells].reverse())).toMatchObject({ q: 1, r: 0 });
    expect(bossCell({ resource: 'ruins' }, cells, [{ q: 3, r: 1 }, { q: 2, r: 5 }])).toEqual({ q: 2, r: 5 });
    expect(bossCell({ resource: 'ruins' }, cells, [])).toBeNull();
  });

  test('границы стран: ребро к другой стране или ничьей земле — линия цвета страны; край острова и стартовая зона — нет', () => {
    const { realmColor } = require('../../src/services/biomeMap');
    // Территория 1 (q ≤ 0) — своя страна 7, территория 2 (q = 1) — чужая страна 9, 3 (q ≥ 2) — ничья.
    const cells = world(() => 'meadow', (q) => (q <= 0 ? 1 : q === 1 ? 2 : 3));
    const realms = { 1: { rulerId: 7, own: true }, 2: { rulerId: 9, own: false } };
    const s = scene({ cells, realms });
    const own = tileAt(s, 0, 0);
    expect(own.realm).toEqual({ rulerId: 7, own: true });
    // (0,0) граничит с (1,0) и (1,-1) — чужая страна: два ребра своей линии.
    expect(own.realmBorders).toHaveLength(2);
    expect(own.realmBorders.every((b) => b.color === realmColor(7).hex && b.own)).toBe(true);
    // Внутри страны и у края острова границы нет.
    expect(tileAt(s, -1, 0).realmBorders).toEqual([]);
    expect(tileAt(s, -2, 0).realmBorders).toEqual([]);
    // Чужая страна рисует свою линию на тех же рёбрах — видны обе; к ничьей земле — тоже граница.
    const theirs = tileAt(s, 1, 0);
    expect(theirs.realmBorders.length).toBeGreaterThan(2);
    expect(theirs.realmBorders.every((b) => b.color === realmColor(9).hex && !b.own)).toBe(true);
    expect(tileAt(s, 2, 0).realm).toBeNull();
    expect(tileAt(s, 2, 0).realmBorders).toEqual([]);
    // Линия — внутри своей клетки (ближе к центру, чем ребро).
    const b = own.realmBorders[0];
    const mid = { x: (b.x1 + b.x2) / 2, y: (b.y1 + b.y2) / 2 };
    expect(Math.hypot(mid.x - own.x, mid.y - own.y)).toBeLessThan(MAP_RENDER.hexSize * 0.86);
    // Без стран — как раньше; страна в подписи сцены (кеш картинки).
    expect(scene({ cells }).tiles.every((t) => !t.realm && !t.realmBorders.length)).toBe(true);
    expect(sceneSignature(s)).not.toBe(sceneSignature(scene({ cells })));
    // Стартовая зона — не страна.
    const starter = scene({ cells: cells.map((c) => ({ ...c, is_starter_zone: c.territory_id === 1 })), realms });
    expect(tileAt(starter, 0, 0).realm).toBeNull();
  });

  test('подписи стран — за пределами острова, со стороны клеток страны, не на подписях территорий', () => {
    // Своя страна — левая часть (q ≤ -1), чужая — правая (q ≥ 1); посередине — ничья.
    const cells = world(() => 'meadow', (q) => (q <= -1 ? 1 : q >= 1 ? 2 : 3));
    const realms = { 1: { rulerId: 7, own: true, name: 'Хогвардс' }, 2: { rulerId: 9, own: false, name: 'Улей' } };
    const s = scene({ cells, realms });
    expect(s.realmLabels.map((l) => l.text)).toEqual(['Хогвардс', 'Улей']);   // своя — первой
    const [mine, theirs] = s.realmLabels;
    expect(mine.own).toBe(true);
    expect(mine.x).toBeLessThan(s.tiles.find((t) => t.q === 0 && t.r === 0).x);     // слева, где её клетки
    expect(theirs.x).toBeGreaterThan(s.tiles.find((t) => t.q === 0 && t.r === 0).x);
    const S = MAP_RENDER.hexSize;
    for (const l of s.realmLabels) {
      // Не на гексах острова и в пределах листа.
      for (const t of s.tiles) {
        const overX = Math.abs(l.x - t.x) < l.w / 2 + S * 0.86;
        const overY = l.y + l.h / 2 > t.y - S * MAP_RENDER.squash && l.y - l.h / 2 < t.y + S * MAP_RENDER.squash;
        expect(overX && overY).toBe(false);
      }
      expect(l.x - l.w / 2).toBeGreaterThan(0);
      expect(l.x + l.w / 2).toBeLessThan(s.width);
      // Не на подписях территорий.
      for (const t of s.labels) {
        expect(Math.abs(l.x - t.x) < (l.w + t.w) / 2 && Math.abs(l.y - t.y) < (l.h + t.h) / 2).toBe(false);
      }
    }
    // Без названия — без подписи; без стран — пусто; подпись — в подписи сцены (кеш картинки).
    expect(scene({ cells }).realmLabels).toEqual([]);
    expect(scene({ cells, realms: { 1: { rulerId: 7, own: true } } }).realmLabels).toEqual([]);
    expect(sceneSignature(s)).not.toBe(sceneSignature(scene({ cells, realms: { ...realms, 2: { ...realms[2], name: 'Рой' } } })));
  });
});

describe('mapScene: туман войны (GDD §15.6)', () => {
  test('клетка в тумане — только ландшафт: без зверей, боссов и значков запаса; метка fog; подпись сцены другая', () => {
    const territories = { 1: { reserves: [], counts: { meadow: 49 }, bosses: [] } };
    const open = scene({ territories });
    const far = { q: 2, r: 0 };
    expect(objectsAt(open, far.q, far.r).some((o) => o.type === 'monster')).toBe(true);
    expect(tileAt(open, far.q, far.r).icons.length).toBeGreaterThan(0);
    expect(tileAt(open, far.q, far.r).fog).toBeUndefined();

    const fogged = scene({ territories, hidden: new Set([hex.key(far.q, far.r)]) });
    const t = tileAt(fogged, far.q, far.r);
    expect(t.fog).toBe(true);
    expect(t.objects.filter((o) => o.type === 'monster' || o.type === 'boss')).toEqual([]);
    expect(t.icons).toEqual([]);
    expect(t.objects.some((o) => o.type === 'decor') || t.terrain === 'meadow').toBe(true); // ландшафт и декор — как были
    expect(objectsAt(fogged, 1, 0).some((o) => o.type === 'monster')).toBe(true); // соседняя видимая — со зверями
    expect(sceneSignature(fogged)).not.toBe(sceneSignature(open));
  });
});

describe('mapScene: путь слайма по окрестности (GDD §15.5)', () => {
  test('без пути — route в сцене нет, подпись как раньше (регрессия)', () => {
    const s = scene();
    expect(s.route).toBeUndefined();
    expect(sceneSignature(scene({ route: [] }))).toBe(sceneSignature(s));
  });

  test('цель на острове — точки от слайма по клеткам и флажок', () => {
    const s = scene({ route: [{ q: 1, r: 0 }, { q: 2, r: 0 }] });
    const c = tileAt(s, 0, 0);
    expect(s.route).toMatchObject({ target: true, exit: false });
    expect(s.route.points).toHaveLength(3);
    expect(s.route.points[0]).toEqual({ x: c.x, y: c.y });
    expect(s.route.points[2]).toEqual({ x: tileAt(s, 2, 0).x, y: tileAt(s, 2, 0).y });
    expect(sceneSignature(s)).not.toBe(sceneSignature(scene()));
    expect(sceneSignature(s)).not.toBe(sceneSignature(scene({ route: [{ q: 0, r: 1 }, { q: 0, r: 2 }] })));
  });

  test('путь уходит за край — линия до середины ребра острова, без флажка', () => {
    const s = scene({ route: [{ q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }, { q: 4, r: 0 }] });
    expect(s.route).toMatchObject({ target: false, exit: true });
    expect(s.route.points).toHaveLength(4);
    const edge = s.route.points[3];
    const t2 = tileAt(s, 2, 0);
    expect(edge.x).toBeGreaterThan(t2.x);
    expect(edge.x).toBeLessThan(t2.x + MAP_RENDER.hexSize);
  });

  test('первая клетка пути — клетка слайма — пропускается; путь, весь за краем мира, не рисуется', () => {
    expect(scene({ route: [{ q: 0, r: 0 }, { q: 1, r: 0 }] }).route.points).toHaveLength(2);
    const cells = world(() => 'meadow').filter((c) => !(c.q === 1 && c.r === 0));
    expect(scene({ cells, route: [{ q: 7, r: 0 }] }).route).toBeUndefined();
  });
});
