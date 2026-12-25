// «Последние дела» (GDD §8.3), примерный запас (§3.6.1) и метка «не затирать» (§8.1.3).

const { diaryEntry, diaryText, stacks, DIARY_TYPES } = require('../../src/sim/diary');
const { approxReserve, reserveRunsOut } = require('../../src/sim/world');
const { tagData, keepData, untagData } = require('../../src/sim/slime-tag');
const { slimeTagMiddleware } = require('../../src/middlewares/slime-tag');
const { translate } = require('../../src/locales');

const t = (key, params) => translate('ru', key, params);

describe('дневник слайма', () => {
  test('строка записи: предметы, имена экранируются, стопки разного качества — вместе', () => {
    expect(diaryText(t, diaryEntry({ type: 'gather.success', params: { resource: 'berries', quantity: 3 } }))).toBe('добыл: 🫐 Ягоды ×3');
    expect(diaryText(t, diaryEntry({ type: 'trade.done', params: { with: '<Буль>' } }), (s) => s.replace(/</g, '&lt;'))).toContain('&lt;Буль>');
    expect(stacks([{ item: 'berries', quantity: 2 }, { item: 'berries', quantity: 1 }])).toEqual([{ typeKey: 'berries', quantity: 3 }]);
    expect(diaryEntry({ type: 'war.end_unknown', params: {} })).toBeNull();
  });

  test('у каждого вида есть текст на обоих языках — и без параметров записи', () => {
    const roles = ['sweeper', 'healer', 'guard'];
    for (const type of DIARY_TYPES) {
      for (const role of type === 'settlement.work' ? roles : [undefined]) {
        const e = diaryEntry({ type, params: { role } });
        for (const lang of ['ru', 'en']) expect(translate(lang, e.key)).not.toBe(e.key);
      }
    }
  });
});

test('запас: до 10 точно, дальше шаг 5; на исходе — меньше 10 %, но не ноль', () => {
  expect([0, 7, 10, 41, 118].map(approxReserve)).toEqual([0, 7, 10, 40, 120]);
  expect(reserveRunsOut(11, 120)).toBe(true);
  expect(reserveRunsOut(12, 120)).toBe(false);
  expect(reserveRunsOut(0, 120)).toBe(false);
});

describe('кнопка сообщения с шуткой', () => {
  test('метка «~»: со слаймом и без; обычная «@» — как была', () => {
    expect(keepData(tagData('a:ga:berries', 7))).toBe('a:ga:berries~7');
    expect(keepData('s:open')).toBe('s:open~');
    expect(untagData('a:ga:berries~7')).toEqual({ data: 'a:ga:berries', slimeId: 7, keep: true });
    expect(untagData('s:open~')).toEqual({ data: 's:open', slimeId: null, keep: true });
    expect(untagData('m:work@7')).toEqual({ data: 'm:work', slimeId: 7, keep: false });
    expect(untagData('m:work')).toEqual({ data: 'm:work', slimeId: null, keep: false });
  });

  test('экран приходит новым сообщением, старое не правится и не удаляется', async () => {
    const calls = [];
    const ctx = {
      callbackQuery: { data: 's:open~' }, reply: async (text) => calls.push(['reply', text]),
      editMessageText: async () => calls.push(['edit']), deleteMessage: async () => calls.push(['delete'])
    };
    await slimeTagMiddleware({ database: {} })(ctx, async () => { await ctx.deleteMessage(); await ctx.editMessageText('экран'); });
    expect(ctx.callbackQuery.data).toBe('s:open');
    expect(calls).toEqual([['reply', 'экран']]);
  });
});
