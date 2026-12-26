import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type Config, type ProfileView, type SlimeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionErrorText, actionLabel, buildingName, renamePriceText } from '../lib/actions';
import { diaryText } from '../lib/diary';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Timer } from '../components/Timer';
import { Html } from '../components/Html';

type Act = ReturnType<typeof useAction>;

/** Раздел сайта для кнопки шага пути (STEP_BUTTON бота: m:work → /work, i:open → вдохновение здесь). */
const SECTION_PATH: Record<string, string> = { work: '/work', items: '/items', afk: '/afk', map: '/map', slime: '/' };

// 🟢 Слайм: характер, «Стоп» занятому, имя слайма, путь новичка, книги, вдохновение (шапка и
// слаймы рода — в Layout). Уведомления, справочник и лента — во вкладке ⚙️ Ещё.
export function SlimePage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['slime', slimeId], queryFn: () => api<SlimeView>(screenPath('slime', slimeId)) });
  const profile = useQuery({ queryKey: ['profile', slimeId], queryFn: () => api<ProfileView>(screenPath('profile', slimeId)) });
  const config = useQuery({ queryKey: ['config'], queryFn: () => api<Config>('/config'), staleTime: Infinity });
  const action = useAction(slimeId);
  const s = view.data?.slime;
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  if (!s) return null;
  const p = profile.data;
  return (
    <>
      <p className="muted">{t('slime.temperament', { t: t(`temperament.${s.temperament ?? 'glutton'}`) })}</p>
      {s.hold && <p>{t('slime.hold_line')}</p>}
      {s.bell && <p>{s.bell.waitUntil ? <>{t('bell.line_wait', { left: '' })}<Timer endsAt={s.bell.waitUntil} /></> : t('bell.line_go', s.bell.xy)}</p>}
      <p className="muted">{t('web.position', { x: s.xy.x, y: s.xy.y })}</p>
      <ActionButtons actions={view.data!.actions} onAct={action.act} pendingKey={action.pendingKey} error={null} />
      {p && <TutorialBlock p={p} action={action} />}
      {p && <NameBlock p={p} action={action} />}
      <DiaryBlock v={view.data!} />
      <SheltersBlock v={view.data!} />
      {p?.books && <BooksBlock p={p} action={action} />}
      {p?.inspiration && <InspirationBlock p={p} action={action} bot={config.data?.botUsername ?? null} />}
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}
      {config.data?.botUsername && <p className="hint">{t('web.start_hint', { bot: config.data.botUsername })}</p>}
    </>
  );
}

