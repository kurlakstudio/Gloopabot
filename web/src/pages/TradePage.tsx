import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type Action, type AuctionView, type MarketView, type Named, type QuestBoard, type QuestItem, type TradeBlock, type TradeView } from '../lib/api';
import { useLocale } from '../lib/locale';
import { actionErrorText, stackName } from '../lib/actions';
import { sortItems } from '../lib/items';
import { screenPath, useSelectedSlime } from '../lib/selectedSlime';
import { useAction } from '../lib/useAction';
import { ActionButtons } from '../components/ActionButtons';
import { Timer } from '../components/Timer';
import type { Params } from '../lib/i18n';

type T = (key: string, params?: Params) => string;
type Act = ReturnType<typeof useAction>;
type Lang = 'ru' | 'en';

const pick = (lang: Lang, n: Named | null | undefined) => (n ? (lang === 'en' ? n.en || n.ru : n.ru || n.en) || '—' : '—');
const QUEST_ICON: Record<string, string> = { deliver: '📦', gather: '⛏', hunt: '🏹', craft: '🔨', bounty: '🎯', escort: '🛡' };

/** Строка локали с таймером на месте {{left}}. */
function WithTimer({ k, params, endsAt }: { k: string; params?: Params; endsAt: string | null }) {
  const { t } = useLocale();
  if (!endsAt) return <>{t(k, { ...params, left: '—' })}</>;
  const [before, after] = t(k, { ...params, left: '\u0000' }).split('\u0000');
  return <>{before}<Timer endsAt={endsAt} />{after}</>;
}

// 💰 Торг (этап 6): рынок на клетке, мировой аукцион, прямой обмен, квесты и доска.
export function TradePage() {
  const { t } = useLocale();
  const { slimeId } = useSelectedSlime();
  const view = useQuery({ queryKey: ['trade', slimeId], queryFn: () => api<TradeView>(screenPath('trade', slimeId)) });
  const action = useAction(slimeId);
  if (view.isPending) return <p>{t('web.loading')}</p>;
  if (view.isError) return <p className="err">{t('web.error', { code: (view.error as Error).message })}</p>;
  const m = view.data!;
  if (m.locked) return <p className="tutorial">{t('tutorial.too_early', { n: m.locked.n, total: m.locked.total, step: t(`tutorial.hint_${m.locked.step}`) })}</p>;
  return (
    <>
      {m.market !== undefined && <MarketBlock market={m.market ?? null} actions={m.actions} action={action} />}
      {m.trade && <TradeBlockView tr={m.trade} actions={m.actions} action={action} />}
      {m.quests && <QuestsBlock q={m.quests} actions={m.actions} action={action} />}
      {m.auction && <AuctionBlock au={m.auction} actions={m.actions} action={action} />}
      {action.error && <p className="err" role="alert">{actionErrorText(t, action.error.code, action.error.details)}</p>}
    </>
  );
}

