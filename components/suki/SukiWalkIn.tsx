"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import type { DatabaseRowType } from '@/types';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { createRecord } from '@/lib/api';
import { buildAccounts } from '@/lib/accountsLedger';
import { calcItemCostAED, calcItemPriceAED, roundPrice } from '@/lib/calculations';
import { customerKey } from '@/lib/customerId';
import { normalizeMinerName } from '@/lib/formatters';
import { getOptions } from '@/lib/optionsConfig';
import { getMakingCharge, getPerPcRate } from '@/lib/pricingConfig';
import { getRatesForDate } from '@/lib/ratesStore';
import { calcStamps, calcText, moreText, noStampReason, r2, sumSukiGrams, waNumber, walkInsOf, type SukiState } from '@/lib/suki';
import type { SukiCtx } from './SukiProvider';
import TodayGold from './TodayGold';

const TYPES = {
  '18K': { category: 'Gold Normal', tog: '18K' },
  SP: { category: 'Special Price', tog: '18K' },
  EF: { category: 'Special Price EF', tog: '18K' },
  'Per piece': { category: 'Per PC', tog: '18K' },
  'Gold bar': { category: 'Gold Bar', tog: '24K' },
  Silver: { category: 'Silver Normal', tog: 'S-925' },
} as const;
type Type = keyof typeof TYPES;
interface Item { id: number; what: string; type: Type; grams: string; rate: string; auto?: boolean }

const select = 'mt-1 h-10 w-full rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring';
const aed = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
let seq = 1;
const blank = (): Item => ({ id: seq++, what: '', type: '18K', grams: '', rate: '' });

/**
 * Walk-in sale at the counter: saved as normal In-Store orders, already Picked Up.
 * `who`: a customer who wants to add more. Paid items join their paid walk-in of today.
 */
