"use client";

import { useEffect, useState } from 'react';
import { Stamp } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import type { SukiState } from '@/lib/suki';
import { useSuki, type SukiCtx } from './SukiProvider';

/** Approve or decline the name a customer asked for on their card. */
export function NameAskButtons({ ctx, s }: { ctx: SukiCtx; s: SukiState }) {
  // Off for a moment when a request appears: a second tap meant for the one before must not answer this one.
  const [busy, setBusy] = useState(true);
  useEffect(() => { const t = setTimeout(() => setBusy(false), 800); return () => clearTimeout(t); }, []);
  const name = s.card?.ask?.name;
  if (!name || !ctx.can.admin) return null;
  const answer = async (ok: boolean) => {
    setBusy(true);
    const card = await ctx.change(s, { op: 'askedName', name, ok });
    if (card) toast.success(ok ? `The card now says ${name}.` : `Declined. The card still says ${card.nick || card.name}.`);
    else ctx.reload(); // Answered on another PC, or another name was asked: show what is true now.
    setBusy(false);
  };
  return (
    <div className="flex gap-2">
      <Button size="sm" disabled={busy} onClick={() => answer(true)}>Approve</Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => answer(false)}>Decline</Button>
    </div>
  );
}

/** In the top bar on every tab, until an admin answers: a customer asks for another name on their card. */
export default function SukiNameAsks() {
  const ctx = useSuki();
  if (!ctx?.can.admin) return null;
  const list = [...ctx.states.values()].filter(s => s.card?.ask).sort((a, b) => a.card!.ask!.at.localeCompare(b.card!.ask!.at));
  const s = list[0];
  if (!s) return null;
  return (
    <div id="suki-asks" role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-primary/40 bg-primary/15 px-3 py-2 text-sm">
      <Stamp className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      <p className="flex-1 basis-60 min-w-0 break-words">
        <button type="button" className="font-semibold text-primary underline-offset-2 hover:underline" onClick={() => ctx.open({ t: 'card', key: s.key })}>{s.name}</button>
        {' '}wants a new name on the suki card: <b>{s.card!.ask!.name}</b>
        {list.length > 1 && <span className="text-muted-foreground"> ({list.length - 1} more after this)</span>}
      </p>
      <NameAskButtons key={`${s.key}|${s.card!.ask!.name}`} ctx={ctx} s={s} />
    </div>
  );
}

/** Number on the Suki Cards tab. */
export function SukiAskCount() {
  const ctx = useSuki();
  const n = ctx?.can.admin ? [...ctx.states.values()].filter(s => s.card?.ask).length : 0;
  return n ? <span className="ml-1 inline-grid h-4 min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold leading-none tracking-normal text-destructive-foreground" aria-label={`${n} name ${n === 1 ? 'change' : 'changes'} to approve`}>{n}</span> : null;
}
