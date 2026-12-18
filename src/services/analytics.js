'use strict';

// Аналитика Amplitude (GDD §12.2): события шлёт сервер — ключ не уходит в браузер, блокировщики не
// мешают, user_id — Telegram id игрока. Нет AMPLITUDE_API_KEY (локально, в тестах) — ничего не
// шлёт. Сбой отправки не мешает игре: только лог [AMP].

const { EVENTS } = require('../constants/analytics');

/** user_id Amplitude — не короче 5 символов: Telegram id — строкой. */
const userKey = (userId) => String(userId);

function createAnalytics({ apiKey = process.env.AMPLITUDE_API_KEY, sdk = null, log = console } = {}) {
  // В тестах — только с подменённым sdk (настоящий клиент из jest не шлём).
  const enabled = Boolean(apiKey) && (sdk != null || process.env.NODE_ENV !== 'test');
  let client = null;
  if (enabled) {
    const amp = sdk || require('@amplitude/analytics-node');
    client = amp.createInstance();
    client.init(apiKey, { flushIntervalMillis: 10000, logLevel: 0 });
  }
  const safe = (fn) => {
    if (!client) return;
    try {
      const r = fn();
      if (r && r.promise) r.promise.catch((e) => log.error(`[AMP] ${e.message}`));
    } catch (e) {
      log.error(`[AMP] ${e.message}`);
    }
  };
  return {
    enabled,
    /** Событие игрока: свойства без undefined. */
    track(userId, event, props = {}) {
      if (!Object.values(EVENTS).includes(event)) throw new Error(`[AMP] неизвестное событие ${event} — сперва в GDD §12.2`);
      const clean = Object.fromEntries(Object.entries(props).filter(([, v]) => v !== undefined && v !== null));
      safe(() => client.track(event, clean, { user_id: userKey(userId) }));
    },
    /** Свойства игрока (lang, platform_last, acq_source, acq_slug). */
    identify(userId, props = {}) {
      safe(() => {
        const amp = sdk || require('@amplitude/analytics-node');
        const id = new amp.Identify();
        for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== null) id.set(k, v);
        return client.identify(id, { user_id: userKey(userId) });
      });
    },
    /** Перед выходом процесса — дослать очередь. */
    async flush() {
      if (client) await client.flush().promise.catch(() => {});
    }
  };
}

let shared = null;
/** Общий экземпляр процесса (бот и сайт в одном процессе, воркер — в своём). */
function analytics() {
  if (!shared) shared = createAnalytics();
  return shared;
}

/**
 * Первое действие игрока за сутки — daily_active с клиентом и свойства игрока.
 * @param {{ user_id, language?, acq_source?, acq_slug? }} user
 */
function dailyActive(user, platform, a = analytics()) {
  a.track(user.user_id, EVENTS.dailyActive, { platform });
  a.identify(user.user_id, { lang: user.language, platform_last: platform, acq_source: user.acq_source, acq_slug: user.acq_slug });
}

/** Для тестов: подменить общий экземпляр (null — заново из окружения). */
function _set(a) { shared = a; }

module.exports = { createAnalytics, analytics, dailyActive, _set };
