"use client";

import { useRef, useState, useMemo, useEffect } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Printer, AlertCircle, Copy, Loader2, CreditCard, Download } from 'lucide-react';
import { DatabaseRowType } from '@/types';
import { calcShippingFee, isFreeSf, getEffectiveCurrency, calcItemPriceAED, roundPrice, isPcItem, getQty } from '@/lib/calculations';
import { getRatesForDate } from '@/lib/ratesStore';
import { getUsdToAed } from '@/lib/pricingConfig';
import { getCcIncludeShipping } from '@/lib/pricingConfig';
import InvoicePrintContent from '@/components/InvoicePrintContent';
import { parseDateRobust } from '@/lib/calculations';
import { toast } from 'sonner';
import { ORDER_BOXES, OrderBox, isStillWithAdmin, orderBox, shipmentDay } from '@/lib/fulfilment';
import { formatDate } from '@/lib/formatters';
import { buildAccount, groupAccounts, paymentsByAccount, pendingBatchLabel, type AccountBatch } from '@/lib/accountsLedger';

interface Props {
  records: DatabaseRowType[];
  onClose: () => void;
  /** Box tab to open on (e.g. the work-queue card's box). */
  initialBox?: OrderBox;
  /** The customer's earlier invoices: their shipping isn't charged again and their store credit is applied. */
  priorRecords?: DatabaseRowType[];
  accountBatches?: AccountBatch[];
  /** Every record loaded in the app. When given, a tab whose items are exactly
   * one Accounts batch shows the Accounts statement (payments on cancelled
   * items, store credit), so every screen prints the same totals. */
  accountRecords?: DatabaseRowType[];
}

const CURRENCIES = ['PHP', 'AED', 'USD'];

function sortByDate(list: DatabaseRowType[]) {
  return [...list].sort((a, b) => {
    const ta = a.dateOfLive ? (parseDateRobust(a.dateOfLive)?.getTime() || 0) : 0;
    const tb = b.dateOfLive ? (parseDateRobust(b.dateOfLive)?.getTime() || 0) : 0;
    return ta - tb;
  });
}

/** Statement tabs = Crown's boxes (lib/fulfilment); cancelled / returned items are never invoiced. */
type InvoiceTab = Exclude<OrderBox, 'cancelled'> | 'pending';
const INVOICE_TABS: { key: InvoiceTab; label: string }[] = [
  ...ORDER_BOXES.flatMap(({ key, label }) => key === 'cancelled' ? [] : [{ key, label }]),
  { key: 'pending', label: 'Pending Admin' },
];

/** Shipment days present in a list, newest first. */
function shipmentDays(list: DatabaseRowType[]): string[] {
  return [...new Set(list.map(shipmentDay))].sort((a, b) => b.localeCompare(a));
}

