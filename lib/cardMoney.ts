import type { DatabaseRowType } from '@/types';
import { buildAccounts, type AccountBatch } from '@/lib/accountsLedger';

/** Money for one Dispatch card, in AED, read from the customer's Accounts ledger. */
export interface CardMoney {
  /** Items, shipping and charges of the parcel(s) the card's items belong to. */
  total: number;
  /** Paid by the customer (item payments and batch payments). */
  paid: number;
  /** Store credit (earlier parcels or cancelled items) used on it. */
  credit: number;
  /** Still to pay / to collect on delivery. */
  due: number;
  /** Paid above the total (not store credit yet). */
  overpaid: number;
  /** Item money Tabby paid (counted in paid; shipping not included). */
  tabby: number;
  /** Shipping of the parcel(s). */
  shipping: number;
  /** Only the shipping fee is left (Tabby paid the items): the courier collects the SF. */
  sfOnly: boolean;
  /** Collected by the courier on delivery (COD items). */
  cod: boolean;
  /** The parcel also holds items that sit on another card / box. */
  partial: boolean;
}

const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/**
 * Works out every customer's ledger once and returns a lookup for cards, so a
 * card shows the same total / paid / balance as Accounts and the invoice.
 */
export function cardMoneyLookup(records: DatabaseRowType[]): (items: DatabaseRowType[]) => CardMoney | null {
  const batchOf = new Map<number, AccountBatch>();
  for (const account of buildAccounts(records)) {
    for (const batch of account.batches) for (const r of batch.records) batchOf.set(r.id, batch);
  }
  return (items) => {
    const batches = [...new Set(items.map(r => batchOf.get(r.id)).filter((b): b is AccountBatch => !!b))];
    if (!batches.length) return null;
    const ids = new Set(items.map(r => r.id));
    const sum = (f: (b: AccountBatch) => number) => cents(batches.reduce((s, b) => s + f(b), 0));
    return {
      total: sum(b => b.charges),
      paid: sum(b => b.paid),
      credit: sum(b => b.creditUsed + b.cancelledCreditUsed),
      due: sum(b => b.due),
      overpaid: sum(b => b.overpaid),
      tabby: sum(b => b.tabbyAuto),
      shipping: sum(b => b.shipping),
      sfOnly: sum(b => b.tabbyAuto) > 0 && sum(b => b.due) > 0.005 && sum(b => b.due) <= sum(b => b.shipping) + 0.005,
      cod: items.some(r => /\bcod\b/i.test(r.modeOfPayment || '')),
      partial: batches.some(b => b.records.some(r => !ids.has(r.id))),
    };
  };
}
