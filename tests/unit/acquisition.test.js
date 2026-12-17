// Источник игрока из параметра /start (GDD §12.1).
const { parseStartPayload } = require('../../src/services/acquisition');

describe('parseStartPayload', () => {
  test('ссылка с сайта: site_<страница> → источник site и страница', () => {
    expect(parseStartPayload('site_ru_hero')).toEqual({ source: 'site', slug: 'ru_hero' });
    expect(parseStartPayload(' site_EN_final ')).toEqual({ source: 'site', slug: 'en_final' });
    expect(parseStartPayload('site_alpha_2026-12-17')).toEqual({ source: 'site', slug: 'alpha_2026-12-17' });
  });

  test('без параметра, чужой источник или мусор — нет источника', () => {
    for (const p of [undefined, null, '', 'site', 'site_', 'ads_tg1', 'seo_farm', 'site_<b>', 'site_' + 'x'.repeat(59), 'SITE_ru']) {
      expect(parseStartPayload(p)).toBeNull();
    }
  });
});

describe('ensurePlayer: источник игрока не роняет регистрацию', () => {
  const players = require('../../src/repositories/players');
  const { ensurePlayer } = require('../../src/services/playerService');
  // Транзакция-заглушка: «создали» игрока, БД не нужна.
  const fakeDb = (created) => ({ transaction: async () => ({ user: {}, house: {}, slime: { id: 1 }, created }) });

  afterEach(() => jest.restoreAllMocks());

  test('новый игрок с источником — источник пишется; старый — нет', async () => {
    const spy = jest.spyOn(players, 'setAcquisition').mockResolvedValue();
    await ensurePlayer(fakeDb(true), { userId: 7, language: 'ru', acquisition: { source: 'site', slug: 'ru_hero' } });
    expect(spy).toHaveBeenCalledWith(expect.anything(), 7, { source: 'site', slug: 'ru_hero' });
    spy.mockClear();
    await ensurePlayer(fakeDb(false), { userId: 7, language: 'ru', acquisition: { source: 'site', slug: 'ru_hero' } });
    await ensurePlayer(fakeDb(true), { userId: 8, language: 'ru' });
    expect(spy).not.toHaveBeenCalled();
  });

  test('сбой записи (нет миграции 0052) — игрок всё равно создан, ошибка в лог', async () => {
    jest.spyOn(players, 'setAcquisition').mockRejectedValue(new Error('column "acq_source" does not exist'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const res = await ensurePlayer(fakeDb(true), { userId: 9, language: 'ru', acquisition: { source: 'site', slug: 'en_final' } });
    expect(res.created).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[ACQ]'));
  });
});
