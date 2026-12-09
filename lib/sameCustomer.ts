/**
 * SAME CUSTOMER, OTHER PAGES — on the Dispatch Board a customer who bought on
 * two pages / livers (e.g. MAI MAI under 3RD and under AMBIE) gets one card per
 * page. When one card's items are moved to another box (For International
 * Shipment, Dispatched…) the other card is easy to forget and its items get
 * left behind. These helpers find those items so the board can offer to move
 * them too, and show "Also under 3RD" on each card.
 *
 * The same customer = the same name key (case, spaces and punctuation ignored),
 * or a misspelling the Customer Memory has learnt for her. Per tenant: it only
 * ever looks at the records it is given.
 *
 * Plain module, no React.
 */

import type { DatabaseRowType } from '@/types';
import { customerKey } from '@/lib/customerId';
import type { CustomerMemory } from '@/lib/customerMemory';
import { orderBox, isStillWithAdmin, outsourceName, shipmentDay, type OrderBox } from '@/lib/fulfilment';
import { pageGroupOf } from '@/lib/formatters';

/** Boxes where items wait for their next step; only these are checked. Dispatched
 * items wait to be Delivered (one parcel = the same shipment day). */
const WAITING = new Set<OrderBox>(['outsource', 'intl', 'cod', 'pickup', 'reseller', 'dispatched']);

/** Turns a customer name into one key per person (aliases folded in). */
export function personKeyOf(memory?: CustomerMemory): (name?: string) => string {
  return (name?: string) => {
    const k = customerKey(name ?? '');
    if (!k) return '';
    return memory?.aliasTo.get(k) ?? k;
  };
}

/** The heading a card sits under in its box: the outsource in Outsource, otherwise the page. */
export function groupLabelOf(r: DatabaseRowType, box: OrderBox = orderBox(r)): string {
  return box === 'outsource' ? outsourceName(r) : pageGroupOf(r);
}

function isWalkIn(r: DatabaseRowType): boolean {
  const mos = (r.modeOfSale || '').toLowerCase().trim();
  return mos === 'in-store' || mos === 'walk-in' || mos === 'walk in';
}

/** Is the item on the board in a waiting box? */
export function waitingBox(r: DatabaseRowType): OrderBox | null {
  if (!String(r.status || '').trim() || isWalkIn(r) || isStillWithAdmin(r.status)) return null;
  const box = orderBox(r);
  return WAITING.has(box) ? box : null;
}

/**
 * The item's place on the board for this check: its box, and for Dispatched
 * also the day it shipped (another day = another parcel). null = not checked.
 */
export function slotOf(r: DatabaseRowType): string | null {
  // Still with Admin (Pending, Waiting for Downpayment…): same status = same step.
  if (String(r.status || '').trim() && !isWalkIn(r) && isStillWithAdmin(r.status)) return `admin:${String(r.status).trim().toLowerCase()}`;
  const box = waitingBox(r);
  if (!box) return null;
  return box === 'dispatched' ? `${box}@${shipmentDay(r)}` : box;
}

/** Would setting this status take the item out of its box into a real next box? */
export function movesOutOfBox(r: DatabaseRowType, newStatus: string): boolean {
  const from = slotOf(r);
  if (!from) return false;
  // Cancelling / returning is decided item by item, never for the whole customer.
  if (orderBox({ ...r, status: newStatus }) === 'cancelled') return false;
  const moved = { ...r, status: newStatus };
  if (isStillWithAdmin(newStatus)) return slotOf(moved) !== from;
  if (from.startsWith('admin:')) return true;
  return orderBox(moved) !== waitingBox(r);
}

export interface LeftBehind {
  /** Customer name as written on the left-behind items. */
  name: string;
  /** Where they still are: a box, or null while still with Admin. */
  box: OrderBox | null;
  /** Their current status when still with Admin. */
  status: string;
  /** Heading (page / outsource) → its items. */
  byGroup: { group: string; items: DatabaseRowType[] }[];
  items: DatabaseRowType[];
}