// ── Рынок ────────────────────────────────────────────────────────────────────
function MarketBlock({ market: mk, actions, action }: { market: MarketView | null; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const [sell, setSell] = useState<{ itemId: number; quantity: number; coin: string; price: number } | null>(null);
  const busy = action.pendingKey != null;
  if (!mk) return <><h3>{t('web.trade_market')}</h3><p className="muted">{t('web.trade_no_market')}</p></>;
  if (mk.denied) return <><h3>{t('web.trade_market')}</h3><p className="muted">{t('web.trade_denied')}</p></>;
  const buys = actions.filter((a): a is Extract<Action, { name: 'market_buy' }> => a.name === 'market_buy');
  const has = (name: Action['name']) => actions.some((a) => a.name === name);
  const item = sell ? mk.sell.inventory.find((i) => i.id === sell.itemId) : null;
  const fee = sell ? Math.max(1, Math.ceil(sell.quantity * sell.price * (mk.rules.listingFeePct / 100) * (1 - 0.1 * mk.sell.settlementSize))) : 0;
  return (
    <>
      <h3>{t('market.title', { commission: mk.commission })}</h3>
      {!mk.lots.length ? <p className="muted">{t('market.no_lots')}</p> : (
        <ul className="items">
          {mk.lots.map((l) => {
            const a = buys.find((x) => x.lotId === l.id);
            return (
              <li key={l.id}>
                <WithTimer k="market.lot_line" params={{ item: stackName(t, l.typeKey, l.quality), n: l.quantity, price: l.price, coin: t(`item.${l.coin}`) }} endsAt={l.expiresAt} />
                {a && (
                  <span className="wp-btns">
                    <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: 1 })}>{t('market.btn_buy', { item: '', n: 1, total: l.price }).trim()}</button>
                    {l.quantity > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: null })}>{t('market.btn_buy', { item: '', n: l.quantity, total: l.price * l.quantity }).trim()}</button>}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {mk.account.length > 0 && <p>{t('market.account', { list: mk.account.map((a) => `${t(`item.${a.coin}`)} ×${a.amount}`).join(', ') })}</p>}
      <ActionButtons actions={actions} only={['market_collect']} onAct={action.act} pendingKey={action.pendingKey} />
      <h4>{t('web.trade_my_lots', { n: mk.mine.length, max: mk.limit })}</h4>
      {!mk.mine.length ? <p className="muted">{t('market.my_empty')}</p> : (
        <ul className="items">
          {mk.mine.map((l) => (
            <li key={l.id}>
              {l.expired ? t('market.my_expired', { item: stackName(t, l.typeKey, l.quality), n: l.quantity }) : <WithTimer k="market.my_line" params={{ item: stackName(t, l.typeKey, l.quality), n: l.quantity, price: l.price, coin: t(`item.${l.coin}`) }} endsAt={l.expiresAt} />}
            </li>
          ))}
        </ul>
      )}
      <ActionButtons actions={actions} only={['market_take']} onAct={action.act} pendingKey={action.pendingKey} />
      <div className="action-grid">
        {has('market_list') && <button type="button" className="btn action" onClick={() => setSell(sell ? null : { itemId: mk.sell.inventory[0].id, quantity: 1, coin: mk.rules.coins[0], price: mk.rules.prices[0] })}>{t('market.btn_sell')}</button>}
        {has('market_commission') && (
          <label className="refine">{t('market.btn_commission', { n: '' })}
            <select value={mk.commission} disabled={busy} onChange={(e) => action.act({ name: 'market_commission', pct: Number(e.target.value) })}>
              {mk.rules.commissions.map((c) => <option key={c} value={c}>{c} %</option>)}
            </select>
          </label>
        )}
      </div>
      {sell && item && (
        <div className="wizard refine">
          <b>{t('market.sell_what')}</b>
          <select value={sell.itemId} onChange={(e) => setSell({ ...sell, itemId: Number(e.target.value), quantity: 1 })}>
            {sortItems(t, lang, mk.sell.inventory).map((i) => <option key={i.id} value={i.id}>{stackName(t, i.typeKey, i.quality)} ×{i.quantity}</option>)}
          </select>
          <label>{t('web.trade_qty')}
            <select value={sell.quantity} onChange={(e) => setSell({ ...sell, quantity: Number(e.target.value) })}>
              {[...new Set([...mk.rules.quantities, item.quantity])].filter((n) => n <= item.quantity).map((n) => <option key={n} value={n}>×{n}</option>)}
            </select>
          </label>
          <label>{t('web.trade_price')}
            <select value={sell.price} onChange={(e) => setSell({ ...sell, price: Number(e.target.value) })}>
              {mk.rules.prices.map((p) => <option key={p} value={p}>{p} × {t(`item.${sell.coin}`)}</option>)}
            </select>
          </label>
          <span className="muted">{t('web.trade_list_fee', { fee, coin: t(`item.${sell.coin}`) })}</span>
          <button type="button" className="btn action" disabled={busy} onClick={() => { action.act({ name: 'market_list', ...sell }); setSell(null); }}>{t('market.btn_sell')}</button>
          <button type="button" className="btn small" onClick={() => setSell(null)}>{t('web.afk_cancel')}</button>
        </div>
      )}
      <p className="hint">{t('market.hint', { days: mk.rules.lotDays, fee: mk.rules.listingFeePct })}</p>
    </>
  );
}

// ── Обмен ────────────────────────────────────────────────────────────────────
function TradeBlockView({ tr, actions, action }: { tr: TradeBlock; actions: Action[]; action: Act }) {
  const { t } = useLocale();
  const [remote, setRemote] = useState<string | null>(null);
  const busy = action.pendingKey != null;
  const cur = tr.current;
  const line = (it: { typeKey: string; quality: number | null; quantity: number; durability: number | null }) => (it.durability != null
    ? t('trade.gear_line', { item: stackName(t, it.typeKey, it.quality), dur: it.durability })
    : t('trade.item_line', { item: stackName(t, it.typeKey, it.quality), n: it.quantity }));
  const puts = actions.filter((a): a is Extract<Action, { name: 'trade_put' }> => a.name === 'trade_put');
  return (
    <>
      <h3>{t('web.trade_exchange')}</h3>
      {cur ? (
        <div className="scenario">
          <h4>{t(cur.remote ? 'trade.title_remote' : 'trade.title', { me: cur.me.name, other: cur.other.name })}</h4>
          <p>{t('trade.you_give', { mark: cur.myOk ? '✅' : '⏳' })}</p>
          <ul className="items">{cur.mine.length ? cur.mine.map((it) => <li key={it.id}>• {line(it)}</li>) : <li className="muted">{t('trade.nothing')}</li>}</ul>
          <p>{t('trade.you_get', { mark: cur.theirOk ? '✅' : '⏳' })}</p>
          <ul className="items">{cur.theirs.length ? cur.theirs.map((it) => <li key={it.id}>• {line(it)}</li>) : <li className="muted">{t('trade.nothing')}</li>}</ul>
          {cur.status !== 'open' ? <p>{t(`trade.status_${cur.status}`)}</p> : (
            <>
              <p className="hint">{t(cur.remote ? 'trade.hint_remote' : 'trade.hint')}</p>
              {puts.length > 0 && (
                <ul className="items">
                  {puts.map((a) => (
                    <li key={a.itemId}>• {stackName(t, a.typeKey, a.quality)} ×{a.max}
                      <span className="wp-btns">
                        <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: 1 })}>➕ ×1</button>
                        {a.max > 1 && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...a, quantity: null })}>➕ ×{a.max}</button>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              <ActionButtons actions={actions} only={['trade_put_inspiration', 'trade_put_coins', 'trade_take_back', 'trade_confirm', 'trade_cancel']} onAct={action.act} pendingKey={action.pendingKey} />
            </>
          )}
        </div>
      ) : (
        <>
          {!tr.nearby.length && <p className="muted">{t('trade.list_empty')}</p>}
          <ActionButtons actions={actions} only={['trade_open']} onAct={action.act} pendingKey={action.pendingKey} />
          {actions.some((a) => a.name === 'trade_open_remote') && (remote === null
            ? <button type="button" className="btn action" onClick={() => setRemote('')}>{t('trade.btn_remote')}</button>
            : (
              <form className="wp-form" onSubmit={(e) => { e.preventDefault(); action.act({ name: 'trade_open_remote', targetName: remote }); setRemote(null); }}>
                <input value={remote} autoFocus placeholder={t('web.trade_remote_name')} onChange={(e) => setRemote(e.target.value)} />
                <button type="submit" className="btn small" disabled={busy || !remote.trim()}>{t('realm.btn_accept')}</button>
                <button type="button" className="btn small" onClick={() => setRemote(null)}>{t('web.afk_cancel')}</button>
              </form>
            ))}
        </>
      )}
    </>
  );
}

// ── Квесты ───────────────────────────────────────────────────────────────────
function questLine(t: T, lang: Lang, q: QuestItem) {
  return <WithTimer k="quest.line" params={{ id: q.id, title: pick(lang, q.title), reward: q.reward.amount, coin: t(`item.${q.reward.coin}`), repeats: q.repeatLeft }} endsAt={q.deadline} />;
}

function QuestsBlock({ q, actions, action }: { q: NonNullable<TradeView['quests']>; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const b = q.board;
  const busy = action.pendingKey != null;
  const for_ = (name: Action['name'], id: number) => actions.find((a) => a.name === name && 'id' in a && a.id === id);
  return (
    <>
      <h3>{t('quest.btn_my')}</h3>
      {!q.mine.length ? <p className="muted">{t('quest.none')}</p> : (
        <ul className="items">
          {q.mine.map((x) => (
            <li key={x.id}>{questLine(t, lang, x)}{x.progress ? ` · ${t('quest.progress', x.progress)}` : ''}
              {for_('quest_hand_in', x.id) && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'quest_hand_in', id: x.id })}>{t('quest.btn_hand_in', { id: x.id })}</button>}
            </li>
          ))}
        </ul>
      )}
      <p className="hint">{t('quest.hand_in_hint')}</p>
      {b && !b.denied && <BoardBlock b={b} actions={actions} action={action} />}
      {b?.denied && <p className="muted">{t('web.trade_denied')}</p>}
      {!b && <p className="muted">{t('web.trade_no_board')}</p>}
    </>
  );
}

function BoardBlock({ b, actions, action }: { b: QuestBoard; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const busy = action.pendingKey != null;
  const w = b.wizard!;
  const [post, setPost] = useState<{ template: string; target: string; n: number; quality: number; coin: string; amount: number; days: number; repeats: number } | null>(null);
  const for_ = (name: Action['name'], id: number) => actions.find((a) => a.name === name && 'id' in a && a.id === id);
  const targets = post ? (post.template === 'bounty' ? w.bountyTargets.map((x) => ({ key: String(x.id), label: x.name }))
    : post.template === 'escort' ? w.escortTerritories.map((x) => ({ key: String(x.id), label: pick(lang, x.name) }))
      : (w.targets[post.template] ?? []).map((k) => ({ key: k, label: post.template === 'hunt' ? t(`monster.${k}`) : t(`item.${k}`) }))) : [];
  const simple = post && !['bounty', 'escort'].includes(post.template);
  return (
    <>
      <h3>{t('quest.board_title', { fee: b.fee!.amount, coin: t(`item.${b.fee!.coin}`) })}</h3>
      <p>{t('quest.open_title')}</p>
      {!b.open.length ? <p className="muted">{t('quest.none')}</p> : (
        <ul className="items">
          {b.open.map((x) => (
            <li key={x.id}>{questLine(t, lang, x)}
              {for_('quest_take', x.id) && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ name: 'quest_take', id: x.id })}>{t('quest.btn_take', { id: x.id })}</button>}
            </li>
          ))}
        </ul>
      )}
      {b.posted.length > 0 && (
        <>
          <p>{t('quest.posted_title')}</p>
          <ul className="items">
            {b.posted.map((x) => (
              <li key={x.id}>{questLine(t, lang, x)} · {t(`quest.status_${x.status}`)}
                {for_('quest_cancel', x.id) && <button type="button" className="btn small danger" disabled={busy} onClick={() => action.act({ name: 'quest_cancel', id: x.id })}>{t('quest.btn_cancel', { id: x.id })}</button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {b.box.length > 0 && <p>{t('quest.box', { list: b.box.map((i) => `${t(`item.${i.typeKey}`)} ×${i.quantity}`).join(', ') })}</p>}
      <div className="action-grid">
        <ActionButtons actions={actions} only={['quest_pickup']} onAct={action.act} pendingKey={action.pendingKey} />
        {actions.some((a) => a.name === 'quest_post') && <button type="button" className="btn action" onClick={() => setPost(post ? null : { template: 'gather', target: w.targets.gather[0], n: w.counts[0], quality: w.qualities[0], coin: w.coins[0], amount: w.rewards[0], days: w.days[0], repeats: w.repeats[0] })}>{t('quest.btn_new')}</button>}
        {actions.some((a) => a.name === 'quest_fee') && (
          <label className="refine">{t('quest.btn_fee', { n: '' })}
            <select value={b.fee!.amount} disabled={busy} onChange={(e) => action.act({ name: 'quest_fee', coin: b.fee!.coin, amount: Number(e.target.value) })}>
              {w.fees.map((f) => <option key={f} value={f}>{f} × {t(`item.${b.fee!.coin}`)}</option>)}
            </select>
          </label>
        )}
      </div>
      {post && (
        <div className="wizard refine">
          <label>{t('web.trade_quest_template')}
            <select value={post.template} onChange={(e) => { const tpl = e.target.value; setPost({ ...post, template: tpl, target: tpl === 'bounty' ? String(w.bountyTargets[0]?.id ?? '') : tpl === 'escort' ? String(w.escortTerritories[0]?.id ?? '') : w.targets[tpl]?.[0] ?? '', n: ['bounty', 'escort'].includes(tpl) ? 1 : post.n, repeats: ['bounty', 'escort'].includes(tpl) ? 1 : post.repeats }); }}>
              {w.templates.map((tpl) => <option key={tpl} value={tpl}>{QUEST_ICON[tpl]} {t(`quest.tpl_${tpl}`, { name: '…', place: '…' })}</option>)}
            </select>
          </label>
          <label>{t('web.trade_quest_target')}
            <select value={post.target} onChange={(e) => setPost({ ...post, target: e.target.value })}>
              {!targets.length && <option value="">{t(post.template === 'bounty' ? 'quest.w_bounty_none' : 'quest.none')}</option>}
              {targets.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            </select>
          </label>
          {simple && <label>{t('quest.w_count')}<select value={post.n} onChange={(e) => setPost({ ...post, n: Number(e.target.value) })}>{w.counts.map((c) => <option key={c} value={c}>×{c}</option>)}</select></label>}
          {post.template === 'craft' && <label>{t('quest.w_quality')}<select value={post.quality} onChange={(e) => setPost({ ...post, quality: Number(e.target.value) })}>{w.qualities.map((x) => <option key={x} value={x}>{t(`quality.${x}`)}</option>)}</select></label>}
          <label>{t('quest.w_reward', { coin: t(`item.${post.coin}`) })}<select value={post.amount} onChange={(e) => setPost({ ...post, amount: Number(e.target.value) })}>{w.rewards.map((x) => <option key={x} value={x}>{x}</option>)}</select></label>
          <label>{t('quest.w_days')}<select value={post.days} onChange={(e) => setPost({ ...post, days: Number(e.target.value) })}>{w.days.map((x) => <option key={x} value={x}>{t('quest.days', { n: x })}</option>)}</select></label>
          {simple && <label>{t('quest.w_count')} ×<select value={post.repeats} onChange={(e) => setPost({ ...post, repeats: Number(e.target.value) })}>{w.repeats.map((x) => <option key={x} value={x}>×{x}</option>)}</select></label>}
          <span className="muted">{t('quest.w_hint')}</span>
          <button type="button" className="btn action" disabled={busy || !post.target} onClick={() => { action.act({ name: 'quest_post', ...post, target: ['bounty', 'escort'].includes(post.template) ? Number(post.target) : post.target }); setPost(null); }}>{t('web.trade_post')}</button>
          <button type="button" className="btn small" onClick={() => setPost(null)}>{t('web.afk_cancel')}</button>
        </div>
      )}
    </>
  );
}

// ── Аукцион ──────────────────────────────────────────────────────────────────
function AuctionBlock({ au, actions, action }: { au: AuctionView; actions: Action[]; action: Act }) {
  const { t, lang } = useLocale();
  const busy = action.pendingKey != null;
  const [list, setList] = useState<{ kind: 'territory' | 'slime'; id: number; startDays: number; buyoutMul: number; days: number } | null>(null);
  const bids = actions.filter((a): a is Extract<Action, { name: 'auction_bid' }> => a.name === 'auction_bid');
  const stock = Object.entries(au.stock).filter(([, n]) => n > 0).map(([k, n]) => `${t(`item.${k}`)} ×${n}`).join(', ') || '—';
  const lotName = (l: AuctionView['lots'][number]) => (l.kind === 'territory' ? t('auction.lot_territory', { name: pick(lang, l.name) }) : t('auction.lot_slime', { name: l.slimeName ?? '' }));
  const sellables = [...au.sellable.territories.map((x) => ({ kind: 'territory' as const, id: x.id, label: `🏞 ${pick(lang, x.name)}` })), ...au.sellable.slimes.map((x) => ({ kind: 'slime' as const, id: x.id, label: `🟢 ${x.name}` }))];
  return (
    <>
      <h3>{t('auction.title', { fee: au.rules.feePct })}</h3>
      <p>{t('auction.stock', { list: stock })}</p>
      {!au.lots.length ? <p className="muted">{t('auction.empty')}</p> : (
        <ul className="items">
          {au.lots.map((l) => {
            const bid = bids.find((x) => x.lotId === l.id);
            return (
              <li key={l.id}>
                <WithTimer k="auction.line" params={{ name: lotName(l), days: l.bestDays ?? l.startDays, state: t(l.bestDays ? 'auction.has_bid' : 'auction.start_price') }} endsAt={l.endsAt} />
                {l.buyoutDays ? ` · ${t('auction.buyout', { days: l.buyoutDays })}` : ''}{l.myBest ? ' · ⭐' : ''}
                {bid && (
                  <span className="wp-btns">
                    {au.rules.steps.map((step) => l.minBid + step - 1).filter((d) => !l.buyoutDays || d < l.buyoutDays).map((d) => (
                      <button key={d} type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...bid, days: d })}>{t('auction.btn_bid', { days: d })}</button>
                    ))}
                    {l.buyoutDays && <button type="button" className="btn small" disabled={busy} onClick={() => action.act({ ...bid, days: l.buyoutDays! })}>{t('auction.btn_buyout', { days: l.buyoutDays })}</button>}
                  </span>
                )}
                {l.own && actions.some((a) => a.name === 'auction_cancel' && a.lotId === l.id) && <button type="button" className="btn small danger" disabled={busy} onClick={() => action.act({ name: 'auction_cancel', lotId: l.id })}>{t('auction.btn_cancel')}</button>}
              </li>
            );
          })}
        </ul>
      )}
      <p className="hint">{t('auction.bid_hint')}</p>
      {actions.some((a) => a.name === 'auction_list') && <button type="button" className="btn action" onClick={() => setList(list ? null : { kind: sellables[0].kind, id: sellables[0].id, startDays: au.rules.starts[0], buyoutMul: 0, days: au.rules.days[0] })}>{t('auction.btn_sell')}</button>}
      {list && (
        <div className="wizard refine">
          <label>{t('auction.sell_what')}
            <select value={`${list.kind}:${list.id}`} onChange={(e) => { const [kind, id] = e.target.value.split(':'); setList({ ...list, kind: kind as 'territory' | 'slime', id: Number(id) }); }}>
              {sellables.map((x) => <option key={`${x.kind}:${x.id}`} value={`${x.kind}:${x.id}`}>{x.label}</option>)}
            </select>
          </label>
          <label>{t('web.trade_start')}<select value={list.startDays} onChange={(e) => setList({ ...list, startDays: Number(e.target.value) })}>{au.rules.starts.map((d) => <option key={d} value={d}>{t('auction.days', { n: d })}</option>)}</select></label>
          <label>{t('web.trade_buyout')}<select value={list.buyoutMul} onChange={(e) => setList({ ...list, buyoutMul: Number(e.target.value) })}>{au.rules.buyouts.map((m) => <option key={m} value={m}>{m ? t('auction.days', { n: list.startDays * m }) : t('auction.no_buyout')}</option>)}</select></label>
          <label>{t('web.trade_term')}<select value={list.days} onChange={(e) => setList({ ...list, days: Number(e.target.value) })}>{au.rules.days.map((d) => <option key={d} value={d}>{t('auction.days', { n: d })}</option>)}</select></label>
          <button type="button" className="btn action" disabled={busy} onClick={() => { action.act({ name: 'auction_list', ...list }); setList(null); }}>{t('auction.btn_sell')}</button>
          <button type="button" className="btn small" onClick={() => setList(null)}>{t('web.afk_cancel')}</button>
        </div>
      )}
    </>
  );
}
