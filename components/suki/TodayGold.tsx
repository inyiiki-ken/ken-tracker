"use client";

import { useState } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { getRatesConfig, saveRatesConfig } from '@/lib/api';
import { formatDate } from '@/lib/formatters';
import { addGoldRate, applyRatesConfig, clock12, goldTimesFor, serializeRatesConfig, setGoldTimes } from '@/lib/ratesStore';
import type { SukiCtx } from './SukiProvider';

const text = (k18: number, k24: number) => `18K AED ${k18}${k24 ? ` · 24K AED ${k24}` : ''}`;

/** Today's gold rates. The rate moves during the day, so each one is kept with its time and the newest is used. Same rate as Admin's Daily Rates. */
export default function TodayGold({ ctx, counter }: { ctx: SukiCtx; /** At the counter a customer may see the screen: no reseller prices. */ counter?: boolean }) {
  const { goldToday, gold24Today, today, can } = ctx;
  const [edit, setEdit] = useState(false);
  const [k18, setK18] = useState('');
  const [k24, setK24] = useState('');
  const [busy, setBusy] = useState(false);
  const times = goldTimesFor(today);

  /** Another device may have typed a rate a moment ago: start from the sheet's rates, not from this screen's. */
  const store = async (change: () => void, done: string) => {
    setBusy(true);
    try {
      const { config } = await getRatesConfig({});
      if (config) applyRatesConfig(config);
      change();
      await saveRatesConfig({ config: serializeRatesConfig() });
      toast.success(done);
      setEdit(false);
    } catch (err) { toast.error(`Not saved to the sheet: ${err instanceof Error ? err.message : 'error'}`); }
    setBusy(false);
  };
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    const a = parseFloat(k18), b = parseFloat(k24) || 0;
    if (!(a > 0)) { toast.error('Type the 18K gold rate first.'); return; }
    if (b && b <= a) { toast.error('The 24K rate must be higher than the 18K rate. Check the two boxes.'); return; }
    void store(() => addGoldRate(today, a, b), `Gold rate now: ${text(a, b)}`);
  };
  const box = (id: string, label: string, val: string, set: (v: string) => void) => (
    <div><Label htmlFor={id}>{label}</Label><Input id={id} type="number" inputMode="decimal" step="0.01" min="0" value={val} onChange={e => set(e.target.value)} className="mt-1 h-10 w-32 bg-background" style={{ borderColor: 'hsl(var(--warning) / 0.7)' }} /></div>
  );
  const ask = can.superAdmin && (edit || !goldToday);
  const at = clock12(times.at(-1)?.[0] ?? '');
  return (
    <form onSubmit={save} className={`rounded-lg border p-3 space-y-2 text-sm ${goldToday ? 'border-border bg-card' : 'border-warning/50 bg-warning/10'}`}>
      {ask ? (<>
        <p className="font-semibold">Gold rate now, {formatDate(today)}, AED per gram</p>
        <div className="flex flex-wrap items-end gap-3">
          {box('sk-gold', '18K', k18, setK18)}
          {box('sk-gold24', '24K', k24, setK24)}
          <Button type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
          {goldToday > 0 && <Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button>}
        </div>
        <p className="text-xs text-muted-foreground">Type it again whenever the rate changes. Sales already saved keep their price. SP and EF use the 18K rate.</p>
      </>) : goldToday ? (<>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="flex-1 basis-60 leading-6">Gold rate now{at && ` (since ${at})`}: <b className="text-primary">{text(goldToday, gold24Today)}</b></p>
          {can.superAdmin && <Button type="button" size="sm" variant="outline" onClick={() => { setK18(String(goldToday)); setK24(gold24Today ? String(gold24Today) : ''); setEdit(true); }}>Rate changed</Button>}
        </div>
        {!counter && <p className="text-xs text-muted-foreground">Suki reseller per gram: {ctx.rateLine}</p>}
      </>) : <p>Today’s gold rate is not typed yet. Ask a super admin to type it, so suki reseller prices can be worked out.</p>}
      {times.length > 1 && (
        <ul aria-label="Earlier gold rates today" className="flex flex-wrap gap-2 text-xs text-muted-foreground">
          <li className="py-1">Earlier today:</li>
          {times.slice(0, -1).map((g, i) => (
            <li key={i} className="flex items-center gap-1 rounded-full border border-border pl-2.5 pr-1 py-0.5">
              {clock12(g[0]) || 'First'}, {text(g[1], g[2])}
              {can.superAdmin ? <button type="button" disabled={busy} aria-label={`Remove the ${clock12(g[0]) || 'first'} rate`} title="Typed by mistake? Remove it" className="p-1 hover:text-destructive" onClick={() => void store(() => setGoldTimes(today, goldTimesFor(today).filter(x => x.join() !== g.join())), 'Rate removed')}><X className="h-3 w-3" /></button> : <span className="pr-1" />}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}
