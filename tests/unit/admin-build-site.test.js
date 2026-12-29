'use strict';

// /admin_build_site (баг 2026-12-18 «не смог начать дело (builder_skill)») — без базы.

jest.mock('../../src/repositories/land', () => ({
  cellOccupied: jest.fn(async () => false),
  createBuilding: jest.fn(async (db, b) => ({ id: 77, used: {}, territory_id: b.territoryId, q: b.q, r: b.r })),
  siteStock: jest.fn(async () => ({})),
  addSiteStock: jest.fn(async () => {}),
  getTerritory: jest.fn(async (db, id) => ({ id, name_ru: 'Т', name_en: 'T' })),
  takeSiteStock: jest.fn(async () => {})
}));
jest.mock('../../src/services/decreeService', () => ({
  realmCells: jest.fn(async () => [{ terrain: 'grove' }, { terrain: 'meadow' }]),
  getDecree: jest.fn(async () => null),
  scheduleUpkeep: jest.fn(async () => {})
}));
const decreeService = require('../../src/services/decreeService');
const land = require('../../src/repositories/land');
const { placeFullSite, parseBuildSiteArgs, ADMIN_SITE_KIND, ADMIN_SITE_BUILDER } = require('../../src/services/adminBuildSiteService');
const { BUILDINGS } = require('../../src/constants/buildings');

function dbWith({ slime = { id: 5, house_id: 3, state: 'alive', activity: null }, site = null, territories = [{ id: 9 }] } = {}) {
  return {
    query: jest.fn(async (sql) => {
      if (sql.startsWith('SELECT id, house_id')) return { rows: slime ? [slime] : [] };
      if (sql.includes('FROM buildings b JOIN territories')) return { rows: site ? [site] : [] };
      if (sql.startsWith('SELECT * FROM territories')) return { rows: territories };
      if (sql.startsWith('SELECT q, r, terrain')) return { rows: [{ q: 1, r: 2, terrain: 'meadow' }] };
      return { rows: [] };
    })
  };
}

describe('/admin_build_site', () => {
  beforeEach(() => jest.clearAllMocks());

  test('стройка, где нужна практика «Строительства» больше нуля', () => {
    expect(ADMIN_SITE_BUILDER).toBe(BUILDINGS[ADMIN_SITE_KIND].builder);
    expect(ADMIN_SITE_BUILDER).toBeGreaterThan(0);
  });

  test('нет слайма, погиб, занят, нет земли — отказ, ничего не строит', async () => {
    expect(await placeFullSite(dbWith({ slime: null }), 5)).toEqual({ ok: false, reason: 'no_slime' });
    expect(await placeFullSite(dbWith({ slime: { id: 5, house_id: 3, state: 'dead' } }), 5)).toEqual({ ok: false, reason: 'dead' });
    expect(await placeFullSite(dbWith({ slime: { id: 5, house_id: 3, state: 'alive', activity: { type: 'move' } } }), 5)).toEqual({ ok: false, reason: 'busy' });
    expect(await placeFullSite(dbWith({ territories: [] }), 5)).toEqual({ ok: false, reason: 'no_land' });
    expect(land.createBuilding).not.toHaveBeenCalled();
  });

  test('новая стройка своего рода со всеми материалами, слайм — на её клетку', async () => {
    const db = dbWith();
    const r = await placeFullSite(db, 5);
    expect(r).toMatchObject({ ok: true, siteId: 77, cell: { q: 1, r: 2 }, created: true });
    expect(land.createBuilding).toHaveBeenCalledWith(db, expect.objectContaining({ kind: ADMIN_SITE_KIND, houseId: 3, territoryId: 9 }));
    const added = Object.fromEntries(land.addSiteStock.mock.calls.map(([, id, k, n]) => (expect(id).toBe(77), [k, n])));
    expect(added).toEqual(BUILDINGS[ADMIN_SITE_KIND].cost);
    expect(db.query.mock.calls.some(([sql, p]) => sql.startsWith('UPDATE slimes') && p[0] === 5)).toBe(true);
  });

  test('повтор — та же стройка, долиты только недостающие материалы', async () => {
    land.siteStock.mockResolvedValueOnce({ wood: 40, stone: 20, hide: 4 });
    const r = await placeFullSite(dbWith({ site: { id: 50, used: {}, territory_id: 9, q: 3, r: 4 } }), 5);
    expect(r).toMatchObject({ ok: true, siteId: 50, created: false, cell: { q: 3, r: 4 } });
    expect(land.createBuilding).not.toHaveBeenCalled();
    expect(land.addSiteStock.mock.calls.map(([, id, k, n]) => [id, k, n])).toEqual([[50, 'hide', 6]]);
  });

  test('аргументы: пусто — со всеми материалами, gather — без добываемого, прочее — подсказка', () => {
    expect(parseBuildSiteArgs('')).toEqual({ gather: false });
    expect(parseBuildSiteArgs(' Gather ')).toEqual({ gather: true });
    expect(parseBuildSiteArgs('empty')).toBeNull();
  });

  test('gather (баг 2026-12-29): дерево с рощи страны не снесено, камень и шкуры — да, указ «🏗 Стройка» без платы', async () => {
    const db = dbWith();
    const now = new Date('2026-12-29T12:00:00Z');
    const r = await placeFullSite(db, 5, { gather: true, now });
    expect(r).toMatchObject({ ok: true, siteId: 77, missing: ['wood'] });
    const added = Object.fromEntries(land.addSiteStock.mock.calls.map(([, , k, n]) => [k, n]));
    expect(added).toEqual({ stone: 20, hide: 10 });
    const decree = db.query.mock.calls.find(([sql]) => sql.startsWith('UPDATE houses SET decree_kind'));
    expect(decree[1]).toEqual([3, now]);
    expect(decreeService.scheduleUpkeep).toHaveBeenCalledWith(db, 3, now);
  });

  test('gather повтором: снесённое дерево убрано, указ «Стройка» уже есть — не трогается', async () => {
    decreeService.getDecree.mockResolvedValueOnce({ kind: 'build' });
    land.siteStock.mockResolvedValueOnce({ wood: 40, stone: 20, hide: 10 }).mockResolvedValueOnce({ wood: 40, stone: 20, hide: 10 });
    const db = dbWith({ site: { id: 50, used: {}, territory_id: 9, q: 3, r: 4 } });
    const r = await placeFullSite(db, 5, { gather: true });
    expect(r).toMatchObject({ ok: true, siteId: 50, created: false, missing: ['wood'] });
    expect(land.takeSiteStock).toHaveBeenCalledWith(db, 50, { wood: 40 });
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE houses'))).toBe(false);
    expect(decreeService.scheduleUpkeep).not.toHaveBeenCalled();
  });

  test('gather: на земле страны нечего добывать для стройки — отказ, ничего не строит', async () => {
    decreeService.realmCells.mockResolvedValueOnce([{ terrain: 'meadow' }]);
    expect(await placeFullSite(dbWith(), 5, { gather: true })).toEqual({ ok: false, reason: 'no_gather' });
    decreeService.realmCells.mockResolvedValueOnce([]);
    expect(await placeFullSite(dbWith(), 5, { gather: true })).toEqual({ ok: false, reason: 'no_land' });
    expect(land.createBuilding).not.toHaveBeenCalled();
  });
});
