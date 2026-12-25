'use strict';

// Read-модели этапа 7 (GDD §3.6.1, §5.1.2, §7.1, §8.1, §8.4, §8.5, §9.2; §13.8): бой и охота в
// «Делах», путь новичка, книги, вдохновение и уведомления на 🟢, справочник. Без БД.

const { workActions, fightOf, FIGHT_ACTIONS } = require('../../src/views/workView');
const { profileActions, tutorialBlock, notifyOf, TZ_LIMIT } = require('../../src/views/profileView');
const { guideView, SECTIONS } = require('../../src/views/guideView');
const { messageText } = require('../../src/views/feedView');
const { unlockedFor } = require('../../src/views/common');
const { COMBAT, MONSTERS } = require('../../src/constants/monsters');
const { DIGEST_HOURS, ALERT_CATEGORIES } = require('../../src/constants/digest');
const { STEPS } = require('../../src/sim/tutorial');

const all = () => true;
const free = { id: 1, house_id: 10, state: 'alive', activity: null, q: 0, r: 0 };
const names = (list) => list.map((a) => a.name);
const resources = [{ resource: 'berries', minutes: 5, inSeason: true, depleted: false }];

describe('workActions: охота и бой', () => {
  const bosses = [{ id: 7, bossKey: 'pack_leader', ruins: false }, { id: 8, bossKey: 'ruin_guardian', ruins: true }];

  test('свободен: сбор, охота по зверям клетки, бой с боссом и стражем руин, сон', () => {
    const a = workActions(free, { resources, shelter: null, monsters: ['slug_beetle', 'biter_hare'], bosses }, all);
    expect(names(a)).toEqual(['gather', 'hunt', 'raid', 'raid', 'sleep']);
    expect(a[1]).toEqual({ name: 'hunt', monsters: ['slug_beetle', 'biter_hare'] });
    expect(a[2]).toEqual({ name: 'raid', bossId: 7, bossKey: 'pack_leader', ruins: false });
    expect(a[3]).toMatchObject({ bossId: 8, ruins: true });
  });

  test('зверей нет — охоты нет; путь новичка не пройден — охоты нет (боссы скрывает модель)', () => {
    expect(names(workActions(free, { resources, shelter: null, monsters: [], bosses }, all))).toEqual(['gather', 'raid', 'raid', 'sleep']);
    expect(names(workActions(free, { resources, shelter: null, monsters: ['slug_beetle'], bosses: [] }, unlockedFor({ tutorial: { steps: {} } })))).toEqual(['gather', 'sleep']);
  });

  test('в бою — только четыре хода; снимок боя — раунд, здоровье монстра, прошлый раунд, таймер хода', () => {
    const activity = {
      type: 'fight', monster: 'biter_hare', monster_hp: 12, round: 3, afk: false, tactic: 'block',
      last: { slimeAction: 'melee', monsterAction: 'block', damageToMonster: 4, damageToSlime: 2 }, turn_until: '2026-01-01T00:00:30.000Z'
    };
    const slime = { ...free, activity };
    expect(names(workActions(slime, { resources, shelter: null, monsters: ['biter_hare'], bosses }, all))).toEqual(FIGHT_ACTIONS.map(() => 'fight_turn'));
    expect(fightOf(slime)).toEqual({
      monster: 'biter_hare', round: 3, monsterHp: 12, monsterMax: MONSTERS.biter_hare.hp, boss: null, afk: false, tactic: 'block',
      last: { me: 'melee', it: 'block', dealt: 4, taken: 2, wanted: null }, turnUntil: '2026-01-01T00:00:30.000Z', turnSeconds: COMBAT.manualTurnSeconds,
      staminaCost: COMBAT.staminaCost, tiredRestore: COMBAT.tiredBlockRestore
    });
    // Ход заменён блоком без сил (баг-репорт 2026-12-15) — сайт видит, что выбирал игрок.
    const forced = { ...activity, last: { ...activity.last, slimeAction: 'block', wanted: 'melee' } };
    expect(fightOf({ ...free, activity: forced }).last).toMatchObject({ me: 'block', wanted: 'melee' });
    expect(fightOf({ ...free, activity: { ...activity, raid_boss_id: '9', monster_max: 300, monster_hp: -1 } })).toMatchObject({ boss: 9, monsterMax: 300, monsterHp: 0 });
    expect(fightOf(free)).toBeNull();
  });
});

