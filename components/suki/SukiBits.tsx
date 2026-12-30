"use client";

import { MessageCircle } from 'lucide-react';
import type { DatabaseRowType } from '@/types';
import { Button } from '@/components/ui/button';
import { karatOf } from '@/lib/resellers';
import { isPerPiece } from '@/lib/calculations';
import { dayKey } from '@/lib/fulfilment';
import { metalOf } from '@/lib/metal';
import { calcStamps, calcText, hasCard, noStampReason, stampsText, sumSukiGrams } from '@/lib/suki';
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
        <Button size="sm" variant="outline" onClick={() => suki.open({ t: 'msg', key: s.key, k: 'hint', vars: { grams: k.total, gained: t.gain, more: k.more, next: k.before ? '1 more stamp' : stampsText(k.dayStamps + 1) } })}>
          <MessageCircle /> Tell customer
        </Button>
      )}
    </div>
  );
}

/** Open gold orders of a suki reseller that don't have the suki reseller price of their day. */
export function SukiRateNotice({ records }: { records: DatabaseRowType[] }) {
  const suki = useSuki();
  const s = suki && records.length ? suki.stateOf(records[0]) : undefined;
  const u = s?.card?.unlock;
  if (!suki || !u) return null;
  const rows = records.filter(r => dayKey(r.dateOfLive) >= u.day && metalOf(r) === 'gold' && !isPerPiece(r) && Number(r.grams) > 0 && karatOf(r.category ?? '') && (r.currency || 'AED') === 'AED');
  if (!rows.length) return <p className="text-xs rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-3">Suki reseller <b className="text-primary">{u.id}</b>. New gold orders get the reseller rate. These orders are from before, so they keep their price.</p>;
  const rate = (r: DatabaseRowType) => suki.rateOn(r.category ?? '', dayKey(r.dateOfLive));
  const missing = [...new Set(rows.filter(r => !rate(r)).map(r => dayKey(r.dateOfLive)))];
  const wrong = rows.filter(r => rate(r) && rate(r) !== Number(r.clientRate));
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 mb-3">
      <p className="flex-1 basis-56">
        Suki reseller <b className="text-primary">{u.id}</b>.{' '}
        {missing.length ? `Type the gold rate for ${missing.join(', ')} in Daily Rates to get the reseller price.`
          : wrong.length ? `Reseller rate: ${wrong.map(r => `${r.itemDescription}, AED ${rate(r)} (now ${r.clientRate || 0})`).join('; ')}.`
            : 'Reseller rate is on these orders.'}
      </p>
      {wrong.length > 0 && suki.can.staff && <Button size="sm" onClick={() => { for (const r of wrong) void suki.onUpdate(r.id, { clientRate: rate(r) }); }}>Use reseller rate</Button>}
    </div>
  );
}
