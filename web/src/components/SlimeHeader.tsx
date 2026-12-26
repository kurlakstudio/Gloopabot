import type { SlimeCore, Tutorial } from '../lib/api';
import { useLocale } from '../lib/locale';
import { StatBar } from './StatBar';
import { ActivityLine } from './ActivityLine';
import { UiIcon } from './UiIcon';

function label(s: { name: string; emoji: string | null }) {
  return s.emoji ? `${s.emoji} ${s.name}` : s.name;
}

/** Шапка слайма на всех разделах: имя, полосы состояния, занятие с таймером, шаг пути новичка. */
export function SlimeHeader({ slime: s, tutorial }: { slime: SlimeCore; tutorial: Tutorial | null }) {
  const { t } = useLocale();
  return (
    <div className="slime-head">
      <h2 className="slime-name">{s.temperament ? <UiIcon group="portrait" name={s.temperament} emoji="🟢" size={44} /> : <img src="/slime.png" alt="" />}{label(s)}{s.state === 'dead' && ' 💀'}</h2>
      <div className="stats">
        <StatBar kind="hp" label={t('web.hp')} value={s.status.hp} max={s.status.hpMax} />
        <StatBar kind="stamina" label={t('web.stamina')} value={s.status.stamina} max={s.status.staminaMax} />
        <StatBar kind="fatigue" label={t('web.fatigue')} value={s.status.fatigue} max={s.status.fatigueMax} />
        <StatBar kind="food" label={t('web.food')} value={s.status.food} max={s.status.foodMax} />
      </div>
      <ActivityLine activity={s.activity} status={s.status} afk={s.afk} idle={s.afk && s.autoplay} />
      {tutorial && <p className="tutorial">{t('tutorial.line', { n: tutorial.n, total: tutorial.total, step: t(`tutorial.hint_${tutorial.step}`) })}</p>}
    </div>
  );
}