export default function SukiWalkIn({ ctx, who, onClose }: { ctx: SukiCtx; who?: SukiState; onClose: () => void }) {
  const { today } = ctx;
  const [name, setName] = useState(who?.name ?? '');
  const [phone, setPhone] = useState(who?.phone ?? '');
  const [items, setItems] = useState<Item[]>(() => [blank()]);
  const methods = useMemo(() => {
    const list = getOptions('modeOfPayment').filter(m => !/\bcod\b|pick|meet|international|pullout|layaway/i.test(m));
    return ['Cash', ...list.filter(m => !/^cash$/i.test(m))];
  }, []);
  const [method, setMethod] = useState('Cash');
  const [full, setFull] = useState(true);
  const [paid, setPaid] = useState('');
  const [busy, setBusy] = useState(false);
  // Saved rows still on their way back from the sheet.
  const [saved, setSaved] = useState<string[] | null>(null);
  // Items that reached the sheet before a save failed: trying again must not add them twice.
  const tried = useRef<{ stamp: string; ok: Set<number> }>({ stamp: '', ok: new Set() });

  const joined = useRef<DatabaseRowType[] | null>(null);

  const s = who && customerKey(name) === customerKey(who.name) ? ctx.states.get(who.key) : ctx.byName(name);
  // Today's earlier walk-in of this customer (never the items being saved right now).
  const last = useMemo(() => {
    const mine = walkInsOf(ctx.records, s, today).filter(r => !tried.current.stamp || !r.rowKey?.startsWith(`R-W${tried.current.stamp}-`));
    const id = mine.at(-1)?.shipmentId;
    return id ? mine.filter(r => r.shipmentId === id) : [];
  }, [ctx.records, s, today]);
  // Only when both are paid: an open balance must not hold back stamps already given.
  const join = last.length > 0 && full && !last.some(r => s?.unpaidIds.includes(r.id)) ? last : null;
  const suki = s?.card?.unlock;
  // A suki reseller's price fills in by itself; anything typed by hand wins.
  useEffect(() => {
    setItems(list => list.map(i => {
      const rate = suki && i.type !== 'Per piece' ? ctx.rateOn(TYPES[i.type], today) : 0;
      if (rate) return !i.rate || i.auto ? { ...i, rate: String(rate), auto: true } : i;
      return i.auto ? { ...i, rate: '', auto: false } : i;
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [suki?.id, ctx.goldToday, ctx.gold24Today, ctx.cfg, items.map(i => i.type).join()]);
  useEffect(() => { if (s?.phone && !phone) setPhone(s.phone); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [s?.key]);

  const patch = (id: number, p: Partial<Item>) => setItems(l => l.map(i => (i.id === id ? { ...i, ...p } : i)));

  const rows: DatabaseRowType[] = useMemo(() => {
    const now = new Date().toISOString();
    return items.map((i, n) => {
      const t = TYPES[i.type];
      const gold = i.type !== 'Silver' && i.type !== 'Per piece';
      const rates = getRatesForDate(today);
      const goldRate = gold ? (t.tog === '24K' ? ctx.gold24Today : ctx.goldToday || rates.goldRate) || undefined : undefined;
      const mc = gold && i.type !== 'Gold bar' ? getMakingCharge(t.category) : undefined;
      const what = (i.what.trim() || `${i.type === 'Per piece' ? 'Item' : i.type}${/bar/i.test(i.type) ? '' : i.type === 'Per piece' ? '' : ' item'}`).toUpperCase();
      return {
        id: -1 - n,
        minerName: last[0]?.minerName || normalizeMinerName(name) || 'WALK-IN',
        itemDescription: i.type === 'Gold bar' && !/\bbar/i.test(what) ? `GOLD BAR ${what}` : what,
        category: t.category, tog: t.tog,
        grams: parseFloat(i.grams) || undefined,
        clientRate: parseFloat(i.rate) || undefined,
        goldRate, mc: mc as never,
        supplierRate: (i.type === 'Per piece' ? getPerPcRate(t.tog) : goldRate ? goldRate + (Number(mc) || 0) : undefined) as never,
        currency: 'AED', modeOfPayment: method, modeOfSale: 'In-Store', page: 'Walk-in',
        locationOfMiner: 'Local', clientNumber: phone.trim() || undefined, customerId: s?.key.startsWith('CUST') ? s.key : undefined,
        status: 'Picked Up', dateOfLive: today, deliveredDate: now, shipmentId: join?.[0].shipmentId || `shipment:${now}`,
      } as DatabaseRowType;
    });
  }, [items, name, phone, method, today, ctx.goldToday, ctx.gold24Today, s?.key, last, join]);

  // Same total as Accounts and the invoice (card fee included).
  // Joined to an earlier walk-in: what the new items add to it.
  const total = useMemo(() => {
    const charges = (list: DatabaseRowType[]) => buildAccounts(list).reduce((t, a) => t + a.charges, 0);
    return r2(join ? charges([...join, ...rows]) - charges(join) : charges(rows));
  }, [rows, join]);
  const plain = r2(rows.reduce((t, r) => t + calcItemPriceAED(r), 0));
  const paidNow = full ? total : r2(parseFloat(paid) || 0);
  const grams = sumSukiGrams(rows);
  const why = noStampReason(rows, s, ctx.cfg, today);
  const k = calcStamps(grams, s, ctx.cfg, today);
  const tx = calcText(k);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (phone.trim() && !waNumber(phone)) { toast.error('Check the mobile number. Use 05X or the country code.'); return; }
    if (rows.some(r => !calcItemPriceAED(r))) { toast.error('Every item needs grams and a rate, or a price.'); return; }
    if (!full && paidNow > total) { toast.error('The amount paid is more than the total.'); return; }
    setBusy(true);
    joined.current = join;
    const t = tried.current;
    t.stamp ||= Date.now().toString(36).toUpperCase();
    const keys = items.map(i => `R-W${t.stamp}-${i.id}`);
    // Money goes on the items, item by item; the card fee and any rest on the last one.
    let left = /tabby/i.test(method) && full ? 0 : paidNow;
    try {
      for (let i = 0; i < rows.length; i++) {
        const { id: _id, ...r } = rows[i]; void _id;
        const price = calcItemPriceAED(rows[i]);
        const part = i === rows.length - 1 ? left : Math.min(left, price);
        left = r2(left - part);
        if (t.ok.has(items[i].id)) continue;
        await createRecord({ fields: { ...r, rowKey: keys[i], amountReceived: part ? String(r2(part)) : undefined, remittanceStatus: full ? 'Cleared' : 'Pending Payment', reviewChasing: 'Pending', profit: (price - calcItemCostAED(rows[i])).toFixed(2) } as Partial<DatabaseRowType> });
        t.ok.add(items[i].id);
      }
      await ctx.onRefresh();
      setSaved(keys);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'The walk-in was not saved. Try again.');
      setBusy(false);
    }
  };
  // The saved items came back from the sheet: number the invoice, then show the card or the invoice.
  const done = useRef(false);
  useEffect(() => {
    if (!saved || done.current) return;
    const got = ctx.records.filter(r => r.rowKey && saved.includes(r.rowKey));
    if (got.length < saved.length) return;
    done.current = true;
    void (async () => {
      // A joined walk-in without a number yet gets the new one too.
      const number = joined.current?.[0].invoiceNumber;
      await ctx.numberInvoice(number ? got : [...(joined.current ?? []), ...got], number).catch(() => toast.error('Saved, but the invoice number was not made. Tap Gen in Admin.'));
      toast.success('Walk-in saved');
      onClose();
      ctx.afterTaken(got.map(r => r.id), { invoice: true });
    })();
  }, [saved, ctx, onClose]);

  return (
    <Dialog open onOpenChange={o => { if (!o && !busy) onClose(); }}>
      <DialogContent className="max-w-2xl w-[calc(100vw-1.5rem)] rounded-lg bg-card border-border max-h-[92dvh] p-4 sm:p-6" aria-describedby={undefined}>
        <DialogHeader><DialogTitle className="font-cinzel text-primary text-left">{who ? `Add more for ${who.name}` : 'New walk-in'}</DialogTitle></DialogHeader>
        <TodayGold ctx={ctx} counter />
        <form onSubmit={save} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <Label htmlFor="wk-name">Customer name</Label>
              <Input id="wk-name" required list="wk-names" autoComplete="off" value={name} onChange={e => setName(e.target.value)} className="mt-1 h-10 bg-background" />
              <datalist id="wk-names">{[...ctx.states.values()].map(x => <option key={x.key} value={x.name} />)}</datalist>
              {s && <p className="text-xs text-muted-foreground mt-1">Existing customer{s.reseller ? ', reseller' : suki ? <>, suki reseller <b className="text-primary">{suki.id}</b></> : `, ${s.count}/10 stamps`}.</p>}
            </div>
            <div><Label htmlFor="wk-tel">Mobile number</Label><Input id="wk-tel" type="tel" autoComplete="off" placeholder="05X XXX XXXX" value={phone} onChange={e => setPhone(e.target.value)} className="mt-1 h-10 bg-background" /></div>
          </div>
          {s && last.length > 0 && (
            <div id="wk-today" className="rounded-lg border border-primary/30 bg-primary/10 p-3 text-sm space-y-1">
              <p className="font-semibold">Already bought today{last[0].invoiceNumber ? `, invoice ${last[0].invoiceNumber}` : ''}</p>
              <ul>{last.map(r => <li key={r.id} className="flex justify-between gap-3"><span>{r.itemDescription}{Number(r.grams) ? `, ${Number(r.grams)} g` : ''}</span><span className="shrink-0">{aed(calcItemPriceAED(r))}</span></li>)}</ul>
              {moreText(s, ctx.cfg, today) && <p className="text-primary">{moreText(s, ctx.cfg, today)}</p>}
              <p className="text-xs text-muted-foreground">{join ? 'Type only the new items. They go on the same invoice.' : 'Type only the new items. They get their own invoice, because not everything is fully paid.'}</p>
            </div>
          )}
          <div className="space-y-3">
            {items.map((i, n) => {
              const pc = i.type === 'Per piece';
              return (
                <fieldset key={i.id} className="rounded-lg border border-border p-3">
                  <legend className="px-1 text-xs text-muted-foreground">Item {n + 1}</legend>
                  <div className="flex gap-2 items-end">
                    <div className="flex-1"><Label htmlFor={`wk-d${i.id}`}>Description</Label><Input id={`wk-d${i.id}`} value={i.what} placeholder="18K gold necklace" onChange={e => patch(i.id, { what: e.target.value })} className="mt-1 h-10 bg-background" /></div>
                    {items.length > 1 && <Button type="button" variant="ghost" size="icon" aria-label={`Remove item ${n + 1}`} onClick={() => setItems(l => l.filter(x => x.id !== i.id))}><X /></Button>}
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3">
                    <div><Label htmlFor={`wk-t${i.id}`}>Type</Label><select id={`wk-t${i.id}`} value={i.type} onChange={e => patch(i.id, { type: e.target.value as Type })} className={select}>{Object.keys(TYPES).map(t => <option key={t}>{t}</option>)}</select></div>
                    <div><Label htmlFor={`wk-g${i.id}`}>Grams</Label><Input id={`wk-g${i.id}`} type="number" inputMode="decimal" min="0" step="0.01" value={i.grams} onChange={e => patch(i.id, { grams: e.target.value })} className="mt-1 h-10 bg-background" /></div>
                    <div><Label htmlFor={`wk-r${i.id}`}>{pc ? 'Price, AED' : 'Rate per gram'}</Label><Input id={`wk-r${i.id}`} type="number" inputMode="decimal" min="0" step="0.01" value={i.rate} onChange={e => patch(i.id, { rate: e.target.value, auto: false })} className="mt-1 h-10 bg-background" /></div>
                    <div><span className="text-sm font-medium leading-none">Amount</span><p id={`wk-a${i.id}`} className="mt-1 h-10 flex items-center font-semibold text-primary">{aed(calcItemPriceAED(rows[n]) || 0)}</p></div>
                  </div>
                  {i.auto && <p className="text-xs text-muted-foreground mt-2">Suki reseller rate: {i.type === 'Gold bar' ? `24K gold ${ctx.gold24Today}` : `18K gold ${ctx.goldToday}`} + making charge.</p>}
                </fieldset>
              );
            })}
            <Button type="button" variant="outline" size="sm" onClick={() => setItems(l => [...l, blank()])}><Plus /> Add another item</Button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 items-end">
            <div><Label htmlFor="wk-m">Payment</Label><select id="wk-m" value={method} onChange={e => setMethod(e.target.value)} className={select}>{methods.map(m => <option key={m}>{m}</option>)}</select></div>
            <label className="flex items-center gap-2 text-sm h-10"><Checkbox id="wk-full" checked={full} onCheckedChange={v => setFull(v === true)} /> Fully paid</label>
            {!full && <div><Label htmlFor="wk-p">Amount paid now, AED</Label><Input id="wk-p" type="number" inputMode="decimal" min="0" step="0.01" value={paid} onChange={e => setPaid(e.target.value)} className="mt-1 h-10 bg-background" /></div>}
          </div>
          <div className="rounded-lg bg-muted/50 border border-border p-3 text-sm space-y-1" aria-live="polite">
            {total !== roundPrice(plain) && <p className="flex justify-between"><span>{method} fee</span><span>{aed(r2(total - plain))}</span></p>}
            <p className="flex justify-between text-base"><span>Total</span><b className="text-primary">{aed(total)}</b></p>
            {!full && <p className="flex justify-between"><span>Balance</span><span>{aed(r2(total - paidNow))}</span></p>}
            <p id="wk-hint">{!grams && !items.some(i => i.grams) ? <span className="text-muted-foreground">Type the grams to see the stamps.</span>
              : why ? <span className="text-muted-foreground">{why}</span>
                : <>{tx.grams} = <b className="text-primary">{tx.gain}</b>. {tx.rest}{!full && ' Stamps wait until it is fully paid.'}</>}</p>
          </div>
          <div className="flex gap-2"><Button type="submit" disabled={busy}>{busy ? 'Saving…' : who ? 'Save new items' : 'Save walk-in'}</Button><Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button></div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
