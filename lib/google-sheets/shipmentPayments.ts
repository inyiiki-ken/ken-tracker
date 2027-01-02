"use server";

import { requireRole } from './authz';
import { readConfigStrict } from './config-store';
import { getAppTab } from './appTabs';
import { readDatabase, newRowKey, writeRowsByCells, ensureOptionalColumns, auditHeader } from './recordStore';
import { databaseRecordToRow } from './row-mapper';
import { DATABASE_HEADERS } from './sheet-config';
import { invalidateActiveRows } from './tenant-context';
import { createHash } from 'crypto';
import { readShipmentPayments, PAYMENT_HEADERS, PAYMENT_TAB } from './shipmentPaymentStore';
import { groupAccounts, accountBatchIdentity, creditOverridePrefix, findCreditOverride, REFUNDED_MARK } from '@/lib/accountsLedger';
import { fulfilmentStage } from '@/lib/fulfilment';
import { allocatePayment, paymentFingerprint, type ShipmentPayment, type ShipmentPaymentInput, type ShipmentPaymentUpdateInput } from '@/lib/shipmentPayments';
import type { DatabaseRowType } from '@/types';

const ROLES = ['super_admin', 'admin', 'accounts'];
let chain: Promise<unknown> = Promise.resolve();

async function paymentTimezoneOffset(): Promise<number> {
  const config = JSON.parse((await readConfigStrict('__BUSINESS_CONFIG__')) || '{}');
  const hours = config.timezoneOffsetHours;
  return (typeof hours === 'number' && Number.isFinite(hours) ? hours : 4) * 60 * 60 * 1000;
}

export async function getShipmentPayments(): Promise<ShipmentPayment[]> {
  await requireRole([...ROLES, 'dispatch', 'bossing']);
  return readShipmentPayments();
}

export async function setShipmentStoreCredit(input: {
  accountKey: string; batchKey: string; amount: number | null; previous: number | null;
}): Promise<void> {
  const email = await requireRole(ROLES);
  const { accountKey, batchKey, amount, previous } = input;
  if (batchKey.startsWith('pending') || (amount !== null && (!Number.isSafeInteger(amount) || amount < 0 || amount > 100000000))) {
    throw new Error('Enter a whole AED amount for a shipped batch.');
  }
  const db = await readDatabase();
  const timezoneOffsetMs = await paymentTimezoneOffset();
  const batch = groupAccounts(db.records, await readShipmentPayments()).get(accountKey)?.filter(r =>
    fulfilmentStage(r.status) !== 'excluded' && accountBatchIdentity(r, timezoneOffsetMs).key === batchKey);
  if (!batch?.length) throw new Error('Shipment changed. Refresh and try again.');
  const prefix = creditOverridePrefix(accountKey, batchKey);
  const found = findCreditOverride(batch, accountKey, batchKey);
  const saved = found?.row;
  if ((found ? Number(found.row.storeCreditOverride!.slice(found.prefix.length)) : null) !== previous) {
    throw new Error('Store credit changed. Refresh and try again.');
  }
  if (!saved && amount === null) return;
  const anchor = saved ?? batch[0];
  const value = amount === null ? '' : prefix + amount;
  await ensureOptionalColumns(db.sheet, [{ storeCreditOverride: value }]);
  const patch = { [DATABASE_HEADERS.storeCreditOverride]: value };
  const expect = {
    ...databaseRecordToRow({
      minerName: anchor.minerName, itemDescription: anchor.itemDescription, orderId: anchor.orderId,
      dateOfLive: anchor.dateOfLive, dispatchDate: anchor.dispatchDate, deliveredDate: anchor.deliveredDate,
      status: anchor.status,
    }, db.headers, db.aliases),
    [DATABASE_HEADERS.storeCreditOverride]: anchor.storeCreditOverride ?? '',
  };
  const from = previous === null ? 'automatic' : `AED ${previous}`;
  const to = amount === null ? 'automatic' : `AED ${amount}`;
  const entry = `${new Date().toISOString()} | ${email || 'Staff'} | Store credit: ${from} → ${to}`;
  const written = await writeRowsByCells(db.sheet, [{
    rowNumber: anchor.id, rowKey: anchor.rowKey, patch, expect,
    audit: { header: auditHeader(db.headers, db.aliases), lines: [entry] },
  }]);
  if (!written) throw new Error('Shipment changed. Refresh and try again.');
  invalidateActiveRows();
}

