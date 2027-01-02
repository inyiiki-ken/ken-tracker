import type { DatabaseRowType } from '@/types';
import { getAppConfig, isSaleStatus } from '@/lib/appConfig';
import { businessDay, calcGroupBalance, calcShippingFee, calcTotalPaid, customerKey, parseDateRobust, shippingFeeRow } from '@/lib/calculations';
import { fulfilmentStage } from '@/lib/fulfilment';
import { calcCCFee, calcItemPriceAED, netChargeAED } from '@/lib/calculations';
import { isBatchPayment, type ShipmentPayment } from '@/lib/shipmentPayments';

const normalize = (s?: string) => String(s || '').trim().replace(/\s+/g, ' ').toUpperCase();
const cents = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function isAccountsRelevant(r: DatabaseRowType): boolean {
  const stage = fulfilmentStage(r.status);
  if (stage === 'excluded') return false;
  return stage !== 'active' || isSaleStatus(r.status || '') || calcTotalPaid(r) !== 0
    || /reseller|layaway|payment|item hold/i.test(r.status || '')
    || getAppConfig().statusDeadlines.some(d => normalize(d.status) === normalize(r.status));
}

/** Reseller imports can retain the end buyer's ID. Only an explicitly billed
 * reseller name bridges those IDs; ordinary namesakes remain separate.
 * A payment recorded on items of the same name under two IDs also joins them:
 * staff took that money for all of them together. Without this, moving the last
 * "Reseller" item to a "For …" status split the customer in two and each half
 * showed the full payments and its own shipping fee. */
export function groupAccounts(records: DatabaseRowType[], payments: ShipmentPayment[] = knownPayments()): Map<string, DatabaseRowType[]> {
  const resellerNames = new Set(records.filter(r => /reseller/i.test(r.status || '')
    || /Reseller invoice \| Billed to /i.test(r.auditTrail || '')).map(r => normalize(r.minerName)).filter(Boolean));
  const groups = new Map<string, DatabaseRowType[]>();
  for (const r of records) {
    const name = normalize(r.minerName);
    const key = resellerNames.has(name) ? `reseller:${name}` : `customer:${customerKey(r)}`;
    const group = groups.get(key) || [];
    group.push(r);
    groups.set(key, group);
  }
  return joinByPayments(groups, payments);
}

function joinByPayments(groups: Map<string, DatabaseRowType[]>, payments: ShipmentPayment[]): Map<string, DatabaseRowType[]> {
  const active = payments.filter(p => !p.deletedAt)
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  if (!active.length) return groups;
  const keyOfRow = new Map<string, string>();
  for (const [key, rows] of groups) for (const r of rows) if (r.rowKey) keyOfRow.set(r.rowKey, key);
  const nameOf = (key: string) => normalize(groups.get(key)!.find(r => r.minerName?.trim())?.minerName);
  const joined = new Map<string, string>();
  const root = (key: string): string => { let k = key; while (joined.has(k)) k = joined.get(k)!; return k; };
  for (const p of active) {
    const keys = [...new Set(p.allocations.map(a => keyOfRow.get(a.rowKey)).filter((k): k is string => !!k))];
    if (groups.has(p.accountKey) && !keys.includes(p.accountKey)) keys.push(p.accountKey);
    for (let i = 0; i < keys.length; i++) for (let j = i + 1; j < keys.length; j++) {
      const a = root(keys[i]), b = root(keys[j]);
      const name = nameOf(keys[i]);
      if (a === b || !name || name !== nameOf(keys[j])) continue;
      // The account with more items keeps its key.
      const size = groups.get(b)!.length - groups.get(a)!.length || a.localeCompare(b);
      if (size > 0) joined.set(a, b); else joined.set(b, a);
    }
  }
  if (!joined.size) return groups;
  const out = new Map<string, DatabaseRowType[]>();
  for (const [key, rows] of groups) { const k = root(key); out.set(k, [...(out.get(k) || []), ...rows]); }
  return out;
}

/** The batch payments of each account. Every payment goes to exactly one
 * account, even when its items now sit under different customers. */
