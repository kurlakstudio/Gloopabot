const hex = require('../../src/sim/hex');
const { planMove, advanceMove, stepDurationMs, remainingSteps } = require('../../src/sim/movement');
const { renderMessage, renderButtons } = require('../../src/worker/sender');
const { normalizeSlimeName, randomSlimeName } = require('../../src/services/playerService');
const { SLIME_NAME_PARTS } = require('../../src/constants/slime-names');

const line = new Map(['field', 'grove', 'marsh', 'field'].map((t, q) => [hex.key(q, 0), t]));
const terrainAt = (q, r) => line.get(hex.key(q, r)) || null;

describe('движение (GDD §15.2)', () => {
  test('план пути: занятие move и длительность первого шага по ландшафту', () => {
    const plan = planMove({ q: 0, r: 0 }, { q: 3, r: 0 }, terrainAt);
    expect(plan.activity.type).toBe('move');
    expect(plan.activity.path).toHaveLength(3);
    expect(plan.activity.step).toBe(0);
    expect(plan.firstStepMs).toBe(stepDurationMs('grove'));
    expect(plan.firstStepMs).toBe(12 * 60 * 1000);
  });

  test('пути нет или цель = старт — null', () => {
    expect(planMove({ q: 0, r: 0 }, { q: 9, r: 0 }, terrainAt)).toBeNull();
    expect(planMove({ q: 0, r: 0 }, { q: 0, r: 0 }, terrainAt)).toBeNull();
  });

  test('шаги ведут до цели, последний — прибытие', () => {
    let { activity } = planMove({ q: 0, r: 0 }, { q: 3, r: 0 }, terrainAt);
    const visited = [];
    for (;;) {
      const res = advanceMove(activity, terrainAt);
      visited.push(res.position);
      if (res.arrived) {
        expect(res.activity).toBeNull();
        expect(res.nextStepMs).toBeNull();
        break;
      }
      expect(res.nextStepMs).toBe(stepDurationMs(terrainAt(activity.path[activity.step + 1].q, 0)));
      activity = res.activity;
    }
    expect(visited).toEqual([{ q: 1, r: 0 }, { q: 2, r: 0 }, { q: 3, r: 0 }]);
  });

  test('оставшиеся шаги', () => {
    const { activity } = planMove({ q: 0, r: 0 }, { q: 3, r: 0 }, terrainAt);
    expect(remainingSteps(activity)).toBe(3);
    expect(remainingSteps({ ...activity, step: 2 })).toBe(1);
  });
});

