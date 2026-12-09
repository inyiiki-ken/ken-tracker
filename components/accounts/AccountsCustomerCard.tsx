"use client";

import { useState } from 'react';
import { ChevronDown, FileText } from 'lucide-react';
import type { CustomerAccount } from '@/lib/accountsLedger';
import type { TabProps } from '@/types';
import AccountsClientCard from './AccountsClientCard';
import InvoiceModal from '@/components/InvoiceModal';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/formatters';
import { calcTotalPaid } from '@/lib/calculations';
import type { ShipmentPayment } from '@/lib/shipmentPayments';
import { pendingBatchLabel, type AccountBatch } from '@/lib/accountsLedger';
import AddShipmentPaymentDialog from './AddShipmentPaymentDialog';
import EditShipmentPaymentDialog from './EditShipmentPaymentDialog';
import { Input } from '@/components/ui/input';
import { setCancelledPaymentRefunded, setShipmentStoreCredit, tryConvertToBatchPayments } from '@/lib/google-sheets/shipmentPayments';
import { isPaymentRefunded } from '@/lib/accountsLedger';

export const accountMoney = (n: number) => `AED ${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export default function AccountsCustomerCard({ account, onUpdate, payments, paymentsReady, onPaymentSaved, onPaymentClose }: {
  account: CustomerAccount; onUpdate: TabProps['onUpdate']; payments: ShipmentPayment[]; paymentsReady: boolean;
  onPaymentSaved: (p: ShipmentPayment) => void; onPaymentClose: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [invoice, setInvoice] = useState(false);
  const [paymentBatch, setPaymentBatch] = useState<AccountBatch | null>(null);
  const [editing, setEditing] = useState<ShipmentPayment | null>(null);
  const [creditEdit, setCreditEdit] = useState<{ key: string; amount: string } | null>(null);
  const [creditSaving, setCreditSaving] = useState(false);
  const [creditError, setCreditError] = useState('');
  const [refundSaving, setRefundSaving] = useState('');
  const [refundError, setRefundError] = useState('');
  async function toggleRefunded(rowKey: string, refunded: boolean) {
    setRefundSaving(rowKey);
    setRefundError('');
    try {
      await setCancelledPaymentRefunded({ rowKey, refunded });
      onPaymentClose();
    } catch (error) {
      setRefundError(error instanceof Error ? error.message : 'Could not save.');
    } finally {
      setRefundSaving('');
    }
  }
  const { name, records, batches } = account;
  const rowKeys = new Set(records.concat(account.excludedPayments).map(r => r.rowKey).filter(Boolean));
  const history = payments.filter(p => p.allocations.some(a => rowKeys.has(a.rowKey)));
  const activeCount = history.filter(p => !p.deletedAt).length;
  const sharedOld = history.filter(p => !p.deletedAt && p.mode !== 'batch');
  const [converting, setConverting] = useState(false);
  const [convertError, setConvertError] = useState('');
  async function convertShared() {
    setConverting(true); setConvertError('');
    try {
      const result = await tryConvertToBatchPayments({ ids: sharedOld.map(p => ({ id: p.id, revision: p.revision ?? 0 })) });
      if (result.ok) onPaymentClose(); else setConvertError(result.message);
    } catch { setConvertError('The connection was interrupted. Refresh to check whether it saved.'); }
    finally { setConverting(false); }
  }
  async function saveCredit(batch: AccountBatch, amount: number | null) {
    setCreditSaving(true);
    setCreditError('');
    try {
      await setShipmentStoreCredit({ accountKey: account.key, batchKey: batch.key, amount, previous: batch.creditOverride ?? null });
      setCreditEdit(null);
      onPaymentClose();
    } catch (error) {
      setCreditError(error instanceof Error ? error.message : 'Could not save store credit.');
    } finally {
      setCreditSaving(false);
    }
  }
  return <section className="rounded-xl border border-border bg-card overflow-hidden">
    <button type="button" aria-expanded={expanded} className="w-full p-4 text-left flex items-center gap-4 hover:bg-secondary/30" onClick={() => setExpanded(v => !v)}>
      <div className="flex-1 min-w-0">
        <h2 className="font-cinzel text-sm font-semibold text-primary">{name}</h2>
        <p className="text-xs text-muted-foreground mt-1">{records.length} items · {batches.filter(b => !b.pending).length} shipments{batches.some(b => b.pending) ? ' · Unshipped items' : ''}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-1 mt-2 text-xs">
          <span>Charges {accountMoney(account.charges)}</span><span>Payments {accountMoney(account.paid)}</span>
          <span className={account.due > 0 ? 'text-destructive font-semibold' : 'text-success font-semibold'}>{account.due > 0 ? `Outstanding ${accountMoney(account.due)}` : 'No outstanding balance'}</span>
          {account.credit > 0 && <span className="text-success font-semibold">Store credit {accountMoney(account.credit)}</span>}
          {account.overpaid > 0 && <span className="text-warning font-semibold">Overpaid {accountMoney(account.overpaid)} (not store credit yet)</span>}
          {account.verification && <span className="text-warning">Payment verification pending</span>}
          {account.cancelledCredit > 0 && <span className="text-success">Incl. paid on cancelled items {accountMoney(account.cancelledCredit)}</span>}
        </div>
      </div>
      <ChevronDown className={`h-4 w-4 shrink-0 transition-transform ${expanded ? 'rotate-180' : ''}`} />
    </button>
    {expanded && <div className="border-t border-border p-3 space-y-3">
      <p className="text-xs text-muted-foreground">Each shipment includes its own shipping fee. A payment added here belongs to its whole batch: cancelling or adding items changes the batch total, not the payment, and money above the total shows as overpaid until you move it to store credit. Older per-item payments above a shipment's charges become credit for later shipments, then unshipped items. Money paid on cancelled / returned items pays the oldest unpaid shipment first. Unshipped shipping is an estimate until the batch is dispatched. Amounts include payments awaiting verification.</p>
      {account.due > 0 && account.credit > 0 && <p className="text-xs text-warning">Credit is reserved for later shipments. Earlier unpaid shipments remain outstanding.</p>}
      <Button size="sm" variant="outline" onClick={() => setInvoice(true)} disabled={!records.length}><FileText className="h-3.5 w-3.5 mr-1" />Customer invoice</Button>
      {batches.map((batch, i) => <div key={batch.key}>
        <AccountsClientCard minerName={name} records={batch.records} batch={batch}
          title={batch.pending ? pendingBatchLabel(batch) : batch.date ? `${batch.records.some(r => r.dispatchDate) ? 'Shipped' : 'Delivered'} ${formatDate(batch.date)} · Batch ${i + 1}` : 'Shipment date unknown'} onUpdate={onUpdate} />
        <Button className="mb-3" size="sm" disabled={!paymentsReady} onClick={() => setPaymentBatch(batch)}>Add payment · {batch.pending ? (batch.key === 'pending' ? 'Ready to ship' : 'Not ready yet') : `Batch ${i + 1}`}</Button>
        {!batch.pending && <Button className="mb-3 ml-2" size="sm" variant="outline" disabled={!paymentsReady || creditSaving} onClick={() => {
          setCreditError('');
          setCreditEdit({ key: batch.key, amount: String(batch.creditOverride ?? Math.round(batch.calculatedCredit ?? 0)) });
        }}>{batch.creditOverride === undefined ? 'Set store credit' : 'Edit store credit'}</Button>}
        {!batch.pending && batch.overpaid >= 1 && <Button className="mb-3 ml-2" size="sm" variant="outline" disabled={!paymentsReady || creditSaving}
          onClick={() => void saveCredit(batch, Math.floor((batch.creditOverride ?? 0) + batch.overpaid))}>Move AED {Math.floor(batch.overpaid).toLocaleString('en-US')} overpaid to store credit</Button>}
        {batch.pending && batch.overpaid > 0 && <p className="mb-3 text-xs text-warning">Overpaid {accountMoney(batch.overpaid)} stays with this batch. Once it ships you can move it to store credit.</p>}
        {creditEdit?.key === batch.key && <form className="mb-3 flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault();
          if (/^\d+$/.test(creditEdit.amount)) void saveCredit(batch, Number(creditEdit.amount));
        }}>
          <label className="text-xs">Credit to carry forward (whole AED)
            <Input type="number" required min={0} max={100000000} step={1} value={creditEdit.amount} onChange={event =>
              setCreditEdit({ key: batch.key, amount: event.target.value })} disabled={creditSaving} />
          </label>
          <Button type="submit" size="sm" disabled={creditSaving}>Save credit</Button>
          {batch.creditOverride !== undefined && <Button type="button" size="sm" variant="outline" disabled={creditSaving} onClick={() => void saveCredit(batch, null)}>Use calculated credit</Button>}
          <Button type="button" size="sm" variant="ghost" disabled={creditSaving} onClick={() => setCreditEdit(null)}>Cancel</Button>
          <p className="basis-full text-xs text-muted-foreground">Calculated credit {accountMoney(batch.calculatedCredit ?? 0)}. The recorded payment stays as received.</p>
          {creditError && <p role="alert" className="basis-full text-xs text-destructive">{creditError}</p>}
        </form>}
      </div>)}
      {sharedOld.length > 0 && <div className="rounded-lg border border-warning/40 p-3 text-xs space-y-2">
        <p>{sharedOld.length} payment{sharedOld.length > 1 ? 's are' : ' is'} still shared per item. As whole-batch payments they stay with the batch when items are cancelled or added, and show with their dates on the statement.</p>
        <Button size="sm" disabled={!paymentsReady || converting} onClick={() => void convertShared()}>{converting ? 'Changing…' : `Change ${sharedOld.length > 1 ? 'all ' + sharedOld.length : 'it'} to whole batch`}</Button>
        {convertError && <p role="alert" className="text-destructive">{convertError}</p>}
      </div>}
      <details className="rounded-lg border border-border p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Shipment payment history ({activeCount}{history.length > activeCount ? ` · ${history.length - activeCount} deleted` : ''})</summary>
        <p className="text-xs text-muted-foreground my-2">New shipment payments appear here. Tap Edit to fix a wrong amount, method, date, note or items, or to delete a payment. Older item downpayments remain in the item details and are included in the totals.</p>
        {history.map(p => <div key={p.id} className={`border-t border-border py-2 text-xs space-y-1 ${p.deletedAt ? 'opacity-60' : ''}`}>
          <div className="flex items-start gap-2">
            <p className={`flex-1 font-semibold ${p.deletedAt ? 'line-through' : ''}`}>{formatDate(p.date)} · {accountMoney(p.amountAED)} · {p.method}</p>
            {p.deletedAt
              ? <span className="text-destructive font-semibold">Deleted</span>
              : <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={!paymentsReady} onClick={() => setEditing(p)}>Edit</Button>}
          </div>
          <p className={p.deletedAt ? 'line-through' : ''}>{p.mode === 'batch' ? 'Whole batch' : p.scope === 'shipment' ? 'Whole shipment (shared per item)' : 'Selected items'} · {p.allocations.length} items · {p.reference || 'No reference'}</p>
          <p className="text-muted-foreground">Recorded {formatDate(p.createdAt)} by {p.createdBy}{p.deletedAt ? ` · Deleted ${formatDate(p.deletedAt)} by ${p.deletedBy}` : ''}</p>
          <details><summary className="cursor-pointer">Covered items</summary>{p.allocations.map(a => <p key={a.rowKey}>{a.description} · {accountMoney(a.amountAED)}</p>)}</details>
          {!!p.edits?.length && <details><summary className="cursor-pointer">Edit history ({p.edits.length})</summary>{p.edits.map((e, i) => <div key={i} className="mt-1">
            <p className="text-muted-foreground">{formatDate(e.at)} {new Date(e.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · {e.by}</p>
            {e.changes.map((c, j) => <p key={j}>{c}</p>)}
          </div>)}</details>}
        </div>)}
      </details>
      {account.excludedPayments.length > 0 && <div className="rounded-lg border border-success/40 p-3 text-xs space-y-2">
        <p className="font-semibold text-success">Payments on cancelled / returned items · used as credit {accountMoney(account.cancelledCredit)}</p>
        <p>This money stays with the customer as store credit and pays the oldest unpaid items first. If you gave the money back, tap Refunded and it stops counting.</p>
        {account.excludedPayments.map(r => {
          const refunded = isPaymentRefunded(r);
          return <div key={r.id} className="flex flex-wrap items-center gap-2">
            <p className={refunded ? 'line-through text-muted-foreground' : ''}>{r.itemDescription} · {r.status} · {accountMoney(calcTotalPaid(r))}</p>
            {refunded && <span className="text-muted-foreground">Refunded</span>}
            {r.rowKey && <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" disabled={!paymentsReady || !!refundSaving}
              onClick={() => void toggleRefunded(r.rowKey!, !refunded)}>{refundSaving === r.rowKey ? 'Saving…' : refunded ? 'Undo refunded' : 'Refunded'}</Button>}
          </div>;
        })}
        {refundError && <p role="alert" className="text-destructive">{refundError}</p>}
      </div>}
    </div>}
    {invoice && <InvoiceModal records={records} accountBatches={batches} onClose={() => setInvoice(false)} />}
    {editing && <EditShipmentPaymentDialog account={account} payment={editing} onClose={() => { setEditing(null); onPaymentClose(); }} onSaved={p => { setEditing(null); onPaymentSaved(p); }} />}
    {paymentBatch && <AddShipmentPaymentDialog account={account} batch={paymentBatch} onClose={() => { setPaymentBatch(null); onPaymentClose(); }} onSaved={p => { setPaymentBatch(null); onPaymentSaved(p); }} />}
  </section>;
}
