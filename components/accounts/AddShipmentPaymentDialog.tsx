"use client";
import { useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { parsePaymentAmount, paymentAmountProblem } from '@/lib/paymentAmount';
import { tryAddShipmentPayment } from '@/lib/google-sheets/shipmentPayments';
import { businessDay } from '@/lib/calculations';
import { paymentFingerprint, type ShipmentPayment } from '@/lib/shipmentPayments';
import type { AccountBatch, CustomerAccount } from '@/lib/accountsLedger';

export default function AddShipmentPaymentDialog({ account, batch, onClose, onSaved }: {
  account: CustomerAccount; batch: AccountBatch; onClose: () => void; onSaved: (payment: ShipmentPayment) => void;
}) {
  const [id] = useState(() => crypto.randomUUID());
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => businessDay(new Date().toISOString()));
  const [method, setMethod] = useState('Bank transfer');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  // The payment belongs to the whole batch. The items are saved only to find the batch again later.
  const rows = batch.records;
  const valid = parsePaymentAmount(amount) !== null && !!date && rows.length > 0 && !!method.trim();
  async function save() {
    if (!valid || saving) return;
    setSaving(true); setSubmitted(true); setError('');
    try {
      const result = await tryAddShipmentPayment({ id, mode: 'batch', accountKey: account.key, batchKey: batch.key, scope: 'shipment',
        amountAED: parsePaymentAmount(amount)!, date, method, reference,
        items: rows.map(r => ({ id: r.id, rowKey: r.rowKey || '', fingerprint: paymentFingerprint(r) })),
      });
      if (result.ok) onSaved(result.payment);
      else setError(result.message);
    } catch (e) {
      setError('The connection was interrupted. Retry this same payment to check or complete the save without recording it twice.');
    } finally { setSaving(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !saving) onClose(); }}>
    <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto" aria-describedby="shipment-payment-help">
      <DialogHeader><DialogTitle>Add payment — {account.name}</DialogTitle></DialogHeader>
      <p id="shipment-payment-help" className="text-xs text-muted-foreground">Record new money received in AED. Do not re-enter a payment already recorded as an item downpayment, or transferred store credit.</p>
      <fieldset disabled={saving || submitted} className="space-y-3">
        <p className="text-sm font-medium">{batch.pending ? (batch.key === 'pending' ? 'Ready to ship' : 'Not ready yet') : 'Shipped batch'} · {batch.records.length} items · Charges AED {batch.charges.toFixed(2)}</p>
        <p className="text-xs text-muted-foreground">This payment belongs to the whole batch. Cancelling or adding an item changes the batch total, never the payment. If the batch ships in parts, the payment goes with the parcel that ships and any extra stays with the items left behind.</p>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-sm">Amount received (AED)<Input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="0.00" /></label>
          <label className="text-sm">Payment date<Input type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
        </div>
        <label className="block text-sm">Payment method<select className="block w-full rounded-md border border-input bg-background p-2 text-sm" value={method} onChange={e => setMethod(e.target.value)}><option>Bank transfer</option><option>Cash</option><option>Credit card</option><option>Other</option></select></label>
        <label className="block text-sm">Reference / note (optional)<Input maxLength={500} value={reference} onChange={e => setReference(e.target.value)} placeholder="Bank reference or payment note" /></label>
      </fieldset>
      <p className="text-xs text-muted-foreground">Current batch remaining: AED {batch.due.toFixed(2)}. Anything paid above the batch total shows as overpaid on this batch; it becomes store credit only when you move it.</p>
      {!valid && !saving && <p className="text-xs text-warning">{paymentAmountProblem(amount) || (!date ? 'Pick the payment date.' : !method.trim() ? 'Pick the payment method.' : 'Pick at least one item.')}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex justify-end gap-2"><Button variant="outline" disabled={saving} onClick={onClose}>Close</Button><Button disabled={!valid || saving} onClick={save}>{saving ? 'Saving…' : submitted ? 'Retry same payment' : 'Save payment'}</Button></div>
    </DialogContent>
  </Dialog>;
}
