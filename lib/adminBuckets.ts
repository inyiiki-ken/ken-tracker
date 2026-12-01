/**
 * Which Admin pipeline section an item sits in. Shared by the Admin tab and
 * its customer cards so both group items the same way.
 */

import type { DatabaseRowType } from '@/types';
import { dayKey } from '@/lib/fulfilment';

// Statuses that all belong to the "waiting for the payment to be secured" phase,
// grouped under one section so the admin sees them together.
export const WFDP_GROUP = ['Waiting for Downpayment', 'Pending for Tamara', 'Pending for Tabby'];
const WFDP_LOWER = WFDP_GROUP.map(s => s.toLowerCase());

export type AdminBucket = 'mined' | 'wfdp' | 'verif' | 'review' | 'hold';

/**
 * Which Admin section an item belongs in, or null when it isn't Admin's any
 * more. Statuses are compared without case or extra spaces, because they are
 * often typed straight into the sheet; a blank status is Waiting for Details.
 */
export function adminBucket(r: DatabaseRowType, reviewHidden: boolean): AdminBucket | null {
  const s = String(r.status || '').trim().replace(/\s+/g, ' ').toLowerCase();
  if (!s || s === 'pending' || s === 'waiting for details') return 'mined';
  if (WFDP_LOWER.includes(s)) return 'wfdp';
  if (s === 'payment for verification') return 'verif';
  if (s === 'paid/dp but item hold') return 'hold';
  if (s === 'delivered') {
    if (reviewHidden) return null;
    return r.reviewChasing === 'Skipped' || r.reviewChasing === 'Completed' ? null : 'review';
  }
  return null;
}

/** The page an item is listed under ("Page A" and "page a " are one page). */
export function adminPageName(r: DatabaseRowType): string {
  return String(r.page || '').trim().replace(/\s+/g, ' ') || 'Other';
}

export const UNKNOWN_DATE = 'Unknown Date';

/** day → customer → items, newest day first. Same day typed two ways is one group. */
export function groupByDay(items: DatabaseRowType[]): Map<string, Map<string, DatabaseRowType[]>> {
  const byDate = new Map<string, Map<string, DatabaseRowType[]>>();
  for (const r of items) {
    const date = dayKey(r.dateOfLive) || (r.dateOfLive ? String(r.dateOfLive).trim() : UNKNOWN_DATE);
    const miner = r.minerName?.trim() || 'Unknown Client';
    if (!byDate.has(date)) byDate.set(date, new Map());
    const byMiner = byDate.get(date)!;
    if (!byMiner.has(miner)) byMiner.set(miner, []);
    byMiner.get(miner)!.push(r);
  }
  const dated = (k: string) => /^\d{4}-\d{2}-\d{2}$/.test(k);
  return new Map([...byDate.entries()].sort((a, b) => {
    if (dated(a[0]) !== dated(b[0])) return dated(a[0]) ? -1 : 1;
    return b[0].localeCompare(a[0]);
  }));
}