describe('tutorialBlock', () => {
  test('новый игрок: шаг «имя», все шаги не закрыты, раздел кнопки нет', () => {
    const b = tutorialBlock({ tutorial: {} }, []);
    expect(b).toMatchObject({ step: 'name', n: 1, total: STEPS.length, progress: null, section: null });
    expect(b.steps.map((s) => s.done)).toEqual(STEPS.map(() => false));
  });

  test('шаг освоения: лучший навык по удачам; раздел — «work»; пройденный путь — null', () => {
    const steps = { name: 'x', gather: 'x', eat: 'x' };
    const b = tutorialBlock({ tutorial: { steps } }, [{ skill: 'foraging', manual_successes: 1 }, { skill: 'cooking', manual_successes: 3 }]);
    expect(b).toMatchObject({ step: 'master', n: 4, progress: { n: 3, total: 5, skill: 'cooking' }, section: 'work' });
    expect(b.steps.filter((s) => s.done).map((s) => s.key)).toEqual(['name', 'gather', 'eat']);
    expect(tutorialBlock({ tutorial: { skipped: 'x' } })).toBeNull();
    expect(tutorialBlock({ tutorial: { steps: { ...steps, master: 'x', scenario: 'x' } } }).section).toBe('inspiration');
  });
});

describe('profileActions', () => {
  const books = {
    literate: false, literacyReady: true,
    books: [{ id: 3, skill: 'foraging', milestone: 0 }], writable: [{ skill: 'foraging', milestone: 0 }]
  };
  const inspiration = { autoRenew: false, stock: [{ typeKey: 'inspiration_7d', quantity: 2, days: 7 }] };
  const notify = notifyOf({ notification_settings: { digestPerDay: 2, dnd: { enabled: true, start: 23, end: 8 } }, timezone_offset: 180 }, new Date('2026-01-01T12:00:00Z'));

  test('имя и путь: «оставить имя» только на первом шаге, пропуск — пока путь не пройден', () => {
    const start = profileActions(free, { tutorial: { step: 'name' }, books: null, inspiration: null, notify: null }, all);
    expect(names(start)).toEqual(['slime_rename', 'tutorial_keep_name', 'tutorial_skip', 'digest_now', 'accessible']);
    const later = profileActions(free, { tutorial: { step: 'eat' }, books: null, inspiration: null, notify: null }, all);
    expect(names(later)).toEqual(['slime_rename', 'tutorial_skip', 'digest_now', 'accessible']);
    expect(names(profileActions(free, { tutorial: null, books: null, inspiration: null, notify: null }, all))).toEqual(['slime_rename', 'digest_now', 'accessible']);
  });

  test('книги: «Грамотность», прочесть; грамотный — ещё переписать и написать; занятый — только перк', () => {
    const a = profileActions(free, { tutorial: null, books, inspiration: null, notify: null }, all);
    expect(a.filter((x) => x.name.startsWith('book_'))).toEqual([{ name: 'book_literacy' }, { name: 'book_read', id: 3, skill: 'foraging', milestone: 0 }]);
    const lit = profileActions(free, { tutorial: null, books: { ...books, literate: true }, inspiration: null, notify: null }, all);
    expect(names(lit.filter((x) => x.name.startsWith('book_')))).toEqual(['book_read', 'book_copy', 'book_write']);
    expect(lit.find((x) => x.name === 'book_write')).toEqual({ name: 'book_write', skill: 'foraging', milestone: 0 });
    const busy = profileActions({ ...free, activity: { type: 'gather' } }, { tutorial: null, books, inspiration: null, notify: null }, all);
    expect(names(busy.filter((x) => x.name.startsWith('book_')))).toEqual(['book_literacy']);
  });

  test('вдохновение: активировать каждый вид из запаса, автопродление — обратное текущему', () => {
    const a = profileActions(free, { tutorial: null, books: null, inspiration, notify: null }, all);
    expect(a.filter((x) => x.name.startsWith('inspiration_'))).toEqual([
      { name: 'inspiration_activate', typeKey: 'inspiration_7d', quantity: 2, days: 7 }, { name: 'inspiration_auto', on: true }
    ]);
  });

  test('уведомления: другие частоты, каждая категория, тихие часы с часами, пояс ±1 ч в пределах', () => {
    expect(notify).toMatchObject({ digestPerDay: 2, options: [4, 2, 1, 0], dnd: { enabled: true, start: 23, end: 8 }, tzOffset: 180, localTime: '15:00' });
    expect(notify.categories.map((c) => c.key)).toEqual(ALERT_CATEGORIES);
    const a = profileActions(free, { tutorial: null, books: null, inspiration: null, notify }, all);
    expect(a.filter((x) => x.name === 'notify_freq').map((x) => x.n)).toEqual(Object.keys(DIGEST_HOURS).map(Number).sort((x, y) => y - x).filter((n) => n !== 2));
    expect(a.filter((x) => x.name === 'notify_category')).toHaveLength(ALERT_CATEGORIES.length);
    expect(a.find((x) => x.name === 'notify_dnd')).toEqual({ name: 'notify_dnd', enabled: false });
    expect(a.find((x) => x.name === 'notify_dnd_hours')).toEqual({ name: 'notify_dnd_hours', start: 23, end: 8 });
    expect(a.filter((x) => x.name === 'notify_tz').map((x) => x.offset)).toEqual([120, 240]);
    const edge = profileActions(free, { tutorial: null, books: null, inspiration: null, notify: { ...notify, tzOffset: TZ_LIMIT.max } }, all);
    expect(edge.filter((x) => x.name === 'notify_tz').map((x) => x.offset)).toEqual([TZ_LIMIT.max - 60]);
    expect(names(profileActions(free, { tutorial: null, books: null, inspiration: null, notify: { ...notify, dnd: { enabled: false } } }, all))).not.toContain('notify_dnd_hours');
  });

  test('путь новичка: книги, вдохновение, сводка и настройки закрыты до своих шагов; режим для незрячих — всегда', () => {
    const early = profileActions(free, { tutorial: { step: 'gather' }, books, inspiration, notify }, unlockedFor({ tutorial: { steps: { name: 'x' } } }));
    expect(names(early)).toEqual(['slime_rename', 'tutorial_skip', 'accessible']);
    expect(profileActions({ ...free, __accessible: true }, { tutorial: null, books: null, inspiration: null, notify: null }, all).at(-1)).toEqual({ name: 'accessible', on: false });
  });
});

