"use client";

/**
 * "Don't leave the same customer's items behind" — one check for every place a
 * status is set (Dispatch, Admin, Accounts, Reminders).
 *
 * A customer who bought on two pages / livers (MAI MAI under 3RD and AMBIE)
 * has one card per page. Before a status change is saved, this asks whether
 * the same customer's items under the other pages, at the same step (same box;
 * Dispatched: same shipment day; Admin: same status), should go too, ticked by
 * default. Saving them in the same go gives them the same dates and parcel.
 */

import { useCallback, useRef, useState } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import type { DatabaseRowType } from '@/types';
import { formatDate } from '@/lib/formatters';
import { gramsLabel } from '@/lib/calculations';
import { boxLabel } from '@/lib/fulfilment';
import { findLeftBehind, personKeyOf, slotOf, type LeftBehind } from '@/lib/sameCustomer';

type Ask = {
  status: string;
  list: LeftBehind[];
  picked: Set<number>;
  resolve: (extra: DatabaseRowType[] | null) => void;
};

/** Before saving `moving` with `status`: resolves the extra items to save too
 * ([] = none), or null when the person closed the question (save nothing). */
export type ConfirmSameCustomer = (moving: DatabaseRowType[], status: string, ignoreIds?: Iterable<number>) => Promise<DatabaseRowType[] | null>;

const nameKey = personKeyOf(undefined);

export function useSameCustomerCheck(all: DatabaseRowType[], keyOf: (name?: string) => string = nameKey) {
  const [ask, setAsk] = useState<Ask | null>(null);
  // Answered "only these": not asked again for that customer / step / status.
  const declined = useRef<Set<string>>(new Set());
  const allRef = useRef(all);
  allRef.current = all;
  const keyRef = useRef(keyOf);
  keyRef.current = keyOf;
  const askKey = (lb: LeftBehind, status: string) => `${keyRef.current(lb.name)}|${slotOf(lb.items[0])}|${status}`;

  const confirm: ConfirmSameCustomer = useCallback((moving, status, ignoreIds = []) => new Promise(resolve => {
    const list = findLeftBehind(allRef.current, moving, status, keyRef.current, ignoreIds)
      .filter(lb => !declined.current.has(askKey(lb, status)));
    if (!list.length) { resolve([]); return; }
    setAsk({ status, list, picked: new Set(list.map((_, i) => i)), resolve });
  }), []);

  const finish = (answer: 'move' | 'only' | 'cancel') => {
    if (!ask) return;
    const chosen = answer === 'move' ? ask.list.filter((_, i) => ask.picked.has(i)) : [];
    if (answer !== 'cancel') for (const lb of ask.list) if (!chosen.includes(lb)) declined.current.add(askKey(lb, ask.status));
    setAsk(null);
    ask.resolve(answer === 'cancel' ? null : chosen.flatMap(lb => lb.items));
  };

  const n = ask ? ask.list.filter((_, i) => ask.picked.has(i)).reduce((t, lb) => t + lb.items.length, 0) : 0;
  const where = (lb: LeftBehind) => (lb.box ? boxLabel(lb.box) : lb.status);
  const dialog = (
    <Dialog open={!!ask} onOpenChange={o => { if (!o) finish('cancel'); }}>
      <DialogContent className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4 text-attention shrink-0" />
            {ask && ask.list.length === 1
              ? `${ask.list[0].name} also has items under ${ask.list[0].byGroup.map(g => g.group).join(', ')}`
              : 'These customers have items under other pages'}
          </DialogTitle>
        </DialogHeader>
        {ask && (
          <div className="space-y-2 min-w-0">
            <p className="text-xs text-muted-foreground">
              Set them to <span className="font-semibold text-foreground">{ask.status}</span> too, so none are left behind?
            </p>
            {ask.list.map((lb, i) => (
              <label key={i} className="flex min-w-0 items-start gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 cursor-pointer">
                <Checkbox className="mt-0.5" checked={ask.picked.has(i)}
                  onCheckedChange={v => setAsk(a => {
                    if (!a) return a;
                    const picked = new Set(a.picked);
                    if (v === true) picked.add(i); else picked.delete(i);
                    return { ...a, picked };
                  })} />
                <div className="min-w-0 flex-1">
                  {lb.byGroup.map(g => (
                    <div key={g.group} className="mb-1 last:mb-0">
                      <p className="text-xs font-semibold">
                        <span className="font-cinzel text-primary">{lb.name}</span> · {g.items.length} item{g.items.length !== 1 ? 's' : ''} under <span className="uppercase">{g.group}</span>
                        <span className="font-normal text-muted-foreground"> · now {where(lb)}</span>
                      </p>
                      <ul className="text-[11px] text-muted-foreground">
                        {g.items.slice(0, 6).map(r => (
                          <li key={r.id} className="truncate">
                            {[r.orderId, r.itemDescription, gramsLabel(r), r.dateOfLive ? `ordered ${formatDate(r.dateOfLive)}` : ''].filter(Boolean).join(' · ')}
                          </li>
                        ))}
                        {g.items.length > 6 && <li>+{g.items.length - 6} more</li>}
                      </ul>
                    </div>
                  ))}
                </div>
              </label>
            ))}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <Button variant="ghost" size="sm" onClick={() => finish('cancel')}>Cancel</Button>
              <Button variant="outline" size="sm" onClick={() => finish('only')}>No, only these</Button>
              <Button size="sm" disabled={n === 0} onClick={() => finish('move')}>
                Yes, move {n} more
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );

  return { confirm, dialog };
}