type Db = Awaited<ReturnType<typeof readDatabase>>;

/** Payments link to items by Row Key; give older rows one before linking. */
async function ensureRowKeys(db: Db, selected: DatabaseRowType[]): Promise<void> {
  const missing = selected.filter(r => !r.rowKey);
  if (!missing.length) return;
  await ensureOptionalColumns(db.sheet, [{ rowKey: 'required' }]);
  const updates = missing.map(r => {
    const key = newRowKey();
    const expect = { ...databaseRecordToRow({ minerName: r.minerName, itemDescription: r.itemDescription,
      dateOfLive: r.dateOfLive, orderId: r.orderId }, db.headers, db.aliases), [DATABASE_HEADERS.rowKey]: '' };
    r.rowKey = key;
    return { rowNumber: r.id, patch: { [DATABASE_HEADERS.rowKey]: key }, expect };
  });
  if (await writeRowsByCells(db.sheet, updates) !== missing.length) throw new Error('Could not identify every item. Refresh and retry.');
}

const money = (n: number) => `AED ${n.toFixed(2)}`;
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d).toISOString().slice(0, 10) === d;
const validAmount = (n: number) => Number.isFinite(n) && n > 0 && n <= 100000000 && Math.abs(n * 100 - Math.round(n * 100)) <= 0.00001;

/** Rewrites every sheet row holding this payment (duplicate rows from retried
 * appends included), so the reader never sees two versions. */
async function writePayment(payment: ShipmentPayment): Promise<void> {
  const serialized = JSON.stringify(payment);
  if (serialized.length > 45000) throw new Error('Too many item details for one payment. Select a smaller set of items.');
  const tab = await getAppTab(PAYMENT_TAB, PAYMENT_HEADERS);
  const rows = (await tab.getRows()).filter(r => String(r.get('Payment ID') || '').trim() === payment.id);
  if (!rows.length) throw new Error('Payment not found. Refresh and try again.');
  for (const row of rows) { row.set('Payment JSON', serialized); await row.save(); }
  invalidateActiveRows();
}

async function currentPayment(id: string, revision: number): Promise<ShipmentPayment> {
  const payment = (await readShipmentPayments()).find(p => p.id === id);
  if (!payment) throw new Error('Payment not found. Refresh and try again.');
  if ((payment.revision ?? 0) !== revision) throw new Error('Payment changed since you opened it. Refresh and try again.');
  if (payment.deletedAt) throw new Error('Payment was already deleted. Refresh and try again.');
  return payment;
}