/**
 * Items of the same customers that stay behind in the old box when `moved`
 * get `newStatus`. Items in `moved` (and `alsoIgnore`, e.g. the rest of the
 * card being worked on) are not counted.
 */
export function findLeftBehind(
  all: DatabaseRowType[],
  moved: DatabaseRowType[],
  newStatus: string,
  keyOf: (name?: string) => string,
  alsoIgnore: Iterable<number> = [],
): LeftBehind[] {
  const skip = new Set<number>([...moved.map(r => r.id), ...alsoIgnore]);
  // customer key + box the moved items leave.
  const wanted = new Set<string>();
  for (const r of moved) {
    if (!movesOutOfBox(r, newStatus)) continue;
    const k = keyOf(r.minerName);
    if (k) wanted.add(`${k}\u0001${slotOf(r)}`);
  }
  if (wanted.size === 0) return [];
  const found = new Map<string, LeftBehind>();
  for (const r of all) {
    if (skip.has(r.id)) continue;
    const slot = slotOf(r);
    if (!slot) continue;
    const id = `${keyOf(r.minerName)}\u0001${slot}`;
    if (!wanted.has(id)) continue;
    const box = waitingBox(r);
    let lb = found.get(id);
    if (!lb) { lb = { name: (r.minerName || '').trim(), box, status: String(r.status || '').trim(), byGroup: [], items: [] }; found.set(id, lb); }
    lb.items.push(r);
    const g = box ? groupLabelOf(r, box) : pageGroupOf(r);
    let grp = lb.byGroup.find(x => x.group === g);
    if (!grp) { grp = { group: g, items: [] }; lb.byGroup.push(grp); }
    grp.items.push(r);
  }
  return [...found.values()];
}

/**
 * For each box slot (see slotOf): customer key → heading → item count. Used for the
 * "Also under 3RD · 4 items" chip on a card.
 */
export function customerGroupsBySlot(
  all: DatabaseRowType[],
  keyOf: (name?: string) => string,
): Map<string, Map<string, Map<string, number>>> {
  const out = new Map<string, Map<string, Map<string, number>>>();
  for (const r of all) {
    const box = waitingBox(r);
    const slot = slotOf(r);
    if (!slot) continue;
    const k = keyOf(r.minerName);
    if (!k) continue;
    if (!out.has(slot)) out.set(slot, new Map());
    const byCustomer = out.get(slot)!;
    if (!byCustomer.has(k)) byCustomer.set(k, new Map());
    const g = box ? groupLabelOf(r, box) : pageGroupOf(r);
    const m = byCustomer.get(k)!;
    m.set(g, (m.get(g) ?? 0) + 1);
  }
  return out;
}

/**
 * The same customer's items under OTHER pages that are still open (with Admin
 * or waiting in a box), for the "Also under 3RD · 4 items" chip on a card.
 * `onlyAdmin`: count only items still with Admin (the Admin tab's chip).
 */
export function otherPagesOf(
  all: DatabaseRowType[],
  card: DatabaseRowType[],
  keyOf: (name?: string) => string,
  onlyAdmin = false,
): { group: string; count: number }[] {
  const first = card[0];
  if (!first) return [];
  const k = keyOf(first.minerName);
  if (!k) return [];
  const mine = new Set(card.map(r => pageGroupOf(r)));
  const ids = new Set(card.map(r => r.id));
  const counts = new Map<string, number>();
  for (const r of all) {
    if (ids.has(r.id) || keyOf(r.minerName) !== k) continue;
    const slot = slotOf(r);
    if (!slot || (onlyAdmin && !slot.startsWith('admin:'))) continue;
    const g = pageGroupOf(r);
    if (mine.has(g)) continue;
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  return [...counts].map(([group, count]) => ({ group, count }));
}
