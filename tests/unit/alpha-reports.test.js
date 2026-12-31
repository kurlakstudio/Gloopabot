// Отчёты альфы: у каждого русского (docs/reports) есть английский (docs/reports/en) с теми же числами.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '../../docs/reports');
const names = (dir) => fs.readdirSync(dir).filter((f) => /^alpha-\d{4}-\d{2}-\d{2}\.html$/.test(f)).sort();
const read = (...p) => fs.readFileSync(path.join(DIR, ...p), 'utf8');

const kpis = (html) => [...html.matchAll(/<div class="kpi"><b>(.*?)<\/b>/g)].map((m) => m[1].replace(/\D/g, ''));
// Числа рядов графиков: bars('id', [['подпись', 12], …]) и const hours = […]
const series = (html) => [...html.slice(html.indexOf('<script>')).matchAll(/,\s*(\d+)(?=[\],])/g)].map((m) => m[1]);
const count = (html, tag) => html.split(`<${tag}`).length - 1;

describe('английские версии отчётов альфы', () => {
  test('перевод есть у каждого отчёта, лишних нет', () => {
    expect(names(DIR).length).toBeGreaterThan(0);
    expect(names(path.join(DIR, 'en'))).toEqual(names(DIR));
  });

  test.each(names(DIR))('%s: язык, числа, разметка и ссылки', (f) => {
    const ru = read(f);
    const en = read('en', f);
    expect(en).toContain('<html lang="en">');
    expect(en).toMatch(/<title>Gloopabot alpha: /);
    expect(en.match(/[А-Яа-яЁё]+/g)).toBeNull();
    expect(kpis(en)).toEqual(kpis(ru));
    expect(series(ru).length).toBeGreaterThan(10);
    expect(series(en)).toEqual(series(ru));
    for (const tag of ['section', 'li', 'h2', 'h3']) expect(count(en, tag)).toBe(count(ru, tag));
    expect(en).not.toMatch(/claude\.ai|afkslime\.com\/alpha\//);
  });
});
