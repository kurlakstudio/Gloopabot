import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type AfkScenario, type AfkView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { registerRecipeOutputs, stepText } from '../lib/afkText';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { StepWizard } from '../components/StepWizard';
import { Timer } from '../components/Timer';

type Act = ReturnType<typeof useAction>;

// 🧠 АФК (этап 4): статус и вдохновение, сценарии с редактором шагов и уточнений, реакции.
export function AfkPage() {
  const { t, lang } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['afk', slimeId], queryFn: () => api<AfkView>(screenPath('afk', slimeId)) });
  const action = useAction(slimeId);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const m = view.data!;
  if (m.locked) return <p className="tutorial">{t('tutorial.too_early', { n: m.locked.n, total: m.locked.total, step: t(`tutorial.hint_${m.locked.step}`) })}</p>;
  if (m.editor) registerRecipeOutputs(m.editor.recipes);
  const has = (name: Action['name']) => m.actions.some((a) => a.name === name);
  const insp = m.inspiration!;
  const inspText = insp.mode === 'test' ? t('afk.inspiration_test') : insp.mode === 'none' ? t('afk.inspiration_none') : null;
  const active = m.scenarios!.find((s) => s.current);
  return (
    <>
      <p>{t(m.afk ? 'afk.status_on' : 'afk.status_off')}</p>
      <p>{inspText ?? <>{t(insp.mode === 'trial' ? 'afk.inspiration_trial' : 'afk.inspiration_active', { left: '' })}<Timer endsAt={insp.until!} /></>}</p>
      {m.afk && active && <p>{t('afk.now', { scenario: active.name, step: active.current?.step != null && active.steps[active.current.step] ? stepText(t, lang, active.steps[active.current.step]) : '—' })}</p>}
      <ActionButtons actions={m.actions} only={['afk_on', 'afk_off']} onAct={action.act} pendingKey={action.pendingKey} error={action.error} />

      <h3>{t('afk.scenarios_title', { n: m.scenarios!.length, max: m.limits!.scenarios })}</h3>
      {!m.scenarios!.length && <p className="muted">{t('afk.scenarios_empty')}</p>}
      {m.scenarios!.map((sc) => <ScenarioCard key={sc.id} sc={sc} m={m} action={action} />)}
      {has('scenario_add') && (
        <div className="action-grid">
          {m.actions.filter((a): a is Extract<Action, { name: 'scenario_add' }> => a.name === 'scenario_add').map((a) => {
            const preset = m.presets!.find((p) => p.key === a.preset);
            const ok = !preset || !preset.missing.length;
            const label = a.preset === null ? t('web.afk_scenario_new') : `${ok ? '✅' : '🔒'} ${a.resource ? t('afk.preset_forage_res', { resource: t(`item.${a.resource}`) }) : t(`afk.preset_${a.preset}`)}`;
            return <button key={a.preset ?? 'own'} type="button" className="btn action" disabled={action.pendingKey != null} onClick={() => action.act({ ...a, lang })}>{label}</button>;
          })}
        </div>
      )}
      <p className="hint">{t('afk.hint')}</p>
      <p className="muted">{m.mastered!.length ? t('afk.mastered_list', { list: m.mastered!.map((s) => t(`skill.${s}`)).join(', ') }) : t('afk.mastered_none')}</p>

      {has('reaction') && <Reactions m={m} action={action} />}
    </>
  );
}

