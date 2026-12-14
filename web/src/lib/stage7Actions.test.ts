import { actionBody, actionErrorText, actionKey, actionLabel } from './actions';
import { htmlToNodes } from '../components/Html';
import { tzText } from '../pages/MorePage';
import type { Action } from './api';
import { translate, stripTags, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';

// Этап 7: подписи, тела и ошибки действий боя, книг, вдохновения, пути новичка и уведомлений —
// настоящая локаль бота; разметка Telegram → узлы React.
const t = (key: string, params?: Record<string, string | number | undefined>) => stripTags(translate({ ru: ru as Dict }, 'ru', key, params));

describe('действия этапа 7', () => {
  test('подписи — кнопки бота: охота, босс и руины, ход, книги, вдохновение, частота, категория, режим для незрячих', () => {
    expect(actionLabel(t, { name: 'hunt', monsters: ['slug_beetle', 'biter_hare'] })).toBe('🏹 Охотиться (Жук-слизнеед, Заяц-кусака)');
    expect(actionLabel(t, { name: 'raid', bossId: 1, bossKey: 'thorn_giant', ruins: false })).toBe('⚔️ В бой: Чертополох-великан');
    expect(actionLabel(t, { name: 'raid', bossId: 1, bossKey: 'ruin_guardian', ruins: true })).toBe('⚔️ В руины');
    expect(actionLabel(t, { name: 'fight_turn', action: 'ranged' })).toBe('💦 Плевок');
    expect(actionLabel(t, { name: 'tutorial_keep_name' })).toBe('✅ Оставить это имя');
    expect(actionLabel(t, { name: 'book_literacy' })).toBe('✨ Взять «Грамотность»');
    expect(actionLabel(t, { name: 'book_read', id: 1, skill: 'foraging', milestone: 100 })).toBe('📖 Прочесть: Собирательство 100');
    expect(actionLabel(t, { name: 'book_write', skill: 'foraging', milestone: 100 })).toBe('Собирательство · Веха 100');
    expect(actionLabel(t, { name: 'inspiration_activate', typeKey: 'inspiration_1d', quantity: 2, days: 1 })).toBe('✨ Активировать: 1 день ×2');
    expect(actionLabel(t, { name: 'inspiration_auto', on: true })).toBe('🔁 Включить автопродление');
    expect(actionLabel(t, { name: 'notify_freq', n: 0 })).toBe('только по запросу');
    expect(actionLabel(t, { name: 'notify_category', category: 'afk', on: false })).toBe('✅ 🧠 АФК: неудачи и заметки');
    expect(actionLabel(t, { name: 'notify_tz', offset: 0, delta: -60 })).toBe('🕐 −1 час');
    expect(actionLabel(t, { name: 'accessible', on: true })).toBe('♿ Включить режим для незрячих');
  });

  test('тела запросов: босс, ход, имя, книга, вдохновение, частота, часы, пояс', () => {
    expect(actionBody({ name: 'raid', bossId: 5, bossKey: 'x', ruins: false }, 9)).toEqual({ slimeId: 9, bossId: 5 });
    expect(actionBody({ name: 'fight_turn', action: 'flee' }, null)).toEqual({ action: 'flee' });
    expect(actionBody({ name: 'slime_rename', newName: 'Буль' }, null)).toEqual({ name: 'Буль' });
    expect(actionBody({ name: 'book_write', skill: 'foraging', milestone: 0 }, null)).toEqual({ skill: 'foraging', milestone: 0 });
    expect(actionBody({ name: 'book_copy', id: 3, skill: 'foraging', milestone: 0 }, null)).toEqual({ id: 3 });
    expect(actionBody({ name: 'inspiration_activate', typeKey: 'inspiration_7d', quantity: 1, days: 7 }, null)).toEqual({ typeKey: 'inspiration_7d' });
    expect(actionBody({ name: 'notify_category', category: 'death', on: false }, null)).toEqual({ category: 'death', on: false });
    expect(actionBody({ name: 'notify_dnd_hours', start: 22, end: 7 }, null)).toEqual({ start: 22, end: 7 });
    expect(actionBody({ name: 'notify_tz', offset: 180, delta: 60 }, null)).toEqual({ offset: 180 });
    expect(actionBody({ name: 'accessible', on: true }, null)).toEqual({ on: true });
    expect(actionBody({ name: 'demolish', id: 7, kind: 'hut', refund: { herbs: 15 } }, null)).toEqual({ id: 7 });
    expect(actionLabel(t, { name: 'demolish', id: 7, kind: 'hut', refund: { herbs: 15 } })).toBe('🧱 Снести');
    expect(actionErrorText(t, 'busy_market', { key: 'demolish.error_busy_market' })).toContain('лоты');
  });

  test('ключи различают ходы, вехи, виды вдохновения и частоты', () => {
    const keys = ([
      { name: 'fight_turn', action: 'melee' }, { name: 'fight_turn', action: 'block' }, { name: 'raid', bossId: 1, bossKey: 'x', ruins: false },
      { name: 'book_write', skill: 'foraging', milestone: 0 }, { name: 'book_write', skill: 'foraging', milestone: 1 },
      { name: 'book_read', id: 1, skill: 'foraging', milestone: 0 }, { name: 'book_copy', id: 1, skill: 'foraging', milestone: 0 },
      { name: 'inspiration_activate', typeKey: 'inspiration_1d', quantity: 1, days: 1 }, { name: 'notify_freq', n: 4 }, { name: 'notify_freq', n: 0 },
      { name: 'notify_category', category: 'afk', on: true }, { name: 'notify_tz', offset: 60 }, { name: 'notify_tz', offset: 0, delta: -60 }
    ] as Action[]).map(actionKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('ошибки: ключ сервера с именем и пределами, книги — тексты занятий с вехой и материалами, бой — fight.error_*', () => {
    expect(actionErrorText(t, 'bad_name', { key: 'slime.rename_invalid', min: 2, max: 28 })).toBe('Такое имя не подходит. Нужно 2–28 символов: буквы, цифры, пробел, дефис.');
    expect(actionErrorText(t, 'name_taken', { key: 'slime.rename_taken', name: 'Буль' })).toBe('Имя Буль уже занято другим слаймом. Придумай другое.');
    expect(actionErrorText(t, 'wrong_book', { theory: 100 })).toBe('Сейчас нужна книга вехи 100 — вехи открываются по порядку.');
    expect(actionErrorText(t, 'no_inputs', { missing: ['linen_cloth'] })).toBe('Не хватает материалов.');
    expect(actionErrorText(t, 'busy', { key: 'fight.error_busy' })).toBe('Слайм занят. Останови текущее занятие кнопкой ⏹.');
    expect(actionErrorText(t, 'literacy_locked', { key: 'book.literacy_locked', milestone: 100 })).toContain('100');
  });

  test('разметка Telegram → узлы: жирный, курсив, переводы строк; чужие теги — текстом', () => {
    const nodes = htmlToNodes('Привет, <b>мир</b>!\n<i>шутка</i> <script>x</script>');
    // «Привет, », <b>, «!», <br>, <i>, « <script>x</script>» — пробел и чужой тег остаются текстом.
    expect(nodes).toHaveLength(6);
    expect((nodes[1] as JSX.Element).type).toBe('b');
    expect((nodes[3] as JSX.Element).type).toBe('br');
    expect((nodes[4] as JSX.Element).type).toBe('i');
    expect(nodes[5]).toBe(' <script>x</script>');
    expect(htmlToNodes('без тегов')).toEqual(['без тегов']);
  });

  test('часовой пояс — как у бота', () => {
    expect(tzText(180)).toBe('+3');
    expect(tzText(-330)).toBe('−5:30');
    expect(tzText(0)).toBe('+0');
  });
});