export default function InvoiceModal({ records, onClose, initialBox, priorRecords, accountBatches, accountRecords }: Props) {
  const printRef = useRef<HTMLDivElement>(null);
  const [isCopying, setIsCopying] = useState(false);
  const [ccIncludeShipping, setCcIncludeShipping] = useState(getCcIncludeShipping());

  useEffect(() => {
    if (!document.getElementById('html2canvas-script') && !(window as any).html2canvas) {
      const script = document.createElement('script');
      script.id = 'html2canvas-script';
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js';
      script.async = true;
      document.head.appendChild(script);
    }
  }, []);

  // Keep Admin items separate from the dispatch boxes until they are ready to go out.
  const byTab = useMemo(() => {
    const out = new Map<InvoiceTab, DatabaseRowType[]>(INVOICE_TABS.map(t => [t.key, []]));
    for (const r of records) {
      const box = isStillWithAdmin(r.status) ? 'pending' : orderBox(r);
      if (box !== 'cancelled') out.get(box)!.push(r);
    }
    for (const [k, list] of out) out.set(k, sortByDate(list));
    return out;
  }, [records]);

  // Open on the card's box when given, else the first tab with items.
  const [tab, setTab] = useState<InvoiceTab>(() =>
    initialBox && initialBox !== 'cancelled' && byTab.get(initialBox)!.length
      ? initialBox
      : INVOICE_TABS.find(t => byTab.get(t.key)!.length)?.key ?? 'cod');

  // Dispatched and Delivered items are invoiced per shipment date, one invoice
  // per day shipped. 'all' shows every date together.
  const tabRecords = byTab.get(tab)!;
  const byShipDate = tab === 'dispatched' || tab === 'delivered';
  const dayOptions = useMemo(() => (byShipDate ? shipmentDays(tabRecords) : []), [byShipDate, tabRecords]);
  const [shipDay, setShipDay] = useState<string>('');
  useEffect(() => { setShipDay(dayOptions[0] ?? ''); }, [dayOptions]);

  const [batchKey, setBatchKey] = useState(() =>
    (accountBatches?.find(batch => batch.pending) ?? accountBatches?.at(-1))?.key);
  const chosenBatch = accountBatches?.find(batch => batch.key === batchKey) ?? accountBatches?.at(-1);
  const tabVisible = useMemo(() => {
    if (!byShipDate || !shipDay || shipDay === 'all') return tabRecords;
    return tabRecords.filter(r => shipmentDay(r) === shipDay);
  }, [byShipDate, tabRecords, shipDay]);

  // The customer's Accounts ledger, so box tabs print the same totals as Accounts.
  const derivedAccount = useMemo(() => {
    if (accountBatches || !accountRecords?.length || !records.length) return undefined;
    const ids = new Set(records.map(r => r.id));
    const groups = groupAccounts(accountRecords);
    for (const [key, rows] of groups) {
      if (rows.some(r => ids.has(r.id))) return buildAccount(key, rows, paymentsByAccount(groups).get(key) || []);
    }
    return undefined;
  }, [accountBatches, accountRecords, records]);
  const matchedBatch = useMemo(() => {
    if (!derivedAccount || !tabVisible.length) return undefined;
    const ids = new Set(tabVisible.map(r => r.id));
    return derivedAccount.batches.find(b => b.records.length === ids.size && b.records.every(r => ids.has(r.id)));
  }, [derivedAccount, tabVisible]);

  const baseCurrency = (tabVisible[0] || records[0]) ? getEffectiveCurrency(tabVisible[0] || records[0]) : 'AED';
  const [selectedCurrency, setCurrency] = useState(() => baseCurrency);
  // Accounts works in AED: a matched batch is used while the statement is in AED.
  const accountBatch = chosenBatch ?? (selectedCurrency === 'AED' ? matchedBatch : undefined);
  const visibleRecords = useMemo(() => (chosenBatch ? sortByDate(chosenBatch.records) : tabVisible), [chosenBatch, tabVisible]);

  // When the caller passes the customer's earlier invoices, this modal's other
  // tabs (and earlier shipment days) are earlier invoices too: otherwise every
  // tab charged shipping again and used the same store credit again.
  const visiblePrior = useMemo(() => {
    if (!priorRecords) return undefined;
    const idx = INVOICE_TABS.findIndex(t => t.key === tab);
    const earlierTabs = INVOICE_TABS.slice(0, idx).flatMap(t => byTab.get(t.key)!);
    const earlierDays = byShipDate && shipDay && shipDay !== 'all'
      ? tabRecords.filter(r => shipmentDay(r) < shipDay) : [];
    return [...priorRecords, ...earlierTabs, ...earlierDays];
  }, [priorRecords, tab, byTab, byShipDate, shipDay, tabRecords]);

  const baseRecord = visibleRecords[0] || records[0];
  // Default = the item's own currency (set above); a blank currency means AED
  // (local), matching how the rest of the app prices it.
  const currency = accountBatch ? 'AED' : selectedCurrency;

  // Show "Include Shipping in CC" toggle only when there are CC items AND shipping applies
  const hasCcItems = visibleRecords.some(r => (r.modeOfPayment || '') === 'Credit Card');
  const hasShipping = visibleRecords.length > 0 && !visibleRecords.every(r => isFreeSf(r)) && calcShippingFee(visibleRecords[0]) > 0;
  const showCcShippingToggle = !accountBatch && hasCcItems && hasShipping;

  const handlePrint = () => {
    const content = printRef.current?.innerHTML || '';
    const win = window.open('', '_blank');
    if (!win) return;
    win.document.write(`<!DOCTYPE html><html><head><title>Invoice - ${baseRecord?.minerName || ''}</title>
      <style>
        @page { size: A4; margin: 12mm; }
        body { margin: 0; padding: 0; background: #fff; font-family: Arial, sans-serif; }
        * { box-sizing: border-box; }
        img { max-width: 100%; }
      </style>
    </head><body>${content}</body></html>`);
    win.document.close();
    setTimeout(() => win.print(), 400);
  };

  const handleCopyImage = () => {
    if (visibleRecords.length === 0 || !printRef.current) return;

    const html2canvas = (window as any).html2canvas;
    if (!html2canvas) {
      toast.error('Image tool still loading — try again in a moment.');
      return;
    }

    setIsCopying(true);
    toast.info('Copying invoice image…');

    const blobPromise: Promise<Blob> = html2canvas(printRef.current, {
      scale: 2,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#ffffff',
      scrollY: 0,
      windowHeight: printRef.current.scrollHeight || window.innerHeight,
    }).then((canvas: HTMLCanvasElement) =>
      new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (b) => (b ? resolve(b) : reject(new Error('toBlob returned null'))),
          'image/png'
        );
      })
    );

    navigator.clipboard
      .write([new ClipboardItem({ 'image/png': blobPromise })])
      .then(() => {
        toast.success('Invoice copied! Paste it directly into your message.');
      })
      .catch((err: any) => {
        const name: string = err?.name || 'UnknownError';
        if (name === 'NotAllowedError') {
          toast.error('Clipboard access denied. Please allow clipboard permissions in your browser settings and try again.');
        } else {
          toast.error(`Copy failed (${name}). Make sure you are using Chrome and the page is not inside a restricted frame.`);
        }
      })
      .finally(() => setIsCopying(false));
  };

  // Every box is a shortcut at the top, with how many of this customer's items are in it.
  const tabConfig = INVOICE_TABS.map(t => ({ ...t, count: byTab.get(t.key)!.length }));

  const handleDownloadCSV = () => {
    if (visibleRecords.length === 0) return;
    const minerName = baseRecord?.minerName || 'Customer';
    const invoiceNum = baseRecord?.invoiceNumber || baseRecord?.pureWeight || 'N/A';
    const invoiceDate = baseRecord?.dateOfLive || new Date().toISOString().split('T')[0];
    const headers = ['Invoice Number', 'Invoice Date', 'Customer Name', 'Item Name', 'Quantity', 'Rate', 'Amount', 'Currency Code'];
    const rows = visibleRecords.map(r => {
      // Same amount as the printed invoice line, in the chosen currency.
      const snap = getRatesForDate(r.dateOfLive || '');
      const aed = calcItemPriceAED(r);
      const amount = currency === 'PHP' ? roundPrice(aed * snap.phpRate) : currency === 'USD' ? roundPrice(aed / getUsdToAed()) : aed;
      const grams = Number(r.grams) || 0;
      const qty = grams > 0 && !isPcItem(r) ? grams : getQty(r);
      const rate = qty > 0 ? Math.round((amount / qty) * 100) / 100 : amount;
      return [invoiceNum, invoiceDate, minerName, r.itemDescription || '', qty, rate, amount, currency].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `invoice_${invoiceNum}_${minerName.replace(/\s+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success('CSV downloaded');
  };

  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto p-0 bg-card border-border" aria-describedby={undefined}>
        <DialogHeader className="px-4 pt-4 pb-2 border-b border-border">
          <div className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-4">
              <DialogTitle className="text-base font-bold font-cinzel text-primary">
                Statement of Account
              </DialogTitle>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground font-medium">Currency:</span>
                  <Select value={currency} onValueChange={setCurrency} disabled={!!chosenBatch}>
                    <SelectTrigger className="h-8 w-24 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CURRENCIES.map(c => (
                        <SelectItem key={c} value={c}>{c}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <Button
                  onClick={handleCopyImage}
                  size="sm"
                  variant="outline"
                  className="h-8"
                  disabled={visibleRecords.length === 0 || isCopying}
                >
                  {isCopying ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Copy className="h-3.5 w-3.5 mr-1.5" />}
                  {isCopying ? 'Copying...' : 'Copy Image'}
                </Button>
                <Button
                  onClick={handleDownloadCSV}
                  size="sm"
                  variant="outline"
                  className="h-8"
                  disabled={visibleRecords.length === 0}
                >
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  CSV
                </Button>
                <Button onClick={handlePrint} size="sm" className="h-8 font-cinzel uppercase tracking-wider" disabled={visibleRecords.length === 0}>
                  <Printer className="h-3.5 w-3.5 mr-1.5" /> Print / PDF
                </Button>
              </div>
            </div>

            {/* CC Shipping Toggle */}
            {showCcShippingToggle && (
              <div className="flex items-center gap-2 px-1 py-1.5 rounded-lg bg-muted border border-border">
                <CreditCard className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                <span className="text-xs text-muted-foreground font-medium">CC Surcharge on:</span>
                <div className="flex rounded-md overflow-hidden border border-border text-xs font-semibold">
                  <button
                    onClick={() => setCcIncludeShipping(false)}
                    className={`px-2.5 py-1 transition-colors ${!ccIncludeShipping ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted'}`}
                  >
                    Items only
                  </button>
                  <button
                    onClick={() => setCcIncludeShipping(true)}
                    className={`px-2.5 py-1 transition-colors ${ccIncludeShipping ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted'}`}
                  >
                    Items + Shipping
                  </button>
                </div>
                {ccIncludeShipping && (
                  <span className="text-xs text-warning font-medium">5% applied on subtotal + shipping</span>
                )}
              </div>
            )}

            {/* Tab switcher */}
            {chosenBatch && accountBatches ? (
              <Select value={chosenBatch.key} onValueChange={setBatchKey}>
                <SelectTrigger className="h-8 w-fit text-xs" aria-label="Invoice shipment">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {accountBatches.map((batch, index) => (
                    <SelectItem key={batch.key} value={batch.key}>
                      {batch.pending ? pendingBatchLabel(batch) : `Batch ${index + 1}${batch.date ? ` · ${formatDate(batch.date)}` : ''}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : <div className="flex gap-1 flex-wrap">
              {tabConfig.map(t => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`px-3 py-1 text-xs font-cinzel uppercase transition-colors ${
                    tab === t.key
                      ? 'border-b-2 border-primary text-primary bg-primary/10'
                      : 'text-muted-foreground hover:text-primary'
                  }`}
                  style={{ letterSpacing: '0.1em' }}
                >
                  {t.label}
                  {t.count > 0 && (
                    <span className="ml-1.5 text-xs px-1.5 bg-muted rounded">
                      {t.count}
                    </span>
                  )}
                </button>
              ))}
            </div>}

            {/* Shipment date — one invoice per day shipped */}
            {!chosenBatch && byShipDate && dayOptions.length > 0 && (
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs text-muted-foreground font-medium">Shipment date:</span>
                {[...dayOptions, ...(dayOptions.length > 1 ? ['all'] : [])].map(d => {
                  const count = d === 'all' ? tabRecords.length : tabRecords.filter(r => shipmentDay(r) === d).length;
                  return (
                    <button
                      key={d}
                      onClick={() => setShipDay(d)}
                      className={`px-2 py-0.5 text-xs rounded border transition-colors ${
                        shipDay === d ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-primary'
                      }`}
                    >
                      {d === 'all' ? 'All dates' : d === 'Unknown Date' ? 'No date' : formatDate(d)}
                      <span className="ml-1 opacity-70">{count}</span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </DialogHeader>

        {visibleRecords.length === 0 && (
          <div className="p-8 text-center text-muted-foreground flex flex-col items-center">
            <AlertCircle className="h-8 w-8 text-warning mb-2" />
            <p className="font-semibold text-warning">No Items</p>
            <p className="text-xs">
              {`Nothing in ${INVOICE_TABS.find(t => t.key === tab)?.label}.`}
            </p>
          </div>
        )}

        {visibleRecords.length > 0 && (
          <div className="overflow-x-auto">
            <div ref={printRef} className="min-w-[640px] p-4 bg-white">
              <InvoicePrintContent records={visibleRecords} currency={currency} ccIncludeShipping={ccIncludeShipping} priorRecords={visiblePrior} accountBatch={accountBatch} />
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
