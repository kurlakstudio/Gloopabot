import { useState } from 'react';
import type { Action, ProfileView, SlimeCore } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionLabel } from '../lib/actions';
import { Html } from './Html';
import { UiIcon } from './UiIcon';

export type Tutorial = NonNullable<ProfileView['tutorial']>;
export type VoiceWindow = 'work' | 'items' | 'afk' | 'slime';

/**
 * Окно, куда ведёт шаг пути новичка (docs/tech/web-client-v2.md, этап F): раздел шага из
 * profileView (tutorialService.STEP_BUTTON) → окно игры. Имя и вдохновение — окно слайма; сводка — ждать.
 */
export function tutorialWindow(tu: Pick<Tutorial, 'step' | 'section'> | null): VoiceWindow | null {
  if (!tu) return null;
  if (tu.step === 'name') return 'slime';
  switch (tu.section) {
    case 'work': return 'work';
    case 'items': return 'items';
    case 'afk': return 'afk';
    case 'inspiration': return 'slime';
    default: return null;
  }
}

/**
 * Голос слайма — советник пути новичка в углу экрана (GDD §9.2): говорит сам выбранный слайм
 * (портрет его характера), текущий шаг с подсказкой и прогрессом освоения, кнопка шага открывает
 * его окно (кнопка меню того же окна подсвечена), список шагов, «оставить имя», пропуск пути с
 * подтверждением. Сворачивается в значок «n/N» (на телефоне — свёрнут сразу).
 */
export function TutorialVoice({ tutorial: tu, slime, actions, act, busy, onOpen, collapsedDefault = false }: {
  tutorial: Tutorial; slime: SlimeCore | null; actions: Action[]; act: (a: Action) => void; busy: boolean;
  onOpen: (w: VoiceWindow) => void; collapsedDefault?: boolean;
}) {
  const { t } = useLocale();
  const [collapsed, setCollapsed] = useState(collapsedDefault);
  const [steps, setSteps] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const target = tutorialWindow(tu);
  const keep = actions.find((a) => a.name === 'tutorial_keep_name');
  const face = slime?.temperament
    ? <UiIcon group="portrait" name={slime.temperament} emoji={slime.emoji ?? '🟢'} size={collapsed ? 34 : 56} />
    : <span className="ui-emoji" aria-hidden="true">{slime?.emoji ?? '🟢'}</span>;

  if (collapsed) {
    return (
      <button type="button" className="hud-voice collapsed game-card" onClick={() => setCollapsed(false)}
        aria-label={t('web.voice_show', { n: tu.n, total: tu.total })}>
        <span className="voice-face">{face}</span><b>{tu.n}/{tu.total}</b>
      </button>
    );
  }
  return (
    <aside className="hud-voice game-card" aria-label={t('web.voice_title')}>
      <div className="voice-head">
        <span className="voice-face">{face}</span>
        <div className="voice-bubble">
          <Html className="tutorial" text={t('tutorial.line', { n: tu.n, total: tu.total, step: t(`tutorial.hint_${tu.step}`) })} />
          {tu.progress && <p className="voice-progress">{t('tutorial.progress', { n: tu.progress.n, total: tu.progress.total, skill: t(`skill.${tu.progress.skill}`) })}</p>}
        </div>
        <button type="button" className="btn small voice-hide" onClick={() => setCollapsed(true)} aria-label={t('web.voice_hide')}>–</button>
      </div>
      <div className="action-grid">
        {keep && <button type="button" className="btn action" disabled={busy} onClick={() => act(keep)}>{actionLabel(t, keep)}</button>}
        {target && tu.step !== 'name' && <button type="button" className="btn action" onClick={() => onOpen(target)}>{t(`tutorial.btn_${tu.step}`)}</button>}
        {tu.step === 'name' && <button type="button" className="btn small" onClick={() => onOpen('slime')}>{t('web.voice_rename')}</button>}
        <button type="button" className="btn small" onClick={() => setSteps((v) => !v)} aria-expanded={steps}>{t('web.voice_steps')}</button>
      </div>
      {steps && (
        <ol className="steps voice-steps">
          {tu.steps.map((st) => (
            <li key={st.key} className={st.done ? 'muted' : st.key === tu.step ? 'on' : ''}>
              {st.done ? '✅' : st.key === tu.step ? '👉' : '▫️'} {t(`tutorial.hint_${st.key}`)}
            </li>
          ))}
        </ol>
      )}
      {steps && !confirm && <button type="button" className="btn small" onClick={() => setConfirm(true)}>{t('tutorial.btn_skip')}</button>}
      {confirm && (
        <div className="scenario">
          <Html text={t('tutorial.skip_confirm')} />
          <div className="action-grid">
            <button type="button" className="btn action danger" disabled={busy} onClick={() => { act({ name: 'tutorial_skip' }); setConfirm(false); }}>{t('tutorial.btn_skip_yes')}</button>
            <button type="button" className="btn small" onClick={() => setConfirm(false)}>{t('web.afk_cancel')}</button>
          </div>
        </div>
      )}
    </aside>
  );
}
