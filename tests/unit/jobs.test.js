// Должности по постройкам (GDD §3.14.1, §3.14.3): чистые правила без БД.

const jobService = require('../../src/services/jobService');
const { JOB_POSTS, JOBS } = require('../../src/constants/jobs');
const { BUILDINGS } = require('../../src/constants/buildings');
const ru = require('../../src/locales/ru.json');

describe('должности', () => {
  test('у каждой закладываемой постройки, кроме шалаша, — одна должность; у шалаша и улучшений — нет', () => {
    for (const [kind, def] of Object.entries(BUILDINGS)) {
      if (def.disabled || def.upgradeOf) continue;
      if (kind === 'hut') expect(jobService.postOf({ kind })).toBeNull();
      else expect(jobService.postOf({ kind })).toMatchObject({ post: expect.any(String) });
    }
    expect(jobService.postOf({ kind: 'town_hall', upgrade_of: 5 })).toBeNull();
  });

  test('у каждой должности есть название и описание обязанностей; порог — из шкалы', () => {
    for (const p of Object.values(JOB_POSTS)) {
      expect(ru.job[`post_${p.post}`]).toBeTruthy();
      expect(ru.job[`duty_${p.post}`]).toBeTruthy();
      expect(JOBS.practiceSteps).toContain(p.minPractice);
    }
  });

  test('место работает, пока постройка цела и у того же рода', () => {
    const job = { house_id: 7 };
    expect(jobService.usable(job, { status: 'active', house_id: 7 })).toBe(true);
    expect(jobService.usable(job, { status: 'neglected', house_id: 7 })).toBe(false);
    expect(jobService.usable(job, { status: 'active', house_id: 8 })).toBe(false);
    expect(jobService.usable(job, null)).toBe(false);
  });
});

describe('подпись заявителя и работника (GDD §3.14.1)', () => {
  const { renderMessage } = require('../../src/worker/sender');
  // Фейковая БД: роды с именем, господином и названием страны.
  const fakeDb = (houses) => ({
    query: async (sql, [id]) => {
      const h = houses[id];
      if (/SELECT realm_name/.test(sql)) return { rows: h ? [{ realm_name: h.realm_name || null }] : [] };
      return { rows: h ? [{ id, ...h }] : [] };
    }
  });
  const db = fakeDb({
    1: { name: 'Короли', realm_name: 'Желейное <королевство>' },
    2: { name: 'Тестовые', liege_house_id: 1 },
    3: { name: null },
    4: { name: 'Одиночки', realm_name: null }
  });

  test('вассал — страна правителя; без страны — null; безфамильный — house null', async () => {
    expect(await jobService.signOf(db, 2)).toEqual({ house: 'Тестовые', realm: 'Желейное <королевство>' });
    expect(await jobService.signOf(db, 4)).toEqual({ house: 'Одиночки', realm: null });
    expect(await jobService.signOf(db, 3)).toEqual({ house: null, realm: null });
  });

  test('параметры сообщения: HTML экранирован, «безфамильный» и страна — на языке получателя', async () => {
    const p2 = await jobService.signParams(db, 2);
    expect(p2).toEqual({ house: 'Тестовые', realm: { key: 'job.realm_part', params: { realm: 'Желейное &lt;королевство&gt;' } } });
    const p3 = await jobService.signParams(db, 3);
    expect(p3).toEqual({ house: { key: 'common.house_nameless' }, realm: '' });
    const payload = (params) => ({ key: 'job.application_new_noskill', params: { name: 'Буль', x: 1, y: 2, ...params }, keys: { post: 'job.post_warden', building: 'building.manor' } });
    expect(renderMessage(payload(p2), 'ru')).toContain('Буль (род Тестовые, страна «Желейное &lt;королевство&gt;») хочет работать');
    expect(renderMessage(payload(p3), 'en')).toContain('Буль (house nameless) wants to work');
  });
});

describe('оклад за смену (GDD §3.14.4)', () => {
  const { salaryDue } = jobService;
  const rounds = (salary) => [0, 60, 120, 180].map((w) => salaryDue(salary, w, JOBS.roundMinutes));

  test('полная смена — ровно оклад, доли по кругам без потерь', () => {
    expect(JOBS.shiftMinutes).toBe(240);
    for (const s of JOBS.salaryAmounts) expect(rounds(s).reduce((a, b) => a + b, 0)).toBe(s);
    expect(rounds(2)).toEqual([0, 1, 0, 1]);
    expect(rounds(10)).toEqual([2, 3, 2, 3]);
  });

  test('«Стоп» посреди смены — доля по отработанному, вниз; больше смены не платится', () => {
    expect(salaryDue(2, 0, 180)).toBe(1);
    expect(salaryDue(10, 60, 30)).toBe(1); // 90 мин: ⌊3,75⌋ − ⌊2,5⌋
    expect(salaryDue(1, 0, 60)).toBe(0);
    expect(salaryDue(5, 240, 60)).toBe(0);
    expect(salaryDue(0, 0, 240)).toBe(0);
  });

  test('тексты: оклад «за смену», а не «в час»', () => {
    const en = require('../../src/locales/en.json');
    expect(ru.job.salary).toContain('за смену');
    expect(ru.job.hired).toContain('за смену');
    expect(ru.web.house_salary).toBe('🪙 Оклад за смену');
    expect(en.job.salary).toBe('{{coin}} ×{{amount}} per shift');
    expect(ru.guide.text_jobs).not.toMatch(/за час смены|за каждый час/);
  });
});