function ScenarioCard({ sc, m, action }: { sc: AfkScenario; m: AfkView; action: Act }) {
  const { t, lang } = useLocale();
  const [wizard, setWizard] = useState(false);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [stockItem, setStockItem] = useState<string>('');
  const ch = m.editor!.choices;
  const for_ = (name: Action['name']) => m.actions.find((a) => a.name === name && 'id' in a && a.id === sc.id);
  const mark = sc.missing.length ? t('afk.mark_locked', { skills: sc.missing.map((s) => t(`skill.${s}`)).join(', ') }) : sc.enabled ? '✅' : '⏸';
  const busy = action.pendingKey != null;
  const seasons = sc.seasons ?? ch.seasons;
  const toggleSeason = (s: string) => {
    const next = seasons.includes(s) ? seasons.filter((x) => x !== s) : [...seasons, s];
    action.act({ name: 'scenario_seasons', id: sc.id, seasons: next });
  };
  return (
    <div className={`scenario ${sc.current ? 'current' : ''}`}>
      <div className="scenario-head">
        {renaming !== null ? (
          <form className="wp-form" onSubmit={(e) => { e.preventDefault(); action.act({ name: 'scenario_rename', id: sc.id, newName: renaming }); setRenaming(null); }}>
            <input value={renaming} maxLength={24} autoFocus onChange={(e) => setRenaming(e.target.value)} />
            <button type="submit" className="btn small">{t('notify.saved')}</button>
          </form>
        ) : <h4>{sc.index + 1}. {mark} {sc.name}{sc.current ? ` ${t('web.afk_current')}` : ''}</h4>}
        <span className="wp-btns">
          {for_('scenario_toggle') && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_toggle', id: sc.id })}>{t(sc.enabled ? 'afk.btn_disable' : 'afk.btn_enable')}</button>}
          {for_('scenario_up') && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_up', id: sc.id })}>{t('afk.btn_up')}</button>}
          {for_('scenario_rename') && <button type="button" className="btn small" onClick={() => setRenaming(sc.name)}>{t('web.afk_rename')}</button>}
          {for_('scenario_delete') && <button type="button" className="btn small danger" disabled={busy} onClick={() => { if (window.confirm(t('afk.delete_confirm'))) action.act({ name: 'scenario_delete', id: sc.id }); }}>{t('afk.btn_delete')}</button>}
        </span>
      </div>
      <p className="muted">{t('afk.steps_title', { n: sc.steps.length, max: m.limits!.steps })}</p>
      {sc.steps.length ? (
        <ol className="steps">
          {sc.steps.map((s, i) => (
            <li key={i} className={sc.current?.step === i ? 'on' : ''}>
              <span>{stepText(t, lang, s)}{s.locked && s.skill ? ` ${t('web.afk_locked_step', { skill: t(`skill.${s.skill}`) })}` : ''}</span>
              {for_('step_delete') && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'step_delete', id: sc.id, index: i })}>🗑</button>}
            </li>
          ))}
        </ol>
      ) : <p className="muted">{t('afk.steps_empty')}</p>}
      {for_('step_add') && !wizard && <button type="button" className="btn action" disabled={busy} onClick={() => setWizard(true)}>{t('afk.btn_add_step')}</button>}
      {wizard && m.editor && <StepWizard editor={m.editor} busy={busy} onCancel={() => setWizard(false)} onAdd={(steps) => { action.act({ name: 'step_add', id: sc.id, steps }); setWizard(false); }} />}

      <div className="refine">
        {for_('scenario_repeat') && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_repeat', id: sc.id })}>{t(sc.repeat ? 'afk.btn_repeat_on' : 'afk.btn_repeat_off')}</button>}
        {for_('scenario_stop_hp') && (
          <label>{t('web.afk_stop_hp_label')}
            <select value={sc.stopHp} disabled={busy} onChange={(e) => action.act({ name: 'scenario_stop_hp', id: sc.id, n: Number(e.target.value) })}>
              {ch.stopHp.map((n) => <option key={n} value={n}>{n ? `${n} %` : t('web.afk_stop_none')}</option>)}
            </select>
          </label>
        )}
        {for_('scenario_seasons') && (
          <span className="seasons">{t('web.afk_seasons')}: {ch.seasons.map((s) => (
            <button key={s} type="button" className={`btn small ${seasons.includes(s) ? 'on' : 'off'}`} disabled={busy} onClick={() => toggleSeason(s)}>{seasons.includes(s) ? '✅' : '▫️'} {t(`season.${s}`)}</button>
          ))}</span>
        )}
        {for_('scenario_stock') && (
          <span className="stock">
            {sc.stock ? t(sc.stock.op === '<' ? 'afk.stock_lt' : 'afk.stock_ge', { item: t(`item.${sc.stock.item}`), n: sc.stock.n }) : t('afk.stock_none')}{' '}
            {sc.stock && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_stock', id: sc.id, item: null })}>{t('afk.btn_stock_clear')}</button>}
            <select value={stockItem} onChange={(e) => setStockItem(e.target.value)}>
              <option value="">{t('web.afk_stock_label')}…</option>
              {m.editor!.stockItems.map((k) => <option key={k} value={k}>{t(`item.${k}`)}</option>)}
            </select>
            {stockItem && ch.stock.ge.map((n) => <button key={`ge${n}`} type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_stock', id: sc.id, item: stockItem, op: '>=', n })}>≥ {n}</button>)}
            {stockItem && ch.stock.lt.map((n) => <button key={`lt${n}`} type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'scenario_stock', id: sc.id, item: stockItem, op: '<', n })}>&lt; {n}</button>)}
          </span>
        )}
      </div>
    </div>
  );
}

function Reactions({ m, action }: { m: AfkView; action: Act }) {
  const { t } = useLocale();
  const r = m.reactions!;
  const ch = m.editor!.choices;
  const busy = action.pendingKey != null;
  const set = (key: 'hpLow' | 'toolBroken' | 'attacked' | 'badFood' | 'sleepPlace', value: string | number) => action.act({ name: 'reaction', key, value });
  return (
    <>
      <h3>{t('afk.reactions_title')}</h3>
      <div className="refine">
        <label>{t('web.afk_reaction_hp')}
          <select value={r.hpLow} disabled={busy} onChange={(e) => set('hpLow', Number(e.target.value))}>
            {ch.hpThresholds.map((n) => <option key={n} value={n}>{n ? `${n} %` : t('web.afk_off_label')}</option>)}
          </select>
        </label>
        <label>{t('web.afk_reaction_tool')}
          <select value={r.toolBroken} disabled={busy} onChange={(e) => set('toolBroken', e.target.value)}>
            <option value="skip">{t('afk.reaction_tool_skip')}</option><option value="continue">{t('afk.reaction_tool_continue')}</option>
          </select>
        </label>
        <label>{t('web.afk_reaction_attacked')}
          <select value={r.attacked} disabled={busy} onChange={(e) => set('attacked', e.target.value)}>
            <option value="fight">{t('afk.reaction_attacked_fight')}</option><option value="flee">{t('afk.reaction_attacked_flee')}</option>
          </select>
        </label>
        <label>{t('web.afk_reaction_food')}
          <select value={r.badFood} disabled={busy} onChange={(e) => set('badFood', e.target.value)}>
            {ch.badFood.map((v) => <option key={v} value={v}>{t(`afk.reaction_food_${v}`)}</option>)}
          </select>
        </label>
        <label>{t('web.afk_reaction_bed')}
          <select value={r.sleepPlace} disabled={busy} onChange={(e) => set('sleepPlace', e.target.value)}>
            {ch.sleepPlace.map((v) => <option key={v} value={v}>{t(`afk.reaction_bed_${v}`, { n: 6 })}</option>)}
          </select>
        </label>
      </div>
      <p className="muted">{t('afk.reaction_full')} · {t('afk.reaction_sleep')}</p>
    </>
  );
}
