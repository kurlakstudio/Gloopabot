// Род без имени подписывается «безфамильный» везде (GDD §3.7, §6.3.1; пожелание игрока 2026-12-12).

const realm = require('../../src/repositories/realm');
const { renderMessage } = require('../../src/worker/sender');
const { renderPvp, houseTag } = require('../../src/handlers/pvp-view');
const { houseName, whose } = require('../../src/handlers/land-view');
const { translate } = require('../../src/locales');

const tr = (lang) => (k, p) => translate(lang, k, p);
const dbWith = (row) => ({ query: jest.fn(async () => ({ rows: row ? [row] : [] })) });

describe('realm.houseLabel / houseLabelParam', () => {
  test('у рода есть имя — имя', async () => {
    expect(await realm.houseLabel(dbWith({ name: 'Липкие' }), 1)).toBe('Липкие');
    expect(await realm.houseLabelParam(dbWith({ name: 'Липкие <Б>' }), 1)).toBe('Липкие <Б>');
    expect(await realm.houseLabelParam(dbWith({ name: 'Липкие <Б>' }), 1, { html: true })).toBe('Липкие &lt;Б&gt;');
  });

  test('без имени — «безфамильный» на языке игрока, а не имя первого слайма', async () => {
    expect(await realm.houseLabel(dbWith({ name: null }), 1)).toBe('безфамильный');
    expect(await realm.houseLabel(dbWith({ name: null }), 1, 'en')).toBe('nameless');
    expect(await realm.houseLabelParam(dbWith({ name: null }), 1)).toEqual({ key: 'common.house_nameless' });
  });

  test('рода нет — «?»', async () => {
    expect(await realm.houseLabel(dbWith(null), 1)).toBe('?');
    expect(await realm.houseLabelParam(dbWith(null), 1)).toBe('?');
  });
});

describe('sender: параметр-ключ переводится на язык получателя', () => {
  test('{ key } → перевод; строки как были (регрессия)', () => {
    const payload = { key: 'realm.accepted', params: { by: { key: 'common.house_nameless' } } };
    expect(renderMessage(payload, 'ru')).toContain('безфамильный');
    expect(renderMessage(payload, 'en')).toContain('nameless');
    expect(renderMessage({ key: 'realm.accepted', params: { by: 'Липкие' } }, 'ru')).toContain('Липкие');
  });
});

describe('бой ПК: род соперника', () => {
  const snap = { me: 'Плевака', them: 'Чудной Толстяк 4622', myHp: 31, myMax: 50, theirHp: 59, theirMax: 59, round: 1, side: 'a' };

  test('без имени — «(безфамильный)», с именем — «(род «…»)»', () => {
    expect(renderPvp(tr('ru'), { ...snap, themHouse: null }).text.split('\n')[0])
      .toBe('⚔️ <b>Плевака</b> против <b>Чудной Толстяк 4622</b> (безфамильный)');
    expect(renderPvp(tr('ru'), { ...snap, themHouse: 'Липкие <Б>' }).text.split('\n')[0])
      .toBe('⚔️ <b>Плевака</b> против <b>Чудной Толстяк 4622</b> (род «Липкие &lt;Б&gt;»)');
    expect(houseTag(tr('en'), null)).toBe('(nameless)');
    expect(houseTag(tr('ru'), 'Липкие <Б>', { html: false })).toBe('(род «Липкие <Б>»)');
  });

  test('регрессия: старый снимок без themHouse — заголовок как раньше', () => {
    expect(renderPvp(tr('ru'), snap).text.split('\n')[0]).toBe('⚔️ <b>Плевака</b> против <b>Чудной Толстяк 4622</b>');
  });
});

describe('земля и постройки', () => {
  const ctx = { lang: 'ru', t: tr('ru') };

  test('владелец без имени — «безфамильный»; с именем — имя (регрессия)', () => {
    expect(houseName(ctx, { house_name: null, first_slime: 'Липкий Буль 4821' })).toBe('безфамильный');
    expect(houseName(ctx, { house_name: 'Липкие', first_slime: 'Липкий Буль 4821' })).toBe('Липкие');
  });

  test('чья постройка: свой род / род «имя» / безфамильный род', async () => {
    expect(await whose(null, ctx, { house_id: 1, house_name: null }, 1)).toBe('твой род');
    expect(await whose(null, ctx, { house_id: 2, house_name: 'Липкие' }, 1)).toBe('род «Липкие»');
    expect(await whose(null, ctx, { house_id: 2, house_name: null, first_slime: 'Буль' }, 1)).toBe('безфамильный род');
    expect(await whose(dbWith({ id: 2, name: null }), ctx, { house_id: 2 }, 1)).toBe('безфамильный род');
  });
});