export function paymentsByAccount(groups: Map<string, DatabaseRowType[]>, payments: ShipmentPayment[] = knownBatchPayments): Map<string, ShipmentPayment[]> {
  const keyOfRow = new Map<string, string>();
  for (const [key, rows] of groups) for (const r of rows) if (r.rowKey) keyOfRow.set(r.rowKey, key);
  const out = new Map<string, ShipmentPayment[]>();
  for (const p of payments) {
    const counts = new Map<string, number>();
    for (const a of p.allocations) { const k = keyOfRow.get(a.rowKey); if (k) counts.set(k, (counts.get(k) || 0) + 1); }
    // Items gone from the sheet: the account the payment was made on, under its key now.
    const owner = counts.has(p.accountKey) || (!counts.size && groups.has(p.accountKey)) ? p.accountKey
      : counts.size ? [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
      : [...groups].find(([, rows]) => rows.some(r => `customer:${customerKey(r)}` === p.accountKey))?.[0];
    if (!owner) continue;
    out.set(owner, [...(out.get(owner) || []), owner === p.accountKey ? p : { ...p, accountKey: owner }]);
  }
  return out;
}

export interface AccountBatch {
  key: string;
  date?: string;
  pending: boolean;
  uncertain: boolean;
  records: DatabaseRowType[];
  charges: number;
  shipping: number;
  paid: number;
  creditUsed: number;
  /** Money paid on cancelled / returned items that this batch uses. */
  cancelledCreditUsed: number;
  creditAdded: number;
  calculatedCredit?: number;
  creditOverride?: number;
  due: number;
  /** Batch payments (money for the whole batch) placed on this batch, oldest first. */
  paymentLines: BatchPaymentLine[];
  /** Paid above the batch's charges by batch payments. Not store credit until staff move it. */
  overpaid: number;
  /** Every dated payment on this batch for the statement: batch payments plus
   * this batch's part of older shared payments, oldest first. */
  statementLines: BatchPaymentLine[];
  /** Paid in the items' own payment columns (downpayment, amount received,
   * layaway), which carry no date. */
  itemPaid: number;
  /** Item money Tabby pays once it approved the order (not shipping). Worked
   * out fresh each time, so it goes away if an item is cancelled or moved back. */
  tabbyAuto: number;
}

export interface BatchPaymentLine { id: string; date: string; method: string; reference: string; amountAED: number }

export interface CustomerAccount {
  key: string;
  name: string;
  records: DatabaseRowType[];
  excludedPayments: DatabaseRowType[];
  /** Paid on cancelled / returned items and not refunded: becomes credit. */
  cancelledCredit: number;
  batches: AccountBatch[];
  paid: number;
  charges: number;
  due: number;
  credit: number;
  /** Sum of the batches' overpaid amounts (not store credit yet). */
  overpaid: number;
  verification: boolean;
}

/** Marker saved in a cancelled row's Store Credit Override cell when its
 * payment was given back to the customer, so it no longer becomes credit. */
export const REFUNDED_MARK = 'REFUNDED';
export const isPaymentRefunded = (r: DatabaseRowType) => (r.storeCreditOverride || '').trim().toUpperCase() === REFUNDED_MARK;

export function creditOverridePrefix(accountKey: string, batchKey: string): string {
  return JSON.stringify([accountKey, batchKey]) + '|';
}

/** The row holding a batch's hand-set store credit, and its text prefix. An
 * account joined from several customer IDs also finds the credit saved under
 * any of those IDs. */
export function findCreditOverride(rows: DatabaseRowType[], accountKey: string, batchKey: string): { row: DatabaseRowType; prefix: string } | undefined {
  const keys = new Set([accountKey]);
  if (accountKey.startsWith('customer:')) for (const r of rows) keys.add(`customer:${customerKey(r)}`);
  for (const key of keys) {
    const prefix = creditOverridePrefix(key, batchKey);
    const row = rows.find(r => r.storeCreditOverride?.startsWith(prefix));
    if (row) return { row, prefix };
  }
  return undefined;
}

export function accountBatchIdentity(r: DatabaseRowType, timezoneOffsetMs?: number): { key: string; date?: string; pending: boolean; uncertain: boolean } {
  const stage = fulfilmentStage(r.status);
  const shipped = stage === 'dispatched' || stage === 'delivered';
  // Unshipped items split in two: the ones already moved to a "For …" status
  // (For International Shipment, For COD, For Pick Up…) are the next parcel and
  // can be paid in one go; the rest (hold, layaway, reseller…) wait apart.
  if (!shipped) return stage === 'pullout'
    ? { key: 'pending', pending: true, uncertain: false }
    : { key: 'pending:waiting', pending: true, uncertain: false };
  const date = r.dispatchDate || r.deliveredDate || undefined;
  if (r.shipmentId?.trim()) return { key: r.shipmentId.trim(), date, pending: false, uncertain: !r.dispatchDate };
  const day = businessDay(date, timezoneOffsetMs);
  // Legacy shipments share a business day, never a live-sale date.
  if (day) return { key: `legacy:${day}`, date, pending: false, uncertain: true };
  return { key: 'unknown-shipment', pending: false, uncertain: true };
}


// Batch payments loaded for this tenant (Accounts and the main screen set
// them), so every screen that builds an account places them the same way.
let knownBatchPayments: ShipmentPayment[] = [];
// Older payments shared per item: only used to list them with their dates on statements.
let knownSharedPayments: ShipmentPayment[] = [];
export function setKnownBatchPayments(payments: ShipmentPayment[] | null | undefined): void {
  const active = (payments || []).filter(p => !p.deletedAt);
  knownBatchPayments = active.filter(isBatchPayment);
  knownSharedPayments = active.filter(p => !isBatchPayment(p));
}
const knownPayments = () => [...knownBatchPayments, ...knownSharedPayments];
export function getKnownBatchPayments(): ShipmentPayment[] { return knownBatchPayments; }

const withoutBatchMoney = (r: DatabaseRowType): DatabaseRowType => (r.batchPaymentAED ? { ...r, batchPaymentAED: 0 } : r);

/** Shown on statements and Accounts for the money Tabby pays on dispatch. */
export const TABBY_AUTO_METHOD = 'Tabby (auto)';
export const isTabbyPayment = (mop?: string) => /\btabby\b/i.test(mop || '');
/** A Tabby order that Tabby approved: it left the waiting statuses ("Pending
 * for Tabby" and other active ones) for a "For …" status (For COD, For Pick Up…),
 * Dispatched or Delivered. Tabby pays its item price, so that counts as paid.
 * Shipping is not part of it. Moving it back or cancelling it undoes this. */
export const isTabbyCovered = (r: DatabaseRowType) => {
  const stage = fulfilmentStage(r.status);
  return (stage === 'pullout' || stage === 'dispatched' || stage === 'delivered') && isTabbyPayment(r.modeOfPayment);
};

/** What one item still needs before batch money: price, card fee and extra charges minus its own payments. */
function itemNeed(r: DatabaseRowType): number {
  return cents(Math.max(0, calcItemPriceAED(r) + calcCCFee(r) + netChargeAED(r) - calcTotalPaid(withoutBatchMoney(r))));
}

/**
 * Places each batch payment on the batch that holds its items now. A payment
 * belongs to the whole batch: cancelling an item lowers the batch total and
 * adding one raises it, the payment stays. When its items now sit in more than
 * one batch (part of the parcel shipped), the earliest batch is paid up to its
 * charges first and the rest stays with the items left behind. A payment whose
 * items were all cancelled goes to the unshipped batch, else the newest one.
 */
function placeBatchPayments(source: DatabaseRowType[], batches: { key: string; records: DatabaseRowType[]; need: number }[], accountKey: string, payments: ShipmentPayment[]): Map<string, BatchPaymentLine[]> {
  const placed = new Map<string, BatchPaymentLine[]>(batches.map(b => [b.key, []]));
  if (!batches.length) return placed;
  const ownKeys = new Set(source.map(r => r.rowKey).filter(Boolean) as string[]);
  const mine = payments.filter(p => p.accountKey === accountKey || p.allocations.some(a => ownKeys.has(a.rowKey)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  const batchOf = new Map<string, number>();
  batches.forEach((b, i) => b.records.forEach(r => { if (r.rowKey) batchOf.set(r.rowKey, i); }));
  const left = batches.map(b => b.need);
  for (const p of mine) {
    let targets = [...new Set(p.allocations.map(a => batchOf.get(a.rowKey)).filter((i): i is number => i !== undefined))].sort((a, b) => a - b);
    if (!targets.length) {
      const pending = batches.findIndex(b => b.key === p.batchKey);
      targets = [pending >= 0 ? pending : batches.length - 1];
    }
    let money = Math.round(p.amountAED * 100);
    targets.forEach((i, n) => {
      const last = n === targets.length - 1;
      const give = last ? money : Math.min(money, Math.max(0, Math.round(left[i] * 100)));
      if (give <= 0) return;
      money -= give;
      left[i] = cents(left[i] - give / 100);
      placed.get(batches[i].key)!.push({ id: p.id, date: p.date, method: p.method, reference: p.reference, amountAED: give / 100 });
    });
  }
  return placed;
}

/**
 * Gives every item its part of the batch payments, so screens that check one
 * item (Dispatch "paid", Admin, Invoicing) see the batch's money. Items are
 * filled in order; shipping and anything paid above the items sits on the
 * batch's first item. Worked out fresh each time, so it follows cancels and
 * added items. Rows are returned unchanged when there are no batch payments.
 */
export function applyBatchPayments(records: DatabaseRowType[], payments: ShipmentPayment[] = knownBatchPayments): DatabaseRowType[] {
  const active = payments.filter(p => isBatchPayment(p) && !p.deletedAt);
  if (!active.length && !records.some(isTabbyCovered)) return records.some(r => r.batchPaymentAED) ? records.map(withoutBatchMoney) : records;
  const amounts = new Map<number, number>();
  const groups = groupAccounts(records, [...active, ...knownSharedPayments]);
  const owned = paymentsByAccount(groups, active);
  for (const [key, rows] of groups) {
    const account = buildAccount(key, rows, owned.get(key) || []);
    for (const batch of account.batches) {
      if (!batch.records.length) continue;
      const need = new Map(batch.records.map(r => [r.id, Math.round(itemNeed(withoutBatchMoney(r)) * 100)]));
      // Tabby's automatic money goes to its own items first.
      let tabby = Math.round(batch.tabbyAuto * 100);
      for (const r of batch.records.filter(isTabbyCovered)) {
        const give = Math.min(tabby, need.get(r.id) || 0);
        if (give > 0) { amounts.set(r.id, give); need.set(r.id, (need.get(r.id) || 0) - give); tabby -= give; }
      }
      let money = Math.round(batch.paymentLines.reduce((s, l) => s + l.amountAED, 0) * 100);
      if (money <= 0) continue;
      for (const r of batch.records) {
        const give = Math.min(money, need.get(r.id) || 0);
        if (give > 0) { amounts.set(r.id, (amounts.get(r.id) || 0) + give); money -= give; }
      }
      const first = batch.records[0].id;
      if (money > 0) amounts.set(first, (amounts.get(first) || 0) + money);
    }
  }
  return records.map(r => {
    const value = (amounts.get(r.id) || 0) / 100;
    return value === (r.batchPaymentAED || 0) ? r : { ...r, batchPaymentAED: value };
  });
}

export function buildAccount(key: string, input: DatabaseRowType[], batchPayments: ShipmentPayment[] = knownBatchPayments): CustomerAccount {
  // Batch money is placed below from the payments themselves, never from item shares.
  const source = input.map(withoutBatchMoney);
  const records = source.some(isAccountsRelevant) ? source.filter(r => fulfilmentStage(r.status) !== 'excluded') : [];
  const groups = new Map<string, AccountBatch>();
  for (const r of records) {
    const identity = accountBatchIdentity(r);
    let group = groups.get(identity.key);
    if (!group) {
      group = { ...identity, records: [], charges: 0, shipping: 0, paid: 0, creditUsed: 0, cancelledCreditUsed: 0, creditAdded: 0, due: 0, paymentLines: [], overpaid: 0, statementLines: [], itemPaid: 0, tabbyAuto: 0 };
      groups.set(identity.key, group);
    }
    group.records.push(r);
    if (r.dispatchDate) { group.date = r.dispatchDate; group.uncertain = !r.shipmentId; }
  }
  const batches = [...groups.values()].sort((a, b) => Number(a.pending) - Number(b.pending)
    || (parseDateRobust(a.date)?.getTime() || 0) - (parseDateRobust(b.date)?.getTime() || 0)
    || a.key.localeCompare(b.key));

  // Accounts is a shipment ledger: every batch carries its own shipping fee.
  // Do not subtract cumulative account invoices here. Their legacy/live-date
  // grouping can let an earlier parcel's free-SF flag or promo suppress fees
  // on later parcels and incorrectly turn delivery payments into credit.
  // Keep existing regional rates and batch-local free/promo/pickup exceptions.
  // Unshipped items form one provisional next shipment, with its estimated fee.
  let totalCharges = 0;
  let credit = 0;
  // Money paid on cancelled / returned items stays with the customer as credit
  // (store credit only, no cash refund) unless staff marked it refunded. It
  // pays the oldest unpaid batch first, then later ones, then stays as credit.
  const excludedPayments = source.filter(r => fulfilmentStage(r.status) === 'excluded' && calcTotalPaid(r) !== 0);
  const cancelledCredit = cents(excludedPayments.filter(r => !isPaymentRefunded(r))
    .reduce((total, r) => total + Math.max(0, calcTotalPaid(r)), 0));
  let cancelledPool = cancelledCredit;
  // The ready parcel carries the estimated fee; items not ready yet add none
  // while it exists (they get their fee when they move to a "For …" status).
  const hasReady = batches.some(b => b.key === 'pending');
  for (const batch of batches) {
    const feeRow = shippingFeeRow(batch.records);
    batch.shipping = feeRow && !(batch.key === 'pending:waiting' && hasReady) ? calcShippingFee(feeRow) : 0;
    const unpaidWithoutShipping = batch.records.map(r => ({ ...r, shipmentPaymentAED: 0, batchPaymentAED: 0, freeSf: 'TRUE', downpayment: '', amountReceived: '',
      la1MonthPayment: '', la2MonthPayment: '', la3MonthPayment: '', la4MonthPayment: '' }));
    batch.charges = cents(calcGroupBalance(unpaidWithoutShipping) + batch.shipping);
    totalCharges = cents(totalCharges + batch.charges);
    batch.paid = cents(batch.records.reduce((total, r) => total + calcTotalPaid(r), 0));
    // Tabby orders are paid by Tabby once approved: what is left of their
    // item price counts as paid. Shipping stays as balance.
    batch.tabbyAuto = cents(batch.records.filter(isTabbyCovered).reduce((total, r) => total + itemNeed(r), 0));
  }
  const placed = placeBatchPayments(source, batches.map(b => ({ key: b.key, records: b.records, need: cents(b.charges - b.paid - b.tabbyAuto) })), key, batchPayments);
  for (const batch of batches) {
    batch.paymentLines = placed.get(batch.key) || [];
    const keys = new Set(batch.records.map(r => r.rowKey).filter(Boolean) as string[]);
    const shared = knownSharedPayments.map(p => ({ id: p.id, date: p.date, method: p.method, reference: p.reference,
      amountAED: cents(p.allocations.reduce((s, a) => s + (keys.has(a.rowKey) ? a.amountAED : 0), 0)) })).filter(l => l.amountAED > 0);
    const sharedTotal = cents(batch.records.reduce((s, r) => s + (Number(r.shipmentPaymentAED) || 0), 0));
    // Lines only when they add up to what the items carry (the payment list was loaded).
    const sharedLines = Math.abs(cents(shared.reduce((s, l) => s + l.amountAED, 0)) - sharedTotal) < 0.01 ? shared : [];
    batch.itemPaid = cents(batch.paid - sharedLines.reduce((s, l) => s + l.amountAED, 0));
    // A Tabby payment staff already entered on this batch is the same money:
    // the automatic amount only covers what it doesn't.
    const enteredTabby = cents(batch.paymentLines.filter(l => isTabbyPayment(l.method)).reduce((s, l) => s + l.amountAED, 0));
    batch.tabbyAuto = cents(Math.max(0, batch.tabbyAuto - enteredTabby));
    const tabbyLine: BatchPaymentLine[] = batch.tabbyAuto > 0 ? [{ id: `tabby-auto:${batch.key}`, date: businessDay(batch.date) || businessDay(batch.records.find(isTabbyCovered)?.deliveredDate) || businessDay(new Date().toISOString()),
      method: TABBY_AUTO_METHOD, reference: 'Items paid by Tabby. Shipping not included.', amountAED: batch.tabbyAuto }] : [];
    batch.statementLines = [...sharedLines, ...batch.paymentLines, ...tabbyLine].sort((a, b) => a.date.localeCompare(b.date));
    batch.paid = cents(batch.paid + batch.tabbyAuto);
    const batchMoney = cents(batch.paymentLines.reduce((s, l) => s + l.amountAED, 0));
    batch.paid = cents(batch.paid + batchMoney);
    if (batchMoney > 0) {
      // Batch payments: store credit from earlier batches is used first, then
      // the payments, so anything paid above the rest shows as overpaid.
      const beforePayments = cents(batch.charges - (batch.paid - batchMoney));
      batch.creditUsed = cents(Math.min(credit, Math.max(0, beforePayments)));
      const left = cents(beforePayments - batch.creditUsed - batchMoney);
      batch.cancelledCreditUsed = cents(Math.min(cancelledPool, Math.max(0, left)));
      cancelledPool = cents(cancelledPool - batch.cancelledCreditUsed);
      batch.due = cents(Math.max(0, left - batch.cancelledCreditUsed));
      batch.calculatedCredit = cents(Math.max(0, -left));
    } else {
      const remaining = cents(batch.charges - batch.paid);
      batch.cancelledCreditUsed = cents(Math.min(cancelledPool, Math.max(0, remaining)));
      cancelledPool = cents(cancelledPool - batch.cancelledCreditUsed);
      batch.creditUsed = cents(Math.min(credit, Math.max(0, remaining - batch.cancelledCreditUsed)));
      batch.due = cents(Math.max(0, remaining - batch.cancelledCreditUsed - batch.creditUsed));
      batch.calculatedCredit = cents(Math.max(0, -remaining));
    }
    const saved = findCreditOverride(batch.records, key, batch.key);
    const override = saved?.row.storeCreditOverride?.slice(saved.prefix.length);
    if (override && /^\d+$/.test(override) && Number(override) <= 100000000) batch.creditOverride = Number(override);
    // Money paid on the whole batch stays with it: above its charges it shows as
    // overpaid and only becomes store credit when staff move it (Edit store credit).
    batch.creditAdded = batch.creditOverride ?? (batchMoney > 0 ? 0 : batch.calculatedCredit);
    batch.overpaid = batchMoney > 0 ? cents(Math.max(0, batch.calculatedCredit - batch.creditAdded)) : 0;
    // Credit typed in by hand above what the payments give was usually staff
    // moving cancelled-item money themselves. Count that money once only.
    const manualExtra = cents(Math.max(0, batch.creditAdded - batch.calculatedCredit));
    cancelledPool = cents(cancelledPool - Math.min(cancelledPool, manualExtra));
    credit = cents(credit - batch.creditUsed + batch.creditAdded);
  }
  return {
    key, name: source.find(r => r.minerName?.trim())?.minerName?.trim() || 'Unknown customer', records, batches,
    excludedPayments, cancelledCredit,
    paid: cents(batches.reduce((s, b) => s + b.paid, 0) + cancelledCredit), charges: totalCharges,
    due: cents(batches.reduce((s, b) => s + b.due, 0)), credit: cents(credit + cancelledPool),
    overpaid: cents(batches.reduce((s, b) => s + b.overpaid, 0)),
    verification: records.some(r => /payment for verification/i.test(r.status || '')),
  };
}

/** Title of an unshipped batch. */
export function pendingBatchLabel(batch: Pick<AccountBatch, 'key'>): string {
  return batch.key === 'pending' ? 'Ready to ship / next shipment' : 'Not ready yet (unshipped)';
}

export function buildAccounts(records: DatabaseRowType[], batchPayments: ShipmentPayment[] = knownBatchPayments): CustomerAccount[] {
  const groups = groupAccounts(records, [...batchPayments, ...knownSharedPayments]);
  const owned = paymentsByAccount(groups, batchPayments);
  return [...groups].map(([key, rows]) => buildAccount(key, rows, owned.get(key) || []))
    .filter(a => a.records.length > 0 || a.excludedPayments.length > 0);
}