describe('сообщения outbox', () => {
  const payload = {
    key: 'move.arrived',
    params: { name: 'Буль' },
    localized: { territory: { ru: 'Дубрава · 1', en: 'Oakwood · 1' } }
  };

  test('переводятся на языке игрока, названия мест — на его языке', () => {
    expect(renderMessage(payload, 'ru')).toContain('Дубрава · 1');
    expect(renderMessage(payload, 'en')).toContain('Oakwood · 1');
    expect(renderMessage(payload, 'en')).toContain('reached');
  });

  test('«дошёл»: 30 фраз слайма, RU и EN парами, без повторов; старое сообщение без фразы — без пустой строки', () => {
    const { translate } = require('../../src/locales');
    const pools = ['ru', 'en'].map((lang) => translate(lang, 'move.arrived_jokes'));
    for (const [n, lang] of ['ru', 'en'].entries()) {
      expect(new Set(pools[n]).size).toBe(30);
      expect(pools[n]).toHaveLength(30);
      pools[n].forEach((line, i) => expect(renderMessage({ ...payload, joke: { key: 'move.arrived_jokes', i } }, lang)).toContain(`\n<i>${line}</i>`));
      expect(renderMessage(payload, lang)).not.toMatch(/<i>|\{\{joke/);
    }
    expect(pools[0][0]).toBe('«Пришли! Лапок у меня нет, но они всё равно устали.»');
  });

  test('координаты, ландшафт по ключу локали и кнопка «Открыть экран»', () => {
    const full = {
      ...payload,
      params: { name: 'Буль', x: 4, y: 0 }, // координаты для игрока (GDD §15.2) — уже «x, y»
      keys: { terrain: 'terrain.field' },
      buttons: [{ key: 'slime.btn_open', data: 's:open' }]
    };
    expect(renderMessage(full, 'ru')).toContain('Поле (4, 0)');
    expect(renderMessage(full, 'en')).toContain('Field (4, 0)');
    const kb = renderButtons(full, 'ru');
    expect(kb.inline_keyboard[0][0]).toMatchObject({ text: '🟢 Открыть экран', callback_data: 's:open' });
    expect(renderButtons(payload, 'ru')).toBeUndefined();
  });

  test('уведомление о готовке с кнопкой повтора: «Готовить ещё» / «Cook again»', () => {
    const p = { key: 'craft.done', params: { name: 'Глиномес' }, keys: { item: 'item.flatbread', quality: 'quality.1' },
      buttons: [{ key: 'craft.btn_again_cook', data: 'a:c:flatbread' }] };
    expect(renderMessage(p, 'ru')).toContain('Глиномес приготовил');
    expect(renderButtons(p, 'ru').inline_keyboard[0][0]).toMatchObject({ text: '🍳 Готовить ещё', callback_data: 'a:c:flatbread' });
    expect(renderButtons(p, 'en').inline_keyboard[0][0].text).toBe('🍳 Cook again');
    expect(renderButtons({ ...p, buttons: [{ key: 'craft.btn_again_make', data: 'a:c:club' }] }, 'ru').inline_keyboard[0][0].text).toBe('🔨 Мастерить ещё');
  });

  test('неизвестный язык — английский, пустой — русский', () => {
    expect(renderMessage(payload, 'de')).toContain('reached');
    expect(renderMessage(payload, null)).toContain('дошёл');
  });
});

describe('имя слайма', () => {
  test('нормальные имена принимаются и чистятся от лишних пробелов', () => {
    expect(normalizeSlimeName('  Буль   Буль ')).toBe('Буль Буль');
    expect(normalizeSlimeName("O'Bloop-2")).toBe("O'Bloop-2");
  });

  test('слишком короткие, длинные и с разметкой — нет', () => {
    expect(normalizeSlimeName('Б')).toBeNull();
    expect(normalizeSlimeName('Б'.repeat(29))).toBeNull();
    expect(normalizeSlimeName('<b>Буль</b>')).toBeNull();
    expect(normalizeSlimeName('')).toBeNull();
  });
});

describe('случайное стартовое имя', () => {
  test('по 100 прилагательных и существительных на язык, без повторов', () => {
    for (const lang of ['ru', 'en']) {
      expect(new Set(SLIME_NAME_PARTS[lang].adjectives).size).toBe(100);
      expect(new Set(SLIME_NAME_PARTS[lang].nouns).size).toBe(100);
    }
  });

  test('формат «Прилагательное Существительное 1234» на языке игрока и проходит проверку имени', () => {
    for (let i = 0; i < 200; i++) {
      const ru = randomSlimeName('ru');
      expect(ru).toMatch(/^[А-ЯЁ][а-яё]+ [А-ЯЁ][а-яё]+ [1-9]\d{3}$/);
      expect(normalizeSlimeName(ru)).toBe(ru);
      const en = randomSlimeName('en');
      expect(en).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ [1-9]\d{3}$/);
      expect(normalizeSlimeName(en)).toBe(en);
    }
  });

  test('язык имени — как язык интерфейса: англоязычным и прочим — английское, ru/uk/пустой — русское', () => {
    const EN = /^[A-Z][a-z]+ [A-Z][a-z]+ [1-9]\d{3}$/;
    const RU = /^[А-ЯЁ][а-яё]+ [А-ЯЁ][а-яё]+ [1-9]\d{3}$/;
    for (const code of ['en', 'en-US', 'en-gb', 'de', 'pt-br']) expect(randomSlimeName(code)).toMatch(EN);
    for (const code of ['ru', 'ru-RU', 'uk', 'kk', undefined, null, '']) expect(randomSlimeName(code)).toMatch(RU);
  });
});
