"use client";

import { useState } from 'react';
import { MessageCircle } from 'lucide-react';
import type { DatabaseRowType } from '@/types';
import { Button } from '@/components/ui/button';
import { isPerPiece } from '@/lib/calculations';
import { dayKey } from '@/lib/fulfilment';
import { metalOf } from '@/lib/metal';
import { calcStamps, calcText, hasCard, noStampReason, stampsText, sukiRate, sukiType, sumSukiGrams } from '@/lib/suki';
import { clock12 } from '@/lib/ratesStore';
import { useSuki } from './SukiProvider';

const chip = 'inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded-full border';

/** "4/10" next to a customer's name; opens the card. */
export function SukiBadge({ record, className = '' }: { record: Pick<DatabaseRowType, 'customerId' | 'minerName' | 'sukiCount'>; className?: string }) {
  const suki = useSuki();
  const s = suki?.stateOf(record);
  // A liver only has her own items, so her count comes with them from the server.
  const count = record.sukiCount ?? s?.count ?? 0;
  if (!suki || !s || s.reseller || (!count && !hasCard(s.card))) return null;
  const text = s.card?.unlock && suki.can.staff ? `Suki ${s.card.unlock.id}` : `Suki ${count}/10`;
  const cls = `${chip} bg-primary/15 text-primary border-primary/40 ${className}`;
  return suki.can.staff
    ? <button type="button" className={cls} title="Open suki card" onClick={e => { e.stopPropagation(); suki.open({ t: 'card', key: s.key }); }}>{text}</button>
    : <span className={cls}>{text}</span>;
}

/** On a For Pick Up card: what these items will give, before the customer pays. */
export function SukiPickupHint({ records }: { records: DatabaseRowType[] }) {
  const suki = useSuki();
  if (!suki || !records.length) return null;
  const s = suki.stateOf(records[0]);
  const why = noStampReason(records, s, suki.cfg, suki.today);
  const k = calcStamps(sumSukiGrams(records), s, suki.cfg, suki.today);
  const t = calcText(k);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs">
      <p className="flex-1 basis-56">
        <b className="text-primary">Suki card: </b>
        {why || <>{t.grams} = <b>{t.gain}</b>. {t.rest}</>}
      </p>
      {!why && !k.fills && s && (
        <Button size="sm" variant="outline" onClick={() => suki.open({ t: 'msg', key: s.key, k: 'hint', vars: { grams: k.total, gained: k.dayStamps ? stampsText(k.dayStamps) : 'no stamp yet', more: k.more, next: stampsText(k.dayStamps + 1) } })}>
          <MessageCircle /> Tell customer
        </Button>
      )}
    </div>
  );
}

/** Open gold orders of a suki reseller that don't have a suki reseller price of their day. */
export function SukiRateNotice({ records }: { records: DatabaseRowType[] }) {
  const suki = useSuki();
  const [pick, setPick] = useState('');
  const s = suki && records.length ? suki.stateOf(records[0]) : undefined;
  const u = s?.card?.unlock;
  if (!suki || !u) return null;
  const rows = records.filter(r => dayKey(r.dateOfLive) >= u.day && metalOf(r) === 'gold' && !isPerPiece(r) && Number(r.grams) > 0 && sukiType(r, suki.cfg) && (r.currency || 'AED') === 'AED');
  if (!rows.length) return <p className="text-xs rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-3">Suki reseller <b className="text-primary">{u.id}</b>. New gold orders get the reseller rate. These orders keep their price.</p>;
  const rates = (r: DatabaseRowType) => suki.ratesOn(r, dayKey(r.dateOfLive));
  // The gold rate moves during the day: a price from any rate of that day, or from the gold rate saved on the order, is right and stays.
  const own = (r: DatabaseRowType) => sukiRate(r, ['', Number(r.goldRate) || 0, Number(r.goldRate) || 0], suki.cfg);
  const right = (r: DatabaseRowType) => [own(r), ...rates(r).map(x => x.rate)].some(x => x > 0 && x === Number(r.clientRate));
  const open = rows.filter(r => !right(r));
  const missing = [...new Set(open.filter(r => !rates(r).length).map(r => `${dayKey(r.dateOfLive)} (${sukiType(r, suki.cfg) === '24K' ? '24K' : '18K'})`))];
  const wrong = open.filter(r => rates(r).length);
  const times = [...new Set(wrong.flatMap(r => rates(r).map(x => x.at)))].sort();
  const time = times.includes(pick) ? pick : times.at(-1) ?? '';
  // The rate of the chosen time; an order of a day without that time gets the last one before it.
  const rate = (r: DatabaseRowType) => (rates(r).filter(x => x.at <= time).at(-1) ?? rates(r)[0]).rate;
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-3">
      <p className="flex-1 basis-56">
        Suki reseller <b className="text-primary">{u.id}</b>.{' '}
        {wrong.length > 0 && `Reseller rate: ${wrong.map(r => `${r.itemDescription}, AED ${rate(r)} (now ${r.clientRate || 0})`).join('; ')}. `}
        {missing.length > 0 && `Type the gold rate for ${missing.join(', ')} in Daily Rates to get the reseller price.`}
        {!open.length && 'Reseller rate is on these orders.'}
      </p>
      {wrong.length > 0 && suki.can.staff && (<>
        {times.length > 1 && (
          <select aria-label="Gold rate of which time" value={time} onChange={e => setPick(e.target.value)} className="h-8 rounded-md border border-input bg-background px-2">
            {times.map(t => <option key={t} value={t}>{t ? `Gold rate of ${clock12(t)}` : 'First gold rate'}</option>)}
          </select>
        )}
        <Button size="sm" onClick={() => { for (const r of wrong) void suki.onUpdate(r.id, { clientRate: rate(r) }); }}>Use reseller rate</Button>
      </>)}
    </div>
  );
}