/** Путь новичка (GDD §9.2): шаги с отметками, текущий — с подсказкой и кнопкой «куда», пропуск с подтверждением. */
function TutorialBlock({ p, action }: { p: ProfileView; action: Act }) {
  const { t } = useLocale();
  const [confirm, setConfirm] = useState(false);
  const tu = p.tutorial;
  if (!tu) return null;
  const keep = p.actions.find((a) => a.name === 'tutorial_keep_name');
  const path = tu.section ? SECTION_PATH[tu.section] : null;
  return (
    <div className="scenario current">
      <h4>{t('web.tutorial_title', { n: tu.n, total: tu.total })}</h4>
      <ol className="steps">
        {tu.steps.map((st) => (
          <li key={st.key} className={st.done ? 'muted' : st.key === tu.step ? 'on' : ''}>
            {st.done ? '✅' : st.key === tu.step ? '👉' : '▫️'} {t(`tutorial.hint_${st.key}`)}
            {st.key === tu.step && tu.progress && <> {t('tutorial.progress', { n: tu.progress.n, total: tu.progress.total, skill: t(`skill.${tu.progress.skill}`) })}</>}
          </li>
        ))}
      </ol>
      <div className="action-grid">
        {keep && <button type="button" className="btn action" disabled={action.pendingKey != null} onClick={() => action.act(keep)}>{actionLabel(t, keep)}</button>}
        {path && tu.section !== 'inspiration' && <Link className="btn action" to={path}>{t(`tutorial.btn_${tu.step}`)}</Link>}
        {!confirm && <button type="button" className="btn small" onClick={() => setConfirm(true)}>{t('tutorial.btn_skip')}</button>}
      </div>
      {confirm && (
        <div className="scenario">
          <Html text={t('tutorial.skip_confirm')} />
          <div className="action-grid">
            <button type="button" className="btn action danger" disabled={action.pendingKey != null} onClick={() => { action.act({ name: 'tutorial_skip' }); setConfirm(false); }}>{t('tutorial.btn_skip_yes')}</button>
            <button type="button" className="btn small" onClick={() => setConfirm(false)}>{t('web.afk_cancel')}</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** 📖 Последние дела (GDD §8.3); у свободного слайма последнее видно сразу. */
function DiaryBlock({ v }: { v: SlimeView }) {
  const { t, lang } = useLocale();
  if (!v.diary.length) return null;
  const time = (at: string) => new Date(at).toLocaleString(lang, { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  return (
    <>
      {!v.slime.activity && <p>{t('diary.last', { time: time(v.diary[0].at), text: diaryText(t, v.diary[0]) })}</p>}
      <details className="scenario">
        <summary>{t('diary.btn_open')}</summary>
        <ul className="items">
          {v.diary.map((e, i) => <li key={i}>{t('diary.line', { time: time(e.at), text: diaryText(t, e) })}</li>)}
        </ul>
      </details>
    </>
  );
}

/** 🛏 Убежища (GDD §3.5.8): ближние первыми, кто где живёт. */
function SheltersBlock({ v }: { v: SlimeView }) {
  const { t } = useLocale();
  if (!v.shelters.length) return null;
  return (
    <details className="scenario">
      <summary>{t('house.btn_shelters')}</summary>
      <ul className="items">
        {v.shelters.map((s) => (
          <li key={s.id}>
            <Html text={t('house.shelters_line', { kind: buildingName(t, s.kind, s.name), x: s.xy.x, y: s.xy.y, n: s.occupants, max: s.capacity, where: s.steps ? t('holdings.steps', { n: s.steps }) : t('holdings.here') }) + (s.mine ? t('house.shelters_mine') : '')} />
            {s.residents.length > 0 && <span className="muted">{t('house.shelters_who', { list: s.residents.map((r) => r.name).join(', ') })}</span>}
          </li>
        ))}
      </ul>
      <p className="hint">{t('house.shelters_hint')}</p>
    </details>
  );
}

/** Имя слайма — форма вместо текстового ввода бота (slime.rename_prompt). */
function NameBlock({ p, action }: { p: ProfileView; action: Act }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  if (!p.actions.some((a) => a.name === 'slime_rename')) return null;
  if (!open) return <p><button type="button" className="btn small" onClick={() => { setName(p.slime.name); setOpen(true); }}>{t('slime.btn_rename')}</button></p>;
  return (
    <form className="wp-form" onSubmit={(e) => { e.preventDefault(); if (p.nameRules.price && !window.confirm(renamePriceText(t, p.nameRules))) return; action.act({ name: 'slime_rename', newName: name }); setOpen(false); }}>
      <input value={name} autoFocus maxLength={p.nameRules.max} placeholder={t(p.nameRules.price ? 'slime.rename_again' : 'slime.rename_prompt', { min: p.nameRules.min, max: p.nameRules.max })} onChange={(e) => setName(e.target.value)} />
      <button type="submit" className="btn small" disabled={action.pendingKey != null || !name.trim() || p.nameRules.have < p.nameRules.price}>{t('notify.saved')}</button>
      <button type="button" className="btn small" onClick={() => setOpen(false)}>{t('web.afk_cancel')}</button>
      <p className="hint">{renamePriceText(t, p.nameRules)}</p>
    </form>
  );
}

/** 📚 Книги и теория (GDD §5.1.2): «Грамотность», книги в сумке с «прочесть/переписать», написать книгу. */
function BooksBlock({ p, action }: { p: ProfileView; action: Act }) {
  const { t, lang } = useLocale();
  const [writing, setWriting] = useState(false);
  const b = p.books!;
  const list = (cost: Record<string, number>) => Object.entries(cost).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ');
  const reads = p.actions.filter((a): a is Extract<Action, { name: 'book_read' | 'book_copy' }> => a.name === 'book_read' || a.name === 'book_copy');
  const writes = p.actions.filter((a): a is Extract<Action, { name: 'book_write' }> => a.name === 'book_write');
  const literacy = p.actions.find((a) => a.name === 'book_literacy');
  return (
    <details className="scenario">
      <summary>{t('book.btn_open')}</summary>
      {b.literate ? <Html text={t('book.literate')} /> : b.literacyReady ? <Html text={t('book.literacy_ready')} /> : <Html text={t('book.literacy_locked', { milestone: b.milestones[0] })} />}
      {literacy && <ActionButtons actions={[literacy]} onAct={action.act} pendingKey={action.pendingKey} />}
      <Html text={t('book.in_bag')} />
      {!b.books.length && <p className="muted">{t('book.none')}</p>}
      <ul className="items">
        {b.books.map((bk) => (
          <li key={bk.id}>
            <Html text={t('book.line', { skill: t(`skill.${bk.skill}`), milestone: b.milestones[bk.milestone], author: bk.author ?? '?', copy: bk.copyist ? t('book.copied_by', { name: bk.copyist }) : '' })} />
            <ActionButtons actions={reads.filter((a) => a.id === bk.id).map((a) => ({ ...a, milestone: b.milestones[a.milestone] }))} onAct={(a) => action.act({ ...a, milestone: bk.milestone } as Action)} pendingKey={action.pendingKey} />
          </li>
        ))}
      </ul>
      <Html className="hint" text={t('book.hint', { write: list(b.cost.write), copy: list(b.cost.copy) })} />
      {b.literate && !writing && <button type="button" className="btn small" onClick={() => setWriting(true)}>{t('book.btn_write')}</button>}
      {writing && (
        <div className="scenario">
          <Html text={t(writes.length ? 'book.write_skill' : 'book.write_none', { milestone: b.milestones[0] })} />
          <div className="action-grid">
            {writes.map((a) => (
              <button key={`${a.skill}:${a.milestone}`} type="button" className="btn action" disabled={action.pendingKey != null} lang={lang}
                onClick={() => { action.act(a); setWriting(false); }}>{actionLabel(t, { ...a, milestone: b.milestones[a.milestone] })}</button>
            ))}
          </div>
          <button type="button" className="btn small" onClick={() => setWriting(false)}>{t('web.afk_cancel')}</button>
        </div>
      )}
    </details>
  );
}

/** ✨ Вдохновение (GDD §7.1): срок, автопродление, запас рода, активация; покупка — в боте за Stars. */
function InspirationBlock({ p, action, bot }: { p: ProfileView; action: Act; bot: string | null }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const insp = p.inspiration!;
  // Заглянул — шаг пути «вдохновение» закрыт (как i:open у бота).
  useEffect(() => { if (open && p.tutorial?.step === 'inspiration') action.act({ name: 'inspiration_seen' }); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const line = insp.testMode ? t('afk.inspiration_test') : !insp.active ? t('afk.inspiration_none')
    : <>{t(insp.source === 'trial' ? 'afk.inspiration_trial' : 'afk.inspiration_active', { left: '\u0000' }).split('\u0000')[0]}{insp.until && <Timer endsAt={insp.until} />}</>;
  return (
    <details className="scenario" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{t('inspiration.btn_open')}{p.tutorial?.step === 'inspiration' ? ' 👉' : ''}</summary>
      <p>{line}</p>
      <p>{t(insp.autoRenew ? 'inspiration.auto_on' : 'inspiration.auto_off')}</p>
      <Html text={t('inspiration.stock_title')} />
      <p>{insp.stock.length ? insp.stock.map((s) => t('inspiration.stock_line', { item: t(`item.${s.typeKey}`), n: s.quantity })).join(' · ') : t('inspiration.stock_empty')}</p>
      <ActionButtons actions={p.actions.filter((a) => a.name === 'inspiration_activate' || a.name === 'inspiration_auto')} onAct={action.act} pendingKey={action.pendingKey} />
      {!insp.testMode && (
        <p>
          {bot ? <a className="btn small" href={`https://t.me/${bot}`} target="_blank" rel="noreferrer">{t('web.inspiration_buy_in_bot')}</a> : t('web.inspiration_buy_in_bot')}
          {' '}<span className="muted">{insp.items.map((i) => t('inspiration.btn_price', { item: t(`item.${i.typeKey}`), price: i.price })).join(' · ')}</span>
        </p>
      )}
      <Html className="hint" text={t(insp.testMode ? 'inspiration.hint_test' : 'inspiration.hint')} />
    </details>
  );
}
