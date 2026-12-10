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
