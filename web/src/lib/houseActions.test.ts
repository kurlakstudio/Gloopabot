import { actionBody, actionErrorText, actionKey, renamePriceText, actionLabel, byBuildGroup, BUILD_GROUPS } from './actions';
import type { Action } from './api';
import { translate, stripTags, type Dict } from './i18n';
import ru from '../../../src/locales/ru.json';

// Этап 5: подписи, тела запросов и тексты ошибок действий рода — настоящая локаль бота.
const t = (key: string, params?: Record<string, string | number | undefined>) => stripTags(translate({ ru: ru as Dict }, 'ru', key, params));

describe('действия рода', () => {
  test('подписи — кнопки бота: шалаш, усадьба, вид постройки, склад, ночлег, работа', () => {
    expect(actionLabel(t, { name: 'site_new', kind: 'hut' })).toBe('🛖 Поставить шалаш (без претензии на землю)');
    expect(actionLabel(t, { name: 'site_new', kind: 'manor' })).toBe('🏗 Заложить усадьбу на этой клетке');
    expect(actionLabel(t, { name: 'site_new', kind: 'smithy' })).toBe('🏗 Кузница');
    expect(actionLabel(t, { name: 'storage_take', storageId: 1, itemId: 2, typeKey: 'wood', quality: 3, max: 4 })).toBe('↩️ 🪵 Древесина 🔵 ×4');
    expect(actionLabel(t, { name: 'storage_put_all', storageId: 1, mode: 'nofood' })).toBe('📦 Всё, кроме еды');
    expect(actionLabel(t, { name: 'storage_accept', storageId: 1, typeKey: 'wood', accept: false })).toMatch(/^✅ /); // сейчас принимает
    expect(actionLabel(t, { name: 'rent', id: 1, coin: 'coin_copper', price: 2 })).toBe('🛏 Снять комнату (2 × 🪙 Медная монета)');
    expect(actionLabel(t, { name: 'land_pk', territoryId: 1, forbidden: true })).toBe('✅ Разрешить ПК на земле');
    expect(actionLabel(t, { name: 'job_hire_own', jobId: 1, workerId: 2, workerName: 'Пирожок' })).toBe('✅ Нанять: Пирожок');
    expect(actionLabel(t, { name: 'job_decide', applicationId: 1, slimeName: 'Гость', accept: false })).toBe('❌ Отказать: Гость');
    expect(actionLabel(t, { name: 'slime_new' })).toBe('🥚 Новый слайм');
  });

  test('«Сдать материалы» в «Делах»: чья стройка и что уйдёт; в карточке — прежняя подпись', () => {
    const a: Action = { name: 'site_deliver', id: 5, kind: 'hut', foreign: false, list: [{ type: 'herbs', n: 3 }] };
    expect(actionLabel(t, a)).toBe('🏗 Сдать материалы: Шалаш (🌿 Травы ×3)');
    expect(actionKey(a)).toBe('site_deliver:5');
    expect(actionLabel(t, { name: 'site_deliver', id: 5 })).toBe('📦 Сдать материалы');
  });

  test('тело запроса: id постройки, стопка с количеством, значок слайму, условия работы', () => {
    expect(actionBody({ name: 'site_deliver', id: 5, type: 'herbs', quantity: 10 }, 3)).toEqual({ slimeId: 3, id: 5, type: 'herbs', quantity: 10 });
    expect(actionBody({ name: 'site_deliver', id: 5 }, null)).toEqual({ id: 5 });
    expect(actionBody({ name: 'storage_take', storageId: 1, itemId: 2, typeKey: 'wood', quality: 3, max: 4, quantity: null }, null)).toEqual({ storageId: 1, itemId: 2, quantity: null });
    // Значок — тому слайму, чей он, а не выбранному на экране.
    expect(actionBody({ name: 'slime_emoji', slimeId: 9, emoji: '🐸' }, 3)).toEqual({ slimeId: 9, emoji: '🐸' });
    expect(actionBody({ name: 'job_terms', jobId: 4, salaryAmount: 2 }, null)).toEqual({ jobId: 4, minPractice: null, salaryAmount: 2 });
    expect(actionBody({ name: 'job_decide', applicationId: 8, slimeName: 'x' }, null)).toEqual({ applicationId: 8, accept: true });
    expect(actionBody({ name: 'house_rename', newName: 'Род' }, null)).toEqual({ name: 'Род' });
  });

  test('ключи кнопок различают стопки, виды и заявки', () => {
    const keys = ([
      { name: 'storage_take', storageId: 1, itemId: 2, typeKey: 'wood', quality: 3, max: 4 },
      { name: 'storage_take', storageId: 1, itemId: 3, typeKey: 'wood', quality: 3, max: 4 },
      { name: 'site_new', kind: 'hut' }, { name: 'site_new', kind: 'manor' },
      { name: 'job_decide', applicationId: 1, slimeName: 'a', accept: true }, { name: 'job_decide', applicationId: 1, slimeName: 'a', accept: false }
    ] as Action[]).map(actionKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test('ошибки — ключами сервера с параметрами: земля, склад, работа, имя рода', () => {
    expect(actionErrorText(t, 'hut_limit', { key: 'land.error_hut_limit', max: 3 })).toBe('Шалашей у рода не больше 3.');
    expect(actionErrorText(t, 'no_coins', { key: 'house.error_no_coins', amount: 2, coin: 'coin_copper' })).toBe('Не хватает монет: 2 × 🪙 Медная монета.');
    expect(actionErrorText(t, 'skill', { key: 'job.error_skill', min: 25 })).toBe('Не хватает навыка: нужно от 25.');
    expect(actionErrorText(t, 'house_name_taken', { key: 'slimes.house_name_taken', name: 'Чужаки' })).toBe('Имя Чужаки уже у другого рода. Придумай другое.');
    expect(actionErrorText(t, 'threshold', { key: 'inspiration.error_threshold' })).toBe('Новый слайм пока недоступен — условия на экране.');
  });

  it('кузница: что делать (GDD §3.9.9) — подпись, тело, ключ', () => {
    const a = { name: 'building_product', id: 5, product: 'copper_axe', output: 'copper_axe' } as const;
    expect(actionLabel(t, a)).toMatch(/^🔁 Делать: .*топор/);
    expect(actionBody(a, 7)).toMatchObject({ id: 5, product: 'copper_axe' });
    expect(actionKey(a)).toBe('building_product:5:copper_axe');
  });

  it('«Идти и спать» и «Стоять здесь» (GDD §3.5.8–3.5.9): подпись, тело, ключ', () => {
    const bed = { name: 'bed', where: 'home', kind: 'hut', steps: 2, time: '0:20' } as const;
    expect(actionLabel(t, bed)).toMatch(/^🏠 Домой и спать: .+ · 2 кл\. · ~0:20 ч$/);
    expect(actionBody(bed, 7)).toMatchObject({ where: 'home' });
    expect(actionKey(bed)).toBe('bed:home');
    expect(actionLabel(t, { name: 'hold', on: true })).toBe('⚓ Стоять здесь');
    expect(actionLabel(t, { name: 'hold', on: false })).toBe('⚓ Больше не стоять');
    expect(actionBody({ name: 'hold', on: false }, 7)).toMatchObject({ on: false });
  });
});

describe('список построек — блоками', () => {
  test('добывающие отдельно от перерабатывающих, пустых блоков нет, у каждого есть заголовок', () => {
    const list = [{ k: 'mint', g: 'process' as const }, { k: 'quarry', g: 'extract' as const }, { k: 'smelter', g: 'process' as const }];
    expect(byBuildGroup(list, (x) => x.g).map((b) => [b.group, b.items.map((x) => x.k)])).toEqual([['extract', ['quarry']], ['process', ['mint', 'smelter']]]);
    for (const g of BUILD_GROUPS) expect(t(`web.build_group_${g}`)).not.toBe(`web.build_group_${g}`);
  });

  it('незнакомая группа построек (сервер новее страницы) не пропадает — она в «Прочих»', () => {
    const list = [{ kind: 'manor', group: 'land' }, { kind: 'castle', group: 'future' }];
    expect(byBuildGroup(list, (x) => x.group as 'land').map((g) => [g.group, g.items.map((x) => x.kind)])).toEqual([['land', ['manor']], ['building', ['castle']]]);
  });

  it('имя владения: тело запроса, ключ кнопки; цена словами', () => {
    const a = { name: 'land_rename', kind: 'county', id: 3, price: 25 } as const;
    expect(actionBody({ ...a, newName: 'Трихолмье' }, null)).toEqual({ kind: 'county', id: 3, newName: 'Трихолмье' });
    expect(actionKey(a)).toBe('land_rename:county:3');
    expect(renamePriceText(t, { price: 0, have: 0 })).toContain('бесплатно');
    expect(renamePriceText(t, { price: 25, have: 3 })).toContain('не хватает');
    expect(renamePriceText(t, { price: 25, have: 30 })).toContain('25');
  });

  it('двор фермерской постройки: подписи, тело запроса, ключ кнопки', () => {
    expect(actionLabel(t, { name: 'yard_op', id: 7, op: 'harvest' })).toBe('🌾 Жать');
    expect(actionLabel(t, { name: 'yard_animal', id: 7, animal: 'pig' })).toContain('Свиньи');
    expect(actionBody({ name: 'yard_op', id: 7, op: 'feed' }, 1)).toMatchObject({ id: 7, op: 'feed' });
    expect(actionBody({ name: 'yard_keep', id: 7, keep: 4 }, 1)).toMatchObject({ id: 7, keep: 4 });
    expect(actionKey({ name: 'yard_op', id: 7, op: 'feed' })).not.toBe(actionKey({ name: 'yard_op', id: 7, op: 'collect' }));
  });
});
