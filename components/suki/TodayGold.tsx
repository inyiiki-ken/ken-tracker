"use client";

import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { saveRatesConfig } from '@/lib/api';
import { formatDate } from '@/lib/formatters';
import { getRatesForDate, lockRatesForDate, saveRatesForDate, serializeRatesConfig } from '@/lib/ratesStore';
import type { SukiCtx } from './SukiProvider';

/** Today's gold rate: asked fresh every day, because suki reseller prices come from it. Same rate as Admin's Daily Rates. */
export default function TodayGold({ ctx }: { ctx: SukiCtx }) {
  const { goldToday, today, can } = ctx;
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    const g = parseFloat(val);
    if (!(g > 0)) { toast.error('Type the gold rate first.'); return; }
    setBusy(true);
    saveRatesForDate(today, { ...getRatesForDate(today), goldRate: g });
    lockRatesForDate(today);
    try { await saveRatesConfig({ config: serializeRatesConfig() }); toast.success(`Gold rate for ${formatDate(today)}: AED ${g}`); setEdit(false); setVal(''); }
    catch (err) { toast.error(`Not saved to the sheet: ${err instanceof Error ? err.message : 'error'}`); }
    setBusy(false);
  };
  const ask = can.superAdmin && (edit || !goldToday);
  return (
    <form onSubmit={save} className={`rounded-lg border p-3 flex flex-wrap items-end gap-x-4 gap-y-2 text-sm ${goldToday ? 'border-border bg-card' : 'border-warning/50 bg-warning/10'}`}>
      {ask ? (<>
        <div><Label htmlFor="sk-gold">Gold rate today, {formatDate(today)}, AED per gram</Label><Input id="sk-gold" type="number" inputMode="decimal" step="0.01" min="0" value={val} onChange={e => setVal(e.target.value)} className="mt-1 h-10 w-40 bg-background !border-warning/70" style={{ borderColor: 'hsl(var(--warning) / 0.7)' }} /></div>
        <Button type="submit" disabled={busy}>Save</Button>
        {goldToday ? <Button type="button" variant="ghost" onClick={() => setEdit(false)}>Cancel</Button> : <p className="flex-1 basis-60 text-warning">Type it once each day. Suki reseller prices need it.</p>}
      </>) : (
        <p className="flex-1 leading-6">
          {goldToday
            ? <>Gold rate today <b className="text-primary">AED {goldToday}</b>. Suki reseller per gram: {(['18K', 'SP', 'EF'] as const).map(k => `${k} AED ${ctx.rateOn(k, today)}`).join(' · ')}</>
            : 'Today’s gold rate is not typed yet. Ask a super admin to type it, so suki reseller prices can be worked out.'}
          {can.superAdmin && <button type="button" className="ml-2 underline text-primary" onClick={() => { setVal(String(goldToday || '')); setEdit(true); }}>Change</button>}
        </p>
      )}
    </form>
  );
}
