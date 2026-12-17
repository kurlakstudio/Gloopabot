/**
 * Аналитика — GoatCounter (без cookie и личных данных → плашка согласия не нужна; ЕС), как у kurlak.cy / dogopolis.cy.
 * Счётчик https://afkslime.goatcounter.com (аккаунт Максима, 17.12.2026). Стартует только на ANALYTICS_HOST:
 * тестовые адреса и localhost не считаются.
 * Событие play-click: клик по кнопке с data-cta, ссылке в Telegram (бот, чат) или в веб-клиент;
 * title события — «<data-cta или href> @ <страница>».
 */
export const GOATCOUNTER_CODE: string | null = 'afkslime';
export const ANALYTICS_HOST = 'afkslime.com';

/** Тело inline-скрипта: лендинг (Base.astro) и отчёты альфы (reportPage) — один и тот же код. */
export function goatcounterScript(code: string | null = GOATCOUNTER_CODE, host = ANALYTICS_HOST): string {
    if (!code) return '';
    return `(function () {
    if (location.hostname !== ${JSON.stringify(host)}) return;
    var gc = document.createElement('script');
    gc.async = true; gc.src = 'https://gc.zgo.at/count.js';
    gc.setAttribute('data-goatcounter', 'https://' + ${JSON.stringify(code)} + '.goatcounter.com/count');
    document.head.appendChild(gc);
    document.addEventListener('click', function (e) {
        var a = e.target.closest && e.target.closest('a[data-cta], a[href*="t.me/"], a[href*="afkslime.com"]:not([href^="https://afkslime.com"])');
        if (a && window.goatcounter && window.goatcounter.count) {
            window.goatcounter.count({ path: 'play-click', title: (a.getAttribute('data-cta') || a.getAttribute('href')) + ' @ ' + location.pathname, event: true });
        }
    });
})();`;
}
