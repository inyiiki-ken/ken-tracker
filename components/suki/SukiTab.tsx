"use client";

import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Trash2 } from 'lucide-react';
import TabHeader from '@/components/TabHeader';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getTabConfig, saveTabConfig } from '@/lib/api';
import { customerKey } from '@/lib/customerId';
import { formatDate } from '@/lib/formatters';
import { gramsPerStamp, hasCard, isQuiet, MAX_STAMPS, moreText, MSG_LABEL, r2, rewardsReady, startsText, walkInsOf, type MsgKey, type SukiConfig, type SukiState } from '@/lib/suki';
import { useSuki, type SukiCtx } from './SukiProvider';
import TodayGold from './TodayGold';

export default function SukiTab({ searchQuery, onSearchChange }: { searchQuery: string; onSearchChange: (q: string) => void }) {
  const suki = useSuki();
  const [view, setView] = useState<'cards' | 'rules'>('cards');
  if (!suki) return <TurnOn />;
  return (
    <div className="min-h-screen bg-background pb-24">
      <TabHeader title="Suki Cards" subtitle="Stamps, rewards and reseller rate" searchQuery={searchQuery} onSearchChange={onSearchChange} />
      <div className="px-3 sm:px-4 pt-4 space-y-4 max-w-6xl mx-auto">
        {suki.loadError && (
          <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-destructive/50 bg-destructive/10 p-3 text-sm">
            <p className="flex-1 basis-60">The suki cards could not be loaded, so the stamps below may be wrong. {suki.loadError}</p>
            <Button size="sm" variant="outline" onClick={suki.reload}>Try again</Button>
          </div>
        )}
        <TodayGold ctx={suki} />
        <div className="flex flex-wrap gap-2 justify-between">
          <div className="flex rounded-full border border-border bg-secondary/30 p-0.5" role="tablist" aria-label="Suki view">
            {([['cards', 'Cards'], ...(suki.can.superAdmin ? [['rules', 'Rules']] : [])] as ['cards' | 'rules', string][]).map(([v, label]) => (
              <button key={v} type="button" role="tab" aria-selected={view === v} onClick={() => setView(v)} className={`rounded-full px-4 py-2 text-xs font-bold ${view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}>{label}</button>
            ))}
          </div>
          <div className="flex gap-2">
            {suki.can.staff && <Button variant="outline" onClick={() => suki.open({ t: 'new' })}><Plus /> New card</Button>}
            <Button onClick={() => suki.open({ t: 'walk' })}><Plus /> New walk-in</Button>
          </div>
        </div>
        {view === 'rules' && suki.can.superAdmin ? <Rules ctx={suki} /> : <Cards ctx={suki} query={searchQuery} />}
      </div>
    </div>
  );
}

/** The tab is off for this shop. Only a super admin or developer gets here: everyone else doesn't see the tab. */
function TurnOn() {
  const [busy, setBusy] = useState(false);
  const turnOn = async () => {
    setBusy(true);
    try {
      // Read fresh, so tab changes made on another PC are kept.
      const { config } = await getTabConfig();
      const saved = config ? JSON.parse(config) : {};
      await saveTabConfig({ config: JSON.stringify({ ...saved, overrides: { ...saved.overrides, suki: { ...saved.overrides?.suki, visible: true } } }) });
      window.location.reload();
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Not saved. Try again.'); setBusy(false); }
  };
  return (
    <div className="px-4 py-16 max-w-md mx-auto text-center space-y-4">
      <h1 className="font-cinzel text-xl text-primary">Suki Cards is off</h1>
      <p className="text-sm text-muted-foreground">Turn it on to give stamps, make cards and add walk-ins for this shop. Your staff will see the tab too. No stamps count until you set a start date in Rules.</p>
      <Button onClick={turnOn} disabled={busy}>{busy ? 'Turning on…' : 'Turn on Suki Cards'}</Button>
    </div>
  );
}

const lastTold = (s: SukiState) => { const l = s.card?.log.filter(x => x.k !== 'hint').at(-1); return l ? l.c : 0; };

function Cards({ ctx, query }: { ctx: SukiCtx; query: string }) {
  const { cfg, states, today, can } = ctx;
  const [f, setF] = useState('all');
  const list = useMemo(() => {
    const q = customerKey(query);
    return [...states.values()].filter(s => !s.reseller && (s.count > 0 || hasCard(s.card)) && (!q || customerKey(s.name).includes(q) || customerKey(s.card?.nick ?? '').includes(q) || (/\d/.test(q) && s.phone.replace(/\D/g, '').includes(q)) || customerKey(s.card?.unlock?.id ?? '').includes(q)))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }, [states, query]);
  const FILTERS: [string, string, (s: SukiState) => boolean][] = [
    ['all', 'All', () => true],
    ['none', 'No card sent yet', s => !s.card?.createdAt],
    ['tell', 'New stamps to tell', s => !!s.card?.createdAt && !s.card.unlock && s.count > lastTold(s)],
    ['reward', 'Reward ready', s => rewardsReady(s, cfg).length > 0],
    ['one', '1 stamp away', s => s.count + 1 === MAX_STAMPS || cfg.rewards.some(r => r.n === s.count + 1)],
    ['full', 'Waiting for Unlock', s => s.count >= MAX_STAMPS && !s.card?.unlock],
    ['on', 'Reseller rate on', s => !!s.card?.unlock],
  ];
  // Also people without a stamp yet: they are the ones to convince.
  const q = customerKey(query);
  const boughtToday = useMemo(() => [...states.values()].filter(s => !s.reseller && (s.gramsByDay[today] || walkInsOf(ctx.records, s, today).length)).sort((a, b) => a.name.localeCompare(b.name)), [states, ctx.records, today])
    .filter(s => !q || customerKey(s.name).includes(q));
  const pick = FILTERS.find(x => x[0] === f)![2];
  const quiet = list.filter(s => isQuiet(s, cfg, today));
  const tag = 'text-[11px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap';
  const row = 'flex flex-wrap items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5';
  return (<>
    {cfg.start > today && <p role="status" className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">{startsText(cfg)}</p>}
    {can.staff && boughtToday.length > 0 && (
      <section className="space-y-2">
        <h2 className="font-cinzel text-sm text-primary">Bought today</h2>
        {boughtToday.map(s => (
          <div key={s.key} className={row}>
            <div className="flex-1 basis-56 min-w-0"><b>{s.name}</b><p className="text-sm text-muted-foreground">{s.unpaidIds.length && !s.gramsByDay[today] ? 'Not fully paid yet, so stamps wait.' : moreText(s, cfg, today) || 'Add another item to today’s purchase.'}</p></div>
            <Button size="sm" onClick={() => ctx.open({ t: 'walk', key: s.key })}><Plus /> Add more</Button>
          </div>
        ))}
      </section>
    )}
    {quiet.length > 0 && (
      <section className="space-y-2">
        <h2 className="font-cinzel text-sm text-primary">No purchase for {cfg.months} months</h2>
        {quiet.map(s => (
          <div key={s.key} className={row}>
            <div className="flex-1 basis-56"><b>{s.name}</b> <span className="text-primary text-xs">{s.card!.unlock!.id}</span><p className="text-xs text-muted-foreground">Last purchase {s.lastPurchase ? formatDate(s.lastPurchase) : 'none'}. Keep the reseller rate?</p></div>
            {can.admin && <Button size="sm" variant="outline" onClick={() => void ctx.change(s, { op: 'keep' })}>Keep the rate</Button>}
            {can.superAdmin && <Button size="sm" variant="outline" className="text-destructive border-destructive/40" onClick={() => ctx.open({ t: 'card', key: s.key })}>Open to remove</Button>}
          </div>
        ))}
      </section>
    )}
    <section className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([k, label, fn]) => {
          const n = list.filter(fn).length;
          return <button key={k} type="button" aria-pressed={f === k} onClick={() => setF(k)} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${f === k ? 'bg-primary text-primary-foreground border-primary' : 'border-border text-muted-foreground hover:text-foreground'}`}>{label} ({n})</button>;
        })}
      </div>
      {list.filter(pick).map(s => (
        <div key={s.key} className={row}>
          <div className="flex-1 basis-56 min-w-0">
            <button type="button" className="font-cinzel text-sm text-primary text-left hover:underline" onClick={() => ctx.open({ t: 'card', key: s.key })}>{s.name}</button>
            <p className="text-xs text-muted-foreground">Last purchase {s.lastPurchase ? formatDate(s.lastPurchase) : 'none'}{s.phone ? ` · ${s.phone}` : ''}</p>
          </div>
          <span className={`${tag} bg-primary/15 text-primary border-primary/40`}>{s.count}/10</span>
          {rewardsReady(s, cfg).map(r => <span key={r.n} className={`${tag} text-success border-success/40`}>Reward at {r.n} ready</span>)}
          {s.card?.unlock ? <span className={`${tag} text-success border-success/40`}>{s.card.unlock.id}</span> : s.count >= MAX_STAMPS && <span className={`${tag} text-warning border-warning/40`}>Waiting for Unlock</span>}
          {can.staff && !s.card?.createdAt
            ? <Button size="sm" onClick={() => ctx.open({ t: 'make', key: s.key, k: 'card', gained: s.count })}>Create card</Button>
            : <Button size="sm" variant="outline" onClick={() => ctx.open({ t: 'card', key: s.key })}>Open card</Button>}
        </div>
      ))}
      {!list.filter(pick).length && <p className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground text-center">{cfg.start ? (list.length || query ? 'No cards here right now.' : 'No cards yet. Customers show here after their first stamp, or when you tap New card.') : 'The suki card has no start date yet. Set it in Rules.'}</p>}
    </section>
  </>);
}

function Rules({ ctx }: { ctx: SukiCtx }) {
  const [c, setC] = useState<SukiConfig>(ctx.cfg);
  const [per, setPer] = useState(String(gramsPerStamp(ctx.cfg, ctx.today)));
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<SukiConfig>) => setC(x => ({ ...x, ...p }));
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const ns = c.rewards.map(r => r.n);
    if (new Set(ns).size !== ns.length) { toast.error('Two rewards are on the same stamp number.'); return; }
    if (ns.some(n => !(n >= 1 && n <= 9))) { toast.error('Rewards go on stamps 1 to 9. Stamp 10 is the reseller rate.'); return; }
    const g = parseFloat(per);
    if (!(g > 0)) { toast.error('Type the grams for 1 stamp.'); return; }
    const grams = g === gramsPerStamp(c, ctx.today) ? c.grams : [...c.grams.filter(x => x.from < ctx.today), { from: ctx.today, g }];
    const next = { ...c, grams, rewards: [...c.rewards].sort((a, b) => a.n - b.n), idPrefix: c.idPrefix.trim().toUpperCase() || 'CR', months: Math.max(1, Math.round(c.months || 6)) };
    setBusy(true);
    if (await ctx.saveConfig(next)) { setC(next); toast.success('Suki rules saved'); }
    setBusy(false);
  };
  const box = 'rounded-lg border border-border bg-card p-4 space-y-3';
  const h = 'font-cinzel text-sm text-primary';
  const inp = 'mt-1 h-10 bg-background';
  return (
    <form onSubmit={save} className="space-y-4">
      <section className={box}>
        <h2 className={h}>Stamps</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div><Label htmlFor="ru-s">Start date</Label><Input id="ru-s" type="date" value={c.start} onChange={e => set({ start: e.target.value })} className={inp} />{c.start && <p className="mt-1 text-xs text-muted-foreground">Stamps count from {formatDate(c.start)}.</p>}</div>
          <div><Label htmlFor="ru-g">Grams for 1 stamp</Label><Input id="ru-g" type="number" min="0.5" step="0.5" value={per} onChange={e => setPer(e.target.value)} className={inp} /></div>
          <div><Label htmlFor="ru-p">Letters for the reseller ID</Label><Input id="ru-p" maxLength={5} value={c.idPrefix} onChange={e => set({ idPrefix: e.target.value })} className={inp} /></div>
          <div><Label htmlFor="ru-m">Remind after months without a purchase</Label><Input id="ru-m" type="number" min="1" max="24" value={c.months} onChange={e => set({ months: Number(e.target.value) })} className={inp} /></div>
        </div>
        <p className="text-xs text-muted-foreground">A new gram number counts from today. Older stamps stay.</p>
      </section>
      <section className={box}>
        <h2 className={h}>Rewards</h2>
        {c.rewards.map((r, i) => (
          <div key={i} className="grid grid-cols-[84px_minmax(0,1fr)_40px] gap-2 items-end">
            <div><Label htmlFor={`ru-n${i}`}>At stamp</Label><Input id={`ru-n${i}`} type="number" min="1" max="9" value={r.n || ''} onChange={e => set({ rewards: c.rewards.map((x, j) => (j === i ? { ...x, n: Number(e.target.value) } : x)) })} className={inp} /></div>
            <div><Label htmlFor={`ru-t${i}`}>Reward</Label><Input id={`ru-t${i}`} value={r.text} onChange={e => set({ rewards: c.rewards.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)) })} className={inp} /></div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove the reward at ${r.n} stamps`} onClick={() => set({ rewards: c.rewards.filter((_, j) => j !== i) })}><Trash2 /></Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="sm" onClick={() => set({ rewards: [...c.rewards, { n: [1, 2, 3, 4, 5, 6, 7, 8, 9].find(n => !c.rewards.some(r => r.n === n)) ?? 0, text: '' }] })}><Plus /> Add a reward</Button>
        <p className="text-xs text-muted-foreground">Stamp 10 is always the reseller rate.</p>
      </section>
      <section className={box}>
        <h2 className={h}>Reseller making charge (MC) per gram</h2>
        <div className="grid gap-3 grid-cols-2 sm:grid-cols-4">
          {(['18K', 'SP', 'EF', '24K'] as const).map(k => {
            const gold = k === '24K' ? ctx.gold24Today : ctx.goldToday;
            const mc = c.mc[k];
            return (
              <div key={k}>
                <Label htmlFor={`ru-c${k}`}>{k} MC, AED</Label>
                <Input id={`ru-c${k}`} type="number" min="0" step="0.5" value={mc ?? ''} onChange={e => set({ mc: { ...c.mc, [k]: e.target.value === '' && k === '24K' ? null : Number(e.target.value) } })} className={inp} />
                {gold > 0 && mc != null && <p className="mt-1 text-xs text-muted-foreground">{gold} + {mc} = <b className="text-primary">AED {r2(gold + mc)}</b></p>}
              </div>
            );
          })}
        </div>
        <p className="text-xs text-muted-foreground">Type the making charge only, not the gold rate. The app adds the newest gold rate by itself. SP and EF use the 18K rate, 24K items use the 24K rate. Leave 24K empty to type the price of 24K items by hand.</p>
      </section>
      <section className={box}>
        <h2 className={h}>WhatsApp messages</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {(Object.keys(MSG_LABEL) as MsgKey[]).map(k => <div key={k}><Label htmlFor={`ru-w${k}`}>{MSG_LABEL[k]}</Label><Textarea id={`ru-w${k}`} value={c.messages[k]} onChange={e => set({ messages: { ...c.messages, [k]: e.target.value } })} className="mt-1 min-h-32 text-sm bg-background" /></div>)}
        </div>
        <p className="text-xs text-muted-foreground">The app fills in the words inside {'{ }'}.</p>
      </section>
      <div className="sticky bottom-[var(--kt-nav-h,0px)] -mx-1 px-1 py-3 bg-background/95 border-t border-border"><Button type="submit" disabled={busy}>Save rules</Button></div>
    </form>
  );
}