export async function updateShipmentPayment(input: ShipmentPaymentUpdateInput): Promise<ShipmentPayment> {
  const email = await requireRole(ROLES);
  const run = async () => {
    if (!validAmount(input.amountAED) || !validDate(input.date) || !input.method?.trim() || input.method.length > 100
      || (input.reference || '').length > 500 || !['shipment', 'items'].includes(input.scope)
      || (input.items !== null && (!Array.isArray(input.items) || !input.items.length || input.items.length > 500))) {
      throw new Error('Check the payment amount, date and selected items.');
    }
    const old = await currentPayment(input.id, input.revision);
    // A batch payment belongs to the whole batch: there are no items to pick.
    if (old.mode === 'batch' && input.items) throw new Error('Check the payment amount, date and selected items.');
    let allocations: ShipmentPayment['allocations'];
    const changes: string[] = [];
    if (input.items) {
      const db = await readDatabase();
      // The account's key can change after the payment (an item left "Reseller"):
      // then it is the account holding the payment's items.
      const groups = groupAccounts(db.records, await readShipmentPayments());
      const owns = (rows: DatabaseRowType[]) => rows.some(r => old.allocations.some(a => a.rowKey === r.rowKey));
      const customer = groups.get(old.accountKey) ?? [...groups.values()].find(owns);
      if (!customer) throw new Error('Customer changed. Refresh and try again.');
      const tz = await paymentTimezoneOffset();
      const live = customer.filter(r => fulfilmentStage(r.status) !== 'excluded');
      // Same shipment only: the batches holding the payment's items now, or the one it was paid for.
      const allowed = new Set([old.batchKey, ...live.filter(r => old.allocations.some(a => a.rowKey === r.rowKey))
        .map(r => accountBatchIdentity(r, tz).key)]);
      const selected = input.items.map(ref => {
        const matches = db.records.filter(r => ref.rowKey ? r.rowKey === ref.rowKey : r.id === ref.id);
        const r = matches[0];
        if (matches.length !== 1 || !live.includes(r) || !allowed.has(accountBatchIdentity(r, tz).key)
          || paymentFingerprint(r) !== ref.fingerprint) throw new Error('Selected items changed. Refresh and try again.');
        return r;
      });
      if (new Set(selected.map(r => r.id)).size !== selected.length) throw new Error('An item was selected twice.');
      await ensureRowKeys(db, selected);
      allocations = allocatePayment(input.amountAED, selected);
      const before = old.allocations.map(a => a.rowKey).sort().join(), after = allocations.map(a => a.rowKey).sort().join();
      if (before !== after || old.scope !== input.scope) {
        changes.push(`Items: ${old.allocations.length} → ${allocations.length} (${input.scope === 'shipment' ? 'whole shipment' : 'selected items'})`);
      }
    } else {
      // Same items: re-share the amount over them exactly as a new payment would.
      allocations = allocatePayment(input.amountAED, old.allocations.map(a => ({ rowKey: a.rowKey, itemDescription: a.description }) as DatabaseRowType));
    }
    if (Math.round(old.amountAED * 100) !== Math.round(input.amountAED * 100)) changes.push(`Amount: ${money(old.amountAED)} → ${money(input.amountAED)}`);
    if (old.method !== input.method.trim()) changes.push(`Method: ${old.method} → ${input.method.trim()}`);
    if (old.date !== input.date) changes.push(`Date: ${old.date} → ${input.date}`);
    if (old.reference !== input.reference.trim()) changes.push(`Reference: ${old.reference || '(none)'} → ${input.reference.trim() || '(none)'}`);
    if (!changes.length) return old;
    const payment: ShipmentPayment = {
      ...old, amountAED: input.amountAED, method: input.method.trim(), date: input.date, reference: input.reference.trim(),
      scope: input.items ? input.scope : old.scope, allocations, revision: (old.revision ?? 0) + 1,
      edits: [...(old.edits || []), { at: new Date().toISOString(), by: email || 'Staff', changes }],
    };
    await writePayment(payment);
    return payment;
  };
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

export async function deleteShipmentPayment(input: { id: string; revision: number }): Promise<ShipmentPayment> {
  const email = await requireRole(ROLES);
  const run = async () => {
    const old = await currentPayment(input.id, input.revision);
    const at = new Date().toISOString();
    const payment: ShipmentPayment = { ...old, deletedAt: at, deletedBy: email || 'Staff', revision: (old.revision ?? 0) + 1,
      edits: [...(old.edits || []), { at, by: email || 'Staff', changes: [`Deleted (was ${money(old.amountAED)} ${old.method})`] }] };
    await writePayment(payment);
    return payment;
  };
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

/** Turns a customer's older shared-per-item payments into whole-batch payments.
 * The amounts, dates and notes stay; only how the money is counted changes. */
export async function convertToBatchPayments(input: { ids: { id: string; revision: number }[] }): Promise<ShipmentPayment[]> {
  const email = await requireRole(ROLES);
  const run = async () => {
    if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 200) throw new Error('Check the payment amount, date and selected items.');
    const done: ShipmentPayment[] = [];
    for (const ref of input.ids) {
      const old = await currentPayment(ref.id, ref.revision);
      if (old.mode === 'batch') { done.push(old); continue; }
      const at = new Date().toISOString();
      const payment: ShipmentPayment = { ...old, mode: 'batch', scope: 'shipment', revision: (old.revision ?? 0) + 1,
        edits: [...(old.edits || []), { at, by: email || 'Staff', changes: ['Changed from shared per item to whole batch'] }] };
      await writePayment(payment);
      done.push(payment);
    }
    return done;
  };
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

export async function tryConvertToBatchPayments(input: { ids: { id: string; revision: number }[] }): Promise<
  { ok: true; payments: ShipmentPayment[] } | { ok: false; message: string }
> {
  try { return { ok: true, payments: await convertToBatchPayments(input) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (EXPECTED_EDIT.test(message)) return { ok: false, message };
    console.error('Shipment payment convert failed', error);
    return { ok: false, message: 'The change could not be confirmed. Refresh to check whether it saved before trying again.' };
  }
}

const EXPECTED_EDIT = /^(Check the payment|Payment not found|Payment changed|Payment was already deleted|Customer changed|Selected items changed|An item was selected twice|Could not identify every item|Too many item details|Invalid payment)/;

export async function tryUpdateShipmentPayment(input: ShipmentPaymentUpdateInput): Promise<
  { ok: true; payment: ShipmentPayment } | { ok: false; message: string }
> {
  try { return { ok: true, payment: await updateShipmentPayment(input) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (EXPECTED_EDIT.test(message)) return { ok: false, message };
    console.error('Shipment payment edit failed', error);
    return { ok: false, message: 'The change could not be confirmed. Refresh to check whether it saved before trying again.' };
  }
}

export async function tryDeleteShipmentPayment(input: { id: string; revision: number }): Promise<
  { ok: true; payment: ShipmentPayment } | { ok: false; message: string }
> {
  try { return { ok: true, payment: await deleteShipmentPayment(input) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (EXPECTED_EDIT.test(message)) return { ok: false, message };
    console.error('Shipment payment delete failed', error);
    return { ok: false, message: 'The delete could not be confirmed. Refresh to check whether it saved before trying again.' };
  }
}

export async function addShipmentPayment(input: ShipmentPaymentInput): Promise<ShipmentPayment> {
  const email = await requireRole(ROLES);
  const run = async () => {
    if (!/^[a-f0-9-]{36}$/i.test(input.id) || !['shipment', 'items'].includes(input.scope)
      || (input.mode !== undefined && (input.mode !== 'batch' || input.scope !== 'shipment'))
      || !Number.isFinite(input.amountAED) || input.amountAED <= 0 || input.amountAED > 100000000
      || Math.abs(input.amountAED * 100 - Math.round(input.amountAED * 100)) > 0.00001
      || !/^\d{4}-\d{2}-\d{2}$/.test(input.date) || new Date(input.date).toISOString().slice(0, 10) !== input.date
      || !input.method?.trim() || input.method.length > 100 || input.reference.length > 500
      || !Array.isArray(input.items) || !input.items.length || input.items.length > 500) throw new Error('Check the payment amount, date and selected items.');
    const requestSignature = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const payments = await readShipmentPayments();
    const existing = payments.find(p => p.id === input.id);
    if (existing) {
      if (existing.requestSignature !== requestSignature) {
        throw new Error('This payment was already saved with different details. Refresh before entering another.');
      }
      return existing;
    }
    const db = await readDatabase();
    const customer = groupAccounts(db.records, payments).get(input.accountKey);
    if (!customer) throw new Error('Customer changed. Refresh and try again.');
    const timezoneOffsetMs = await paymentTimezoneOffset();
    const currentBatch = customer.filter(r => fulfilmentStage(r.status) !== 'excluded' && accountBatchIdentity(r, timezoneOffsetMs).key === input.batchKey);
    const selected = input.items.map(ref => {
      const matches = db.records.filter(r => ref.rowKey ? r.rowKey === ref.rowKey : r.id === ref.id);
      const r = matches[0];
      if (matches.length !== 1 || !currentBatch.includes(r) || paymentFingerprint(r) !== ref.fingerprint) throw new Error('Selected items changed. Refresh and try again.');
      return r;
    });
    if (new Set(selected.map(r => r.id)).size !== selected.length) throw new Error('An item was selected twice.');
    if (input.scope === 'shipment' && selected.length !== currentBatch.length) throw new Error('The shipment items changed. Refresh before paying the whole shipment.');
    await ensureRowKeys(db, selected);
    const payment: ShipmentPayment = {
      ...(input.mode === 'batch' ? { mode: 'batch' as const } : {}),
      id: input.id, accountKey: input.accountKey, customerName: customer[0].minerName || 'Customer',
      batchKey: input.batchKey, scope: input.scope, amountAED: input.amountAED,
      date: input.date, method: input.method.trim(), reference: input.reference.trim(),
      createdAt: new Date().toISOString(), createdBy: email || 'Staff', requestSignature, allocations: allocatePayment(input.amountAED, selected),
    };
    const serialized = JSON.stringify(payment);
    if (serialized.length > 45000) throw new Error('Too many item details for one payment. Select a smaller set of items.');
    const tab = await getAppTab(PAYMENT_TAB, PAYMENT_HEADERS);
    // One append is the complete transaction. Retried requests retain their ID;
    // duplicate identical appends across server instances are counted once.
    await tab.addRow({ 'Payment ID': payment.id, 'Payment JSON': serialized });
    return payment;
  };
  const result = chain.then(run, run);
  chain = result.catch(() => undefined);
  return result;
}

/** Expected errors must be returned, not thrown across the production server-action boundary. */
export async function tryAddShipmentPayment(input: ShipmentPaymentInput): Promise<
  { ok: true; payment: ShipmentPayment } | { ok: false; message: string }
> {
  try { return { ok: true, payment: await addShipmentPayment(input) }; }
  catch (error) {
    const message = error instanceof Error ? error.message : '';
    const expected = /^(Check the payment|This payment was already saved|Customer changed|Selected items changed|An item was selected twice|The shipment items changed|Could not identify every item|Too many item details|Some items changed)/;
    if (expected.test(message)) return { ok: false, message };
    console.error('Shipment payment save failed', error);
    return { ok: false, message: 'The payment could not be confirmed. Retry this same payment. If it persists, contact the administrator; do not create another payment for the same money.' };
  }
}

/** Mark (or unmark) the payment on a cancelled / returned item as refunded to
 * the customer, so Accounts stops turning it into store credit. */
export async function setCancelledPaymentRefunded(input: { rowKey: string; refunded: boolean }): Promise<void> {
  const email = await requireRole(ROLES);
  const db = await readDatabase();
  const row = db.records.find(r => r.rowKey && r.rowKey === input.rowKey);
  if (!row || fulfilmentStage(row.status) !== 'excluded') throw new Error('Item changed. Refresh and try again.');
  const current = (row.storeCreditOverride || '').trim().toUpperCase() === REFUNDED_MARK;
  if (current === input.refunded) return;
  const value = input.refunded ? REFUNDED_MARK : '';
  await ensureOptionalColumns(db.sheet, [{ storeCreditOverride: value }]);
  const expect = {
    ...databaseRecordToRow({
      minerName: row.minerName, itemDescription: row.itemDescription, orderId: row.orderId,
      dateOfLive: row.dateOfLive, status: row.status,
    }, db.headers, db.aliases),
    [DATABASE_HEADERS.storeCreditOverride]: row.storeCreditOverride ?? '',
  };
  const entry = `${new Date().toISOString()} | ${email || 'Staff'} | Cancelled item payment: ${input.refunded ? 'refunded to customer' : 'kept as store credit'}`;
  const written = await writeRowsByCells(db.sheet, [{
    rowNumber: row.id, rowKey: row.rowKey, patch: { [DATABASE_HEADERS.storeCreditOverride]: value }, expect,
    audit: { header: auditHeader(db.headers, db.aliases), lines: [entry] },
  }]);
  if (!written) throw new Error('Item changed. Refresh and try again.');
  invalidateActiveRows();
}
