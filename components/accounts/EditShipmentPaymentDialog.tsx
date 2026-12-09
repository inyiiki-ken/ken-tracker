"use client";
import { useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parsePaymentAmount, paymentAmountProblem } from '@/lib/paymentAmount';
import { tryDeleteShipmentPayment, tryUpdateShipmentPayment } from '@/lib/google-sheets/shipmentPayments';
import { paymentFingerprint, type ShipmentPayment } from '@/lib/shipmentPayments';
import type { CustomerAccount } from '@/lib/accountsLedger';

const METHODS = ['Bank transfer', 'Cash', 'Credit card', 'Other'];

/** Edit or delete a recorded shipment payment. Items can only move within the
 * shipment the payment already covers, so balances of other parcels stay put. */
export default function EditShipmentPaymentDialog({ account, payment, onClose, onSaved }: {
  account: CustomerAccount; payment: ShipmentPayment; onClose: () => void; onSaved: (payment: ShipmentPayment) => void;
}) {
  const allocated = useMemo(() => new Set(payment.allocations.map(a => a.rowKey)), [payment]);
  // The batches holding this payment's items now (or the batch it was paid for).
  const batches = account.batches.filter(b => b.key === payment.batchKey || b.records.some(r => r.rowKey && allocated.has(r.rowKey)));
  const candidates = batches.flatMap(b => b.records);
  const oneBatch = batches.length === 1 ? batches[0] : null;
  const [amount, setAmount] = useState(payment.amountAED.toFixed(2).replace(/\.00$/, ''));
  const [date, setDate] = useState(payment.date);
  const [method, setMethod] = useState(payment.method);
  const [reference, setReference] = useState(payment.reference);
  // Start on "whole shipment" only if it is exactly the items covered now, so a
  // plain amount fix never quietly moves the payment onto newly added items.
  const wholeMatches = !!oneBatch && oneBatch.records.length === payment.allocations.length
    && oneBatch.records.every(r => r.rowKey && allocated.has(r.rowKey));
  const [scope, setScope] = useState<'shipment' | 'items'>(wholeMatches && payment.scope === 'shipment' ? 'shipment' : 'items');
  const [selected, setSelected] = useState(() => new Set(candidates.filter(r => r.rowKey && allocated.has(r.rowKey)).map(r => r.id)));
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState('');
  const rows = scope === 'shipment' && oneBatch ? oneBatch.records : candidates.filter(r => selected.has(r.id));
  // Items covered but no longer listed (e.g. now cancelled) can only be kept as they are.
  const unlisted = payment.allocations.filter(a => !candidates.some(r => r.rowKey === a.rowKey));
  const sameItems = rows.length === payment.allocations.length && rows.every(r => r.rowKey && allocated.has(r.rowKey));
  const isBatch = payment.mode === 'batch';
  const itemsChanged = !isBatch && (!sameItems || scope !== (wholeMatches ? payment.scope : 'items'));
  const valid = parsePaymentAmount(amount) !== null && !!date && !!method.trim()
    && (!itemsChanged || rows.length > 0);

  async function save() {
    if (!valid || saving) return;
    setSaving(true); setError('');
    try {
      const result = await tryUpdateShipmentPayment({
        id: payment.id, revision: payment.revision ?? 0, amountAED: parsePaymentAmount(amount)!, date, method, reference, scope,
        items: itemsChanged ? rows.map(r => ({ id: r.id, rowKey: r.rowKey || '', fingerprint: paymentFingerprint(r) })) : null,
      });
      if (result.ok) onSaved(result.payment); else setError(result.message);
    } catch { setError('The connection was interrupted. Refresh to check whether the change saved.'); }
    finally { setSaving(false); }
  }
  async function remove() {
    if (saving) return;
    setSaving(true); setError('');
    try {
      const result = await tryDeleteShipmentPayment({ id: payment.id, revision: payment.revision ?? 0 });
      if (result.ok) onSaved(result.payment); else setError(result.message);
    } catch { setError('The connection was interrupted. Refresh to check whether the payment was deleted.'); }
    finally { setSaving(false); }
  }

  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto" aria-describedby="edit-payment-help">
      <DialogHeader><DialogTitle>Edit payment — {account.name}</DialogTitle></DialogHeader>
      <p id="edit-payment-help" className="text-xs text-muted-foreground">Fix a payment that was entered wrong. Balances in Accounts, Invoicing, Dispatch and Admin update after saving. Every change is kept in the payment&apos;s history.</p>
      <fieldset disabled={saving} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm">Amount received (AED)<Input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} /></label>
          <label className="text-sm">Payment date<Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        </div>
        <label className="block text-sm">Payment method<select className="block w-full rounded-md border border-input bg-background p-2 text-sm" value={method} onChange={e => setMethod(e.target.value)}>
          {[...new Set([...METHODS, payment.method])].map(m => <option key={m}>{m}</option>)}
        </select></label>
        <label className="block text-sm">Reference / note (optional)<Input maxLength={500} value={reference} onChange={e => setReference(e.target.value)} /></label>
        {isBatch ? <p className="text-xs text-muted-foreground">This payment belongs to its whole batch, so there are no items to pick.</p> : <div className="space-y-2">
          <p className="text-sm font-medium">Items this payment covers</p>
          {oneBatch && <div className="flex flex-wrap gap-4 text-sm">
            <label><input type="radio" name="edit-payment-scope" checked={scope === 'shipment'} onChange={() => setScope('shipment')} /> Whole shipment ({oneBatch.records.length} items)</label>
            <label><input type="radio" name="edit-payment-scope" checked={scope === 'items'} onChange={() => setScope('items')} /> Select items</label>
          </div>}
          {scope === 'items' && <div className="max-h-48 overflow-y-auto rounded-lg border p-2 space-y-2">
            {candidates.map(r => <label key={r.id} className="flex gap-2 text-xs"><input type="checkbox" checked={selected.has(r.id)} onChange={e => setSelected(prev => { const next = new Set(prev); e.target.checked ? next.add(r.id) : next.delete(r.id); return next; })} /><span>{r.itemDescription}</span></label>)}
            {!candidates.length && <p className="text-xs text-muted-foreground">No items of this shipment are listed now.</p>}
          </div>}
          {unlisted.length > 0 && <p className="text-xs text-warning">{unlisted.length} covered item{unlisted.length > 1 ? 's are' : ' is'} cancelled/returned or no longer in this shipment ({unlisted.map(a => a.description).join(', ')}). Leave the items unchanged to keep them, or pick new items to replace them.</p>}
          <p className="text-xs text-muted-foreground">{itemsChanged ? `${rows.length} items will be covered.` : 'Items unchanged.'} The amount is shared evenly across the covered items.</p>
        </div>}
      </fieldset>
      {!valid && !saving && <p className="text-xs text-warning">{paymentAmountProblem(amount) || (!date ? 'Pick the payment date.' : !method.trim() ? 'Pick the payment method.' : 'Pick at least one item.')}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {confirmDelete
        ? <div className="rounded-lg border border-destructive/50 p-3 space-y-2">
            <p className="text-sm">Delete this {payment.method} payment of AED {payment.amountAED.toFixed(2)}? It stays in the history crossed out and is no longer counted in any balance.</p>
            <div className="flex justify-end gap-2"><Button variant="outline" size="sm" disabled={saving} onClick={() => setConfirmDelete(false)}>Keep it</Button><Button variant="destructive" size="sm" disabled={saving} onClick={remove}>{saving ? 'Deleting…' : 'Delete payment'}</Button></div>
          </div>
        : <div className="flex flex-wrap justify-between gap-2">
            <Button variant="outline" className="text-destructive" disabled={saving} onClick={() => setConfirmDelete(true)}>Delete…</Button>
            <div className="flex gap-2"><Button variant="outline" disabled={saving} onClick={onClose}>Close</Button><Button disabled={!valid || saving} onClick={save}>{saving ? 'Saving…' : 'Save changes'}</Button></div>
          </div>}
    </DialogContent>
  </Dialog>;
}
