// Вход на сайт (GDD §13.8): подпись виджета Telegram и cookie-сессия.
const { signWidgetData, verifyWidgetData } = require('../../src/web/telegramAuth');
const session = require('../../src/web/session');

const TOKEN = '123456:TEST-TOKEN';
const NOW = new Date('2026-12-12T12:00:00Z');

function widget(overrides = {}) {
  const data = { id: 42, first_name: 'Тест', username: 'tester', auth_date: Math.floor(NOW.getTime() / 1000) - 60, ...overrides };
  return { ...data, hash: signWidgetData(data, TOKEN) };
}

describe('виджет Telegram', () => {
  test('валидная подпись — ок, пользователь разобран', () => {
    const r = verifyWidgetData(widget(), TOKEN, NOW);
    expect(r).toEqual({ ok: true, user: { id: 42, firstName: 'Тест', lastName: null, username: 'tester' } });
  });

  test('подделанные данные — bad_hash', () => {
    const w = widget();
    expect(verifyWidgetData({ ...w, id: 43 }, TOKEN, NOW)).toEqual({ ok: false, reason: 'bad_hash' });
    expect(verifyWidgetData({ ...w, hash: 'ab' }, TOKEN, NOW)).toEqual({ ok: false, reason: 'bad_hash' });
    expect(verifyWidgetData(w, 'другой токен', NOW)).toEqual({ ok: false, reason: 'bad_hash' });
  });

  test('старше суток — expired; мусор — bad_data', () => {
    const old = widget({ auth_date: Math.floor(NOW.getTime() / 1000) - 86401 });
    expect(verifyWidgetData(old, TOKEN, NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(verifyWidgetData(null, TOKEN, NOW).reason).toBe('bad_data');
    expect(verifyWidgetData({ id: 'x', auth_date: 1, hash: 'aa' }, TOKEN, NOW).reason).toBe('bad_data');
  });
});

describe('cookie-сессия', () => {
  const key = 'секрет';
  test('токен читается, подделка и просрочка — нет', () => {
    const token = session.issueToken(42, { now: NOW, key });
    expect(session.readToken(token, { now: NOW, key })).toBe(42);
    expect(session.readToken(token.replace(/^42/, '43'), { now: NOW, key })).toBeNull();
    expect(session.readToken(token, { now: NOW, key: 'другой' })).toBeNull();
    expect(session.readToken(token, { now: new Date(NOW.getTime() + (session.TTL_DAYS + 1) * 86400 * 1000), key })).toBeNull();
    expect(session.readToken('мусор', { key })).toBeNull();
  });

  test('cookie разбирается', () => {
    expect(session.parseCookies('a=1; gloopa_session=x.y.z; b=%20')).toEqual({ a: '1', gloopa_session: 'x.y.z', b: ' ' });
  });
});
