'use strict';

// Имя сценария в боте (GDD §3.5.6; вопрос игрока 2026-12-16 «а переименовать их можно будет?»):
// «✏️ Переименовать» → имя следующим сообщением; ожидание — в users.pending_input; справочник «АФК».

const { registerAfkHandlers } = require('../../src/handlers/afk-handlers');
const { AfkError } = require('../../src/services/afkService');
const { SCENARIO_NAME_MAX } = require('../../src/constants/afk');
const { SECTIONS } = require('../../src/views/guideView');
const { translate } = require('../../src/locales');
const { createFakeBot, createCtx } = require('../utils/fake-bot');

/** Фейковая база: только users.pending_input (pendingInput) и getSlime для findSc. */
function fakeDb(slime) {
  let pending = null;
  return {
    get pending() { return pending; },
    async query(sql, params) {
      if (sql.startsWith('UPDATE users SET pending_input = $2')) { pending = JSON.parse(params[1]); return { rows: [] }; }
      if (sql.startsWith('SELECT pending_input')) return { rows: [{ pending_input: pending }] };
      if (sql.startsWith('UPDATE users SET pending_input = NULL')) { if (pending?.kind === params[1]) pending = null; return { rows: [] }; }
      if (/FROM slimes/.test(sql)) return { rows: [slime] };
      throw new Error(`неожиданный запрос: ${sql}`);
    }
  };
}

function setup() {
  const slime = { id: 5, house_id: 1, behavior: { scenarios: [{ id: 'sc1', name: 'Мой сценарий 1', enabled: true, steps: [] }] } };
  const database = fakeDb(slime);
  const calls = [];
  const afk = {
    renameScenario: async (slimeId, id, text) => {
      calls.push([slimeId, id, text]);
      const name = text.trim();
      if (!name || [...name].length > SCENARIO_NAME_MAX) throw new AfkError('bad_name', { max: SCENARIO_NAME_MAX });
      if (id !== 'sc1') throw new AfkError('not_found');
      return name;
    }
  };
  const bot = createFakeBot();
  let fallthrough = 0;
  registerAfkHandlers(bot, { database, afk, showSection: async () => {}, currentSlime: async () => slime });
  bot.on('message:text', async () => { fallthrough += 1; });
  return { bot, database, calls, fallthroughs: () => fallthrough };
}

describe('АФК: переименовать сценарий в боте', () => {
  test('кнопка → подсказка с текущим именем и пределом; имя текстом → «теперь называется», ожидание снято', async () => {
    const { bot, database, calls, fallthroughs } = setup();
    const ctx = createCtx(100);
    await bot.sendCallback(ctx, 'k:ren:sc1');
    expect(ctx.out.replies.at(-1).text).toBe(`Как назвать сценарий «Мой сценарий 1»? Напишите имя одним сообщением — от 1 до ${SCENARIO_NAME_MAX} символов.`);
    expect(database.pending).toMatchObject({ kind: 'scenario_name', data: { slimeId: 5, id: 'sc1' } });

    await bot.sendText(ctx, 'x'.repeat(SCENARIO_NAME_MAX + 1));
    expect(ctx.out.replies.at(-1).text).toBe(`Имя сценария — от 1 до ${SCENARIO_NAME_MAX} символов.`);
    expect(database.pending).not.toBeNull(); // неверное имя — ждём ещё раз

    await bot.sendText(ctx, 'Ягоды <у реки>');
    expect(calls.at(-1)).toEqual([5, 'sc1', 'Ягоды <у реки>']);
    const ok = ctx.out.replies.at(-1);
    expect(ok.text).toBe('✏️ Сценарий теперь называется «<b>Ягоды &lt;у реки&gt;</b>».');
    expect(ok.extra.reply_markup.inline_keyboard.flat()[0].callback_data).toBe('k:s:sc1');
    expect(database.pending).toBeNull();

    // Ожидание снято — следующий текст идёт дальше по цепочке, а не в имя.
    await bot.sendText(ctx, 'ещё имя');
    expect(calls).toHaveLength(2);
    expect(fallthroughs()).toBe(1);
  });

  test('команда во время ожидания — не имя; удалённый сценарий — «не найден» и ожидание снято', async () => {
    const { bot, database, calls, fallthroughs } = setup();
    const ctx = createCtx(100);
    await bot.sendCallback(ctx, 'k:ren:sc1');
    await bot.sendText(ctx, '/start');
    expect(calls).toHaveLength(0);
    expect(fallthroughs()).toBe(1);

    database.pending.data.id = 'gone';
    await bot.sendText(ctx, 'Имя');
    expect(ctx.out.replies.at(-1).text).toBe(translate('ru', 'afk.error_not_found'));
    expect(database.pending).toBeNull();
  });

  test('без ожидания текст не трогает сценарии (регрессия: остальные текстовые вводы работают как раньше)', async () => {
    const { bot, calls, fallthroughs } = setup();
    await bot.sendText(createCtx(100), 'привет');
    expect(calls).toHaveLength(0);
    expect(fallthroughs()).toBe(1);
  });

  test('справочник «АФК» говорит о переименовании с числом из константы — на обоих языках', () => {
    for (const [lang, phrase] of [['ru', `до ${SCENARIO_NAME_MAX} символов`], ['en', `up to ${SCENARIO_NAME_MAX} characters`]]) {
      const t = (k, p) => translate(lang, k, p);
      expect(t('guide.text_afk', SECTIONS.afk(t))).toContain(phrase);
    }
    expect(SCENARIO_NAME_MAX).toBe(24);
  });
});
