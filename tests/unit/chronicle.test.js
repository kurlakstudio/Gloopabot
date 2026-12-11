'use strict';

// Летопись мира (GDD §8.2.3): тексты, шутки, формат сообщения, адрес группы.

const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');
const { renderFeed } = require('../../src/worker/sender');
const worldFeed = require('../../src/services/worldFeedService');

const placeholders = (s) => [...String(s).matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();

describe('летопись мира: тексты', () => {
  test('у каждого события — шаблон с шуткой и пул ≥ 3 шуток на обоих языках, пулы одной длины', () => {
    for (const event of Object.keys(ru.feed)) {
      for (const loc of [ru, en]) {
        expect([event, loc.feed[event]]).toEqual([event, expect.stringContaining('<i>{{joke}}</i>')]);
        expect([event, Array.isArray(loc.feed_joke[event]) && loc.feed_joke[event].length >= 3]).toEqual([event, true]);
      }
      // Номер шутки общий для RU и EN — пулы должны совпадать по длине.
      expect([event, ru.feed_joke[event].length]).toEqual([event, en.feed_joke[event].length]);
      expect([event, placeholders(ru.feed[event])]).toEqual([event, placeholders(en.feed[event])]);
    }
  });

  test('у каждого раздела — заголовок и хештег без пробелов', () => {
    for (const s of worldFeed.SECTIONS) {
      for (const loc of [ru, en]) {
        expect(loc.chronicle[`section_${s}`]).toBeTruthy();
        expect(loc.chronicle[`tag_${s}`]).toMatch(/^\S+$/);
      }
    }
  });
});

describe('летопись мира: сообщение', () => {
  test('«📜 ЛЕТОПИСЬ · раздел», событие, шутка (тот же вариант на обоих языках), хештеги', () => {
    const payload = {
      key: 'feed.war_declared', section: 'war', params: { attacker: 'Бульки', defender: '&lt;Тягучие&gt;' },
      localized: { territory: { ru: 'Трихолмье', en: 'Three Hills' } }, joke: { key: 'feed_joke.war_declared', i: 2 }
    };
    const r = renderFeed({ ...payload, lang: 'ru' });
    expect(r.split('\n')).toEqual([
      '📜 <b>ЛЕТОПИСЬ · ВОЙНА</b>',
      '⚔️ Война! Род <b>Бульки</b> напал на род <b>&lt;Тягучие&gt;</b>, цель — «Трихолмье».',
      `<i>${ru.feed_joke.war_declared[2]}</i>`,
      '',
      '#Летопись #Война'
    ]);
    const e = renderFeed({ ...payload, lang: 'en' });
    expect(e).toContain('📜 <b>CHRONICLE · WAR</b>');
    expect(e).toContain('“Three Hills”');
    expect(e).toContain(`<i>${en.feed_joke.war_declared[2]}</i>`);
    expect(e.endsWith('#Chronicle #War')).toBe(true);
  });

  test('старое сообщение ленты (без раздела) — как было, без заголовка', () => {
    expect(renderFeed({ key: 'feed.season', keys: { season: 'season.summer', hint: 'season.hint_summer' }, lang: 'ru' }))
      .not.toContain('ЛЕТОПИСЬ');
  });
});

describe('летопись мира: куда писать', () => {
  const prev = { ...process.env };
  afterEach(() => {
    for (const k of ['WORLD_FEED_CHAT_ID', 'WORLD_FEED_THREAD_RU', 'WORLD_FEED_THREAD_EN', 'BOT_ENV']) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
  });

  test('группа по имени (@AFKSlime) и темы RU/EN; без настройки и при BOT_ENV=test — никуда', () => {
    delete process.env.BOT_ENV;
    process.env.WORLD_FEED_CHAT_ID = '@AFKSlime';
    process.env.WORLD_FEED_THREAD_RU = '4034';
    process.env.WORLD_FEED_THREAD_EN = '4037';
    expect(worldFeed.feedTargets()).toEqual([
      { lang: 'ru', thread: 4034, chatId: 0, chat: '@AFKSlime' },
      { lang: 'en', thread: 4037, chatId: 0, chat: '@AFKSlime' }
    ]);
    process.env.WORLD_FEED_CHAT_ID = 'AFKSlime';
    expect(worldFeed.feedTargets()[0].chat).toBe('@AFKSlime');
    process.env.WORLD_FEED_CHAT_ID = '-100123';
    expect(worldFeed.feedTargets()[0]).toMatchObject({ chatId: -100123, chat: null });
    process.env.BOT_ENV = 'test';
    expect(worldFeed.feedTargets()).toEqual([]);
    delete process.env.BOT_ENV;
    delete process.env.WORLD_FEED_CHAT_ID;
    expect(worldFeed.feedTargets()).toEqual([]);
  });
});