describe('guideView и лента', () => {
  test('справочник: все разделы бота на обоих языках, числа подставлены', () => {
    for (const lang of ['ru', 'en']) {
      const v = guideView(lang);
      expect(v.map((s) => s.key)).toEqual(Object.keys(SECTIONS));
      for (const s of v) {
        expect(s.title).not.toMatch(/^guide\./);
        expect(s.text).not.toMatch(/\{\{/);
      }
    }
  });

  test('текст уведомления — как у отправителя: ключ с параметрами, сводка целиком, бой с раундом', () => {
    expect(messageText({ kind: 'text', payload: { key: 'slime.renamed', params: { name: 'Буль' } } }, 'ru')).toContain('Буль');
    expect(messageText({ kind: 'digest', payload: { text: '<b>Сводка</b>' } }, 'ru')).toBe('<b>Сводка</b>');
    const fight = { outcome: 'win', round: { slimeAction: 'melee', monsterAction: 'block', damageToMonster: 5, damageToSlime: 1 }, loot: [{ typeKey: 'meat', quantity: 1 }], hp: 10, hpMax: 20, monster: 'biter_hare' };
    const text = messageText({ kind: 'fight', payload: { key: 'fight.timeout', params: { name: 'Буль' }, fight } }, 'en');
    expect(text).toMatch(/Буль/);
    expect(text).toMatch(/won|🏆/);
    expect(messageText({ kind: 'text', payload: null }, 'ru')).toBe('');
  });
});
