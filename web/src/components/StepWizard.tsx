import { buildingName } from '../lib/actions';
import { useState } from 'react';
import type { AfkEditor, AfkStep } from '../lib/api';
import { useLocale } from '../lib/locale';
import { QUALITY_ICON } from '../lib/actions';

type Lang = 'ru' | 'en';
type Kind = 'go' | 'gather' | 'cook' | 'craft' | 'hunt' | 'eat' | 'eat_store' | 'storage' | 'market' | 'site' | 'quest' | 'siege' | 'research' | 'city';

const KINDS: Kind[] = ['go', 'gather', 'cook', 'craft', 'hunt', 'eat', 'eat_store', 'storage', 'market', 'site', 'quest', 'siege', 'research', 'city'];

const pick = (lang: Lang, n: { ru: string | null; en: string | null } | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');

/**
 * Мастер шага сценария (как k:as → k:at → k:a? у бота): вид → параметры из тех же коротких списков →
 * onAdd(шаги). Стройка даёт сразу «идти + сдать/строить». Значки: ✅ навык освоен, 🔒 — нет.
 */
export function StepWizard({ editor, onAdd, onCancel, busy }: { editor: AfkEditor; onAdd: (steps: AfkStep[]) => void; onCancel: () => void; busy: boolean }) {
  const { t, lang } = useLocale();
  const [kind, setKind] = useState<Kind | null>(null);
  const [pickKey, setPickKey] = useState<string | null>(null);  // ресурс / рецепт / товар / стройка
  const [eatQ, setEatQ] = useState<number | null>(null); // «Поесть со склада»: качество
  const [sellN, setSellN] = useState<number | null>(null);
  const [sellCoin, setSellCoin] = useState<string | null>(null);
  const [huntUntil, setHuntUntil] = useState<{ kind: 'wins'; n: number } | { kind: 'hp_above'; pct: number } | null>(null);
  const ch = editor.choices;
  const mark = (ok: boolean) => (ok ? '✅' : '🔒');
  const typeMark = (k: Kind) => (k in editor.types ? `${mark(editor.types[k])} ` : k === 'city' ? '' : '');
  const btn = (label: string, onClick: () => void, key?: string) => (
    <button key={key ?? label} type="button" className="btn action" disabled={busy} onClick={onClick}>{label}</button>
  );
  const reset = () => { setKind(null); setPickKey(null); setEatQ(null); setSellN(null); setSellCoin(null); setHuntUntil(null); };

  if (!kind) {
    return (
      <div className="wizard">
        <p className="muted">{t('afk.wizard_type')} · {t('afk.legend')}</p>
        <div className="action-grid">
          {KINDS.map((k) => btn(`${typeMark(k)}${t(k === 'city' ? 'web.afk_city_role' : `afk.type_${k}`)}`, () => setKind(k), k))}
        </div>
        <button type="button" className="btn small" onClick={onCancel}>{t('web.afk_cancel')}</button>
      </div>
    );
  }

  let body: React.ReactNode = null;
  if (kind === 'go') {
    body = (
      <div className="action-grid">
        {editor.goTargets.map((g) => {
          const label = g.kind === 'starter' ? t('afk.target_starter') : g.kind === 'origin' ? t('afk.target_origin')
            : g.kind === 'shelter' ? t('afk.target_shelter') : g.kind === 'storage' ? t('afk.target_storage')
              : g.kind === 'building' ? t('afk.target_building', { name: `${buildingName(t, g.buildingKind ?? '', g.name)} (${g.xy.x}, ${g.xy.y})${g.foreign ? ` · ${t('web.afk_markets')}` : ''}` })
                : g.kind === 'waypoint' ? `📍 ${g.name || `${pick(lang, g.territory)} · ${t(`terrain.${g.terrain || 'field'}`)}`} (${g.xy.x}, ${g.xy.y})`
                  : `${pick(lang, g.territory)} (${g.xy.x}, ${g.xy.y})`;
          const target: AfkStep = ['building', 'waypoint', 'territory'].includes(g.kind)
            ? { type: 'go', target: { kind: g.kind as 'building' | 'waypoint' | 'territory', id: Number(g.key.slice(1)) } }
            : { type: 'go', target: { kind: g.kind as 'starter' | 'origin' | 'shelter' | 'storage' } };
          return btn(label, () => onAdd([target]), g.key);
        })}
      </div>
    );
  } else if (kind === 'gather') {
    body = !pickKey ? (
      <div className="action-grid">{editor.gatherables.map((g) => btn(`${mark(g.mastered)} ${t(`item.${g.resource}`)}`, () => setPickKey(g.resource), g.resource))}</div>
    ) : (
      <>
        <p>{t('afk.wizard_until', { item: t(`item.${pickKey}`) })}</p>
        <p className="muted">{t('afk.until_help')}</p>
        <div className="action-grid">
          {ch.gatherCount.map((n) => btn(t('afk.btn_until_count', { n }), () => onAdd([{ type: 'gather', resource: pickKey, until: { kind: 'count', n } }]), `c${n}`))}
          {ch.gatherTimes.map((n) => btn(t('afk.btn_until_times', { n }), () => onAdd([{ type: 'gather', resource: pickKey, until: { kind: 'times', n } }]), `t${n}`))}
          {btn(t('afk.btn_until_full'), () => onAdd([{ type: 'gather', resource: pickKey, until: { kind: 'full' } }]))}
        </div>
      </>
    );
  } else if (kind === 'cook' || kind === 'craft') {
    const list = editor.recipes.filter((r) => r.cooking === (kind === 'cook'));
    body = !pickKey ? (
      <div className="action-grid">{list.map((r) => btn(`${mark(r.mastered)} ${t(`item.${r.output}`)}${r.quantity > 1 ? ` ×${r.quantity}` : ''}`, () => setPickKey(r.key), r.key))}</div>
    ) : (
      <div className="action-grid">
        {ch.craftTimes.map((n) => btn(t('afk.until_times', { n }), () => onAdd([{ type: 'craft', recipe: pickKey, until: { kind: 'times', n } }]), `t${n}`))}
        {btn(t('afk.until_materials'), () => onAdd([{ type: 'craft', recipe: pickKey, until: { kind: 'materials' } }]))}
      </div>
    );
  } else if (kind === 'hunt') {
    body = !huntUntil ? (
      <div className="action-grid">
        {ch.huntWins.map((n) => btn(t('afk.until_wins', { n }), () => setHuntUntil({ kind: 'wins', n }), `w${n}`))}
        {ch.huntHpAbove.map((n) => btn(t('afk.until_hp', { n }), () => setHuntUntil({ kind: 'hp_above', pct: n }), `h${n}`))}
      </div>
    ) : (
      <>
        <p>{t('afk.wizard_tactic')}</p>
        <div className="action-grid">{ch.tactics.map((tac) => btn(t(`afk.tactic_${tac}`), () => onAdd([{ type: 'hunt', until: huntUntil, tactic: tac }]), tac))}</div>
      </>
    );
  } else if (kind === 'eat') {
    body = <div className="action-grid">{btn(t('afk.type_eat'), () => onAdd([{ type: 'eat' }]))}</div>;
  } else if (kind === 'eat_store') {
    body = !pickKey ? (
      <div className="action-grid">
        {btn(t('afk.btn_eat_default'), () => onAdd([{ type: 'eat_store', food: 'any', minQuality: 1, slots: 3 }]))}
        {btn(t('afk.btn_eat_any'), () => setPickKey('any'))}
        {editor.storeFoods.map((f) => btn(t(`item.${f}`), () => setPickKey(f), f))}
      </div>
    ) : eatQ === null ? (
      <>
        <p>{t('afk.wizard_eat_quality')}</p>
        <div className="action-grid">{ch.eatQuality.map((q) => btn(q === 1 ? t('afk.eat_quality_any') : t('afk.eat_quality_min', { icon: QUALITY_ICON[q] ?? '' }),
          () => (pickKey === 'any' ? setEatQ(q) : onAdd([{ type: 'eat_store', food: pickKey, minQuality: q, slots: 1 }])), `q${q}`))}</div>
      </>
    ) : (
      <>
        <p>{t('afk.wizard_eat_slots')}</p>
        <div className="action-grid">{ch.eatSlots.map((n) => btn(String(n), () => onAdd([{ type: 'eat_store', food: 'any', minQuality: eatQ, slots: n }]), `n${n}`))}</div>
      </>
    );
  } else if (kind === 'storage') {
    body = !pickKey ? (
      <div className="action-grid">
        {btn(t('afk.btn_store_all'), () => onAdd([{ type: 'store', resource: 'all' }]))}
        {editor.tradeGoods.map((res) => btn(t('afk.btn_fetch', { item: t(`item.${res}`) }), () => setPickKey(res), res))}
      </div>
    ) : (
      <>
        <p>{t('afk.wizard_fetch', { item: t(`item.${pickKey}`) })}</p>
        <div className="action-grid">{ch.gatherCount.map((n) => btn(t('afk.until_count', { n }), () => onAdd([{ type: 'fetch', resource: pickKey, n }]), `n${n}`))}</div>
      </>
    );
  } else if (kind === 'market') {
    body = !pickKey ? (
      <div className="action-grid">
        {btn(t('afk.btn_collect'), () => onAdd([{ type: 'collect' }]))}
        {editor.tradeGoods.map((res) => btn(`${mark(editor.types.market)} ${t(`item.${res}`)}`, () => setPickKey(res), res))}
      </div>
    ) : sellN === null ? (
      <>
        <p>{t('afk.wizard_sell_qty', { item: t(`item.${pickKey}`) })}</p>
        <div className="action-grid">{ch.sellQty.map((n) => btn(`×${n}`, () => setSellN(n), `q${n}`))}</div>
      </>
    ) : sellCoin === null ? (
      <>
        <p>{t('market.sell_coin')}</p>
        <div className="action-grid">{ch.coins.map((c) => btn(t(`item.${c}`), () => setSellCoin(c), c))}</div>
      </>
    ) : (
      <>
        <p>{t('market.sell_price', { coin: t(`item.${sellCoin}`) })}</p>
        <div className="action-grid">{ch.prices.map((p) => btn(String(p), () => onAdd([{ type: 'sell', resource: pickKey, n: sellN, coin: sellCoin, price: p }]), `p${p}`))}</div>
      </>
    );
  } else if (kind === 'site') {
    body = !pickKey ? (
      <>
        <p className="muted">{editor.sites.length ? t('afk.wizard_site_pick') : t('afk.wizard_site_none')}</p>
        <div className="action-grid">
          {editor.sites.map((b) => btn(`🏗 ${t(`building.${b.kind}`)} (${b.xy.x}, ${b.xy.y})`, () => setPickKey(String(b.id)), `s${b.id}`))}
          {btn(t('afk.btn_deliver_here'), () => onAdd([{ type: 'deliver' }]))}
          {btn(`${mark(editor.types.site)} ${t('afk.btn_build_here')}`, () => onAdd([{ type: 'build' }]))}
        </div>
      </>
    ) : (
      <>
        <p>{t('web.afk_site_what')}</p>
        <div className="action-grid">
          {btn(t('afk.btn_site_deliver'), () => onAdd([{ type: 'go', target: { kind: 'building', id: Number(pickKey) } }, { type: 'deliver' }]))}
          {btn(`${mark(editor.types.site)} ${t('afk.btn_site_build')}`, () => onAdd([{ type: 'go', target: { kind: 'building', id: Number(pickKey) } }, { type: 'build' }]))}
          {btn(`${mark(editor.types.site)} ${t('afk.btn_site_both')}`, () => onAdd([{ type: 'go', target: { kind: 'building', id: Number(pickKey) } }, { type: 'deliver' }, { type: 'build' }]))}
        </div>
      </>
    );
  } else if (kind === 'quest') {
    body = (
      <>
        <p className="muted">{editor.quests.length ? t('afk.wizard_quest') : t('afk.wizard_quest_none')}</p>
        <div className="action-grid">{editor.quests.map((q) => btn(pick(lang, q.title), () => onAdd([{ type: 'quest', questId: q.id }]), `q${q.id}`))}</div>
      </>
    );
  } else if (kind === 'siege') {
    body = <div className="action-grid">{btn(`${mark(editor.types.siege)} ${t('afk.type_siege')}`, () => onAdd([{ type: 'siege' }]))}</div>;
  } else if (kind === 'research') {
    body = <div className="action-grid">{btn(`${mark(editor.types.research)} ${t('afk.type_research')}`, () => onAdd([{ type: 'research' }]))}</div>;
  } else {
    body = <div className="action-grid">{ch.cityRoles.map((role) => btn(`${mark(editor.types[`city_${role}`])} ${t(`afk.type_city_${role}`)}`, () => onAdd([{ type: 'city', role }]), role))}</div>;
  }

  return (
    <div className="wizard">
      <p className="muted">{t('web.afk_step_params')}: {t(kind === 'city' ? 'web.afk_city_role' : `afk.type_${kind}`)}</p>
      {body}
      <div className="wp-btns"><button type="button" className="btn small" onClick={reset}>{t('common.back')}</button><button type="button" className="btn small" onClick={onCancel}>{t('web.afk_cancel')}</button></div>
    </div>
  );
}
