'use strict';

const { mskDay, firstToday } = require('../../src/sim/analytics');
const { createAnalytics, dailyActive } = require('../../src/services/analytics');
const { EVENTS } = require('../../src/constants/analytics');

// Аналитика Amplitude (GDD §12.2): сутки по Москве, первое действие за сутки, клиент без ключа молчит.
describe('сутки МСК и первое действие', () => {
  test('граница суток — полночь по Москве (21:00 UTC)', () => {
    expect(mskDay('2026-12-18T20:59:59Z')).toBe(mskDay('2026-12-18T00:00:00Z'));
    expect(mskDay('2026-12-18T21:00:00Z')).toBe(mskDay('2026-12-18T00:00:00Z') + 1);
  });
  test('нет прошлой отметки или она в другие сутки — первое; в те же — нет', () => {
    const now = new Date('2026-12-18T10:00:00Z');
    expect(firstToday(null, now)).toBe(true);
    expect(firstToday(new Date('2026-12-17T20:59:00Z'), now)).toBe(true);
    expect(firstToday(new Date('2026-12-17T21:01:00Z'), now)).toBe(false);
  });
});

function fakeSdk() {
  const calls = { track: [], identify: [], init: [] };
  class Identify { constructor() { this.props = {}; } set(k, v) { this.props[k] = v; return this; } }
  const client = {
    init: (key, opts) => calls.init.push([key, opts]),
    track: (e, p, o) => { calls.track.push([e, p, o]); return { promise: Promise.resolve() }; },
    identify: (id, o) => { calls.identify.push([id.props, o]); return { promise: Promise.resolve() }; },
    flush: () => ({ promise: Promise.resolve() })
  };
  return { sdk: { createInstance: () => client, Identify }, calls };
}

describe('клиент Amplitude', () => {
  test('без ключа — выключен и ничего не шлёт', () => {
    const { sdk, calls } = fakeSdk();
    const a = createAnalytics({ apiKey: '', sdk });
    expect(a.enabled).toBe(false);
    a.track(1, EVENTS.webLogin, {});
    expect(calls.track).toEqual([]);
  });
  test('событие: user_id строкой, пустые свойства отброшены; неизвестное событие — ошибка', () => {
    const { sdk, calls } = fakeSdk();
    const a = createAnalytics({ apiKey: 'k', sdk });
    a.track(123456789, EVENTS.webAction, { action: 'gather', ok: false, error: undefined, platform: null });
    expect(calls.init[0][0]).toBe('k');
    expect(calls.track).toEqual([['web_action', { action: 'gather', ok: false }, { user_id: '123456789' }]]);
    expect(() => a.track(1, 'clicked_everything', {})).toThrow(/GDD §12.2/);
  });
  test('сбой отправки не роняет игру — только лог', async () => {
    const log = { error: jest.fn() };
    const client = { init: () => {}, track: () => { throw new Error('сеть'); }, flush: () => ({ promise: Promise.resolve() }) };
    const a = createAnalytics({ apiKey: 'k', sdk: { createInstance: () => client }, log });
    expect(() => a.track(1, EVENTS.webLogin, {})).not.toThrow();
    expect(log.error).toHaveBeenCalledWith('[AMP] сеть');
  });
  test('daily_active: событие с клиентом и свойства игрока', () => {
    const { sdk, calls } = fakeSdk();
    const a = createAnalytics({ apiKey: 'k', sdk });
    dailyActive({ user_id: 42, language: 'ru', acq_source: 'site', acq_slug: 'ru_hero' }, 'web', a);
    expect(calls.track[0]).toEqual(['daily_active', { platform: 'web' }, { user_id: '42' }]);
    expect(calls.identify[0][0]).toEqual({ lang: 'ru', platform_last: 'web', acq_source: 'site', acq_slug: 'ru_hero' });
  });
});
