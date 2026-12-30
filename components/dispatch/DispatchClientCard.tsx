"use client";

import { useState, useRef, memo, useCallback, useMemo, useEffect } from 'react';
import { autoStageDates, fulfilmentStage, orderBox } from '@/lib/fulfilment';
import { Checkbox } from '@/components/ui/checkbox';
import { formatDate, orderedRangeLabel } from '@/lib/formatters';
import { parseDateRobust } from '@/lib/calculations';
import { FileText, Truck, Upload, History, ChevronDown, AlertTriangle, Pencil, Check, X, Scissors, StickyNote, Plus, Gift, MapPin, Phone, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import CancelReasonField from '@/components/CancelReasonField';
import { parseNotes, buildNoteAppend, type ParsedNote } from '@/lib/notes';
import { toast } from 'sonner';
import { DatabaseRowType } from '@/types';
import { useCompactMode } from '@/lib/compactMode';
import { calcShippingFee, isFreeSf, isPromoSf, getPromoSf, getQty, calcTotalPaid, calcItemPriceAED, calcCCFee, roundPrice, canSplitItem, latestContact } from '@/lib/calculations';
import { getEffectiveStatuses } from '@/lib/statusRegistry';
import { getOptions } from '@/lib/optionsConfig';
import StatusBadge from '@/components/StatusBadge';
import InvoiceModal from '@/components/InvoiceModal';
import CustomerHistoryModal from '@/components/CustomerHistoryModal';
import SplitItemDialog from '@/components/SplitItemDialog';
import { useSuki } from '@/components/suki/SukiProvider';
import { SukiBadge, SukiPickupHint } from '@/components/suki/SukiBits';
import type { CardMoney } from '@/lib/cardMoney';
import type { ConfirmSameCustomer } from '@/components/SameCustomerCheck';
import { computeClientMilestones, getMilestoneAlert, getMilestoneBadge, ClientMilestone } from '@/lib/milestones';

interface Props {
  minerName: string;
  records: DatabaseRowType[];
  allRecords: DatabaseRowType[];
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  userEmail?: string;
  clientMilestones?: Map<string, ClientMilestone>;
  /** Items ticked on the board for a bulk status change. */
  selectedIds?: Set<number>;
  /** Search text: matching items are highlighted and the card opens. */
  highlight?: string;
  onSelect?: (ids: number[], on: boolean) => void;
  /** Reloads the sheet quietly, e.g. after an item is split. */
  onRefresh?: () => void;
  /** Total / paid / balance of the card's parcel (AED, from Accounts). */
  money?: CardMoney | null;
  /** The same customer's other cards in this box (other pages / livers), e.g. 3RD · 4 items. */
  alsoUnder?: { group: string; count: number }[];
  /** Asks whether the same customer's items under other pages should go too. */
  confirmSameCustomer?: ConfirmSameCustomer;
  /** Saves several items with one status in one go (same date, same parcel). */
  onSaveTogether?: (items: DatabaseRowType[], status: string) => Promise<void>;
}

const aed = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The card's money at a glance, like the COD column on the courier's board. */
function MoneySummary({ money, className = '', inline = false }: { money: CardMoney; className?: string; inline?: boolean }) {
  const settled = money.due <= 0.005;
  const label = settled ? (money.overpaid > 0 ? 'Overpaid' : 'Paid in full') : money.sfOnly ? 'SF to collect' : money.cod ? 'COD to collect' : 'Balance';
  const big = settled ? (money.overpaid > 0 ? money.overpaid : money.total) : money.due;
  const tone = settled ? (money.overpaid > 0 ? 'text-warning' : 'text-success') : money.cod || money.sfOnly ? 'text-primary' : 'text-destructive';
  const tip = [
    `Total AED ${aed(money.total)} (items + shipping)`,
    `Paid AED ${aed(money.paid)}`,
    money.tabby > 0 ? `Incl. Tabby (auto) AED ${aed(money.tabby)}: Tabby approved, so the items count as paid. Shipping is not included.` : '',
    money.credit > 0 ? `Store credit used AED ${aed(money.credit)}` : '',
    money.overpaid > 0 ? `Overpaid AED ${aed(money.overpaid)}` : '',
    `${money.sfOnly ? 'SF to collect' : money.cod ? 'COD to collect' : 'Balance'} AED ${aed(money.due)}`,
    money.partial ? 'Same parcel as items on another card, so these are the whole parcel\'s amounts.' : '',
  ].filter(Boolean).join('\n');
  const rest = `Total ${aed(money.total)} · Paid ${aed(money.paid)}${money.tabby > 0 ? ` (Tabby ${aed(money.tabby)})` : ''}${money.credit > 0 ? ` · Credit ${aed(money.credit)}` : ''}${money.partial ? ' *' : ''}`;
  // Phones: one line under the customer's details.
  if (inline) return (
    <p className={`text-xs tabular-nums ${className}`} title={tip}>
      {money.tabby > 0 && <span className="mr-1 rounded border border-success px-1 text-[9px] font-black tracking-wider text-success">TABBY APPROVED</span>}
      <span className="text-muted-foreground">{label} </span>
      <span className={`font-bold ${tone}`}>AED {aed(big)}</span>
      <span className="text-[10px] text-muted-foreground"> · {rest}</span>
    </p>
  );
  return (
    <div className={`text-right leading-tight tabular-nums ${className}`} title={tip}>
      {money.tabby > 0 && <p className="mb-0.5 inline-block -rotate-3 rounded border-2 border-success px-1.5 text-[9px] font-black tracking-widest text-success">TABBY APPROVED</p>}
      <p className="text-[9px] uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={`text-sm font-bold ${tone}`}>AED {aed(big)}</p>
      <p className="text-[10px] text-muted-foreground whitespace-nowrap">{rest}</p>
    </div>
  );
}

const MOP_OPTIONS = [
  'COD (Dubai)', 'COD (Sharjah)', 'COD (Abu Dhabi)',
  'Bank Transfer AED (Dubai)', 'Bank Transfer AED (Sharjah)', 'Bank Transfer AED (Abu Dhabi)',
  'Bank Transfer PHP', 'Bank Transfer USD', 'GCash',
  'Western Union (US)', 'Western Union (PH)',
  'Pick Up Shop', 'Meet Up', 'Tabby', 'Tamara', 'International',
];

// ─── Helpers ─────────────────────────────────────────────────────────────────
function isGivenToShopMode(record: DatabaseRowType): boolean {
  const location = (record.locationOfMiner || '').toLowerCase();
  const region = (record.regions || '').toLowerCase();
  return location.includes('pinas') || location.includes('international') || region.includes('pinas') || region.includes('international');
}

function getDeliveryLabel(record: DatabaseRowType): string {
  const mop = record.modeOfPayment || '';
  const region = record.regions ? `(${record.regions})` : '';
  if (mop === 'Pick Up Shop') return 'Pick Up Shop';
  if (mop === 'Meet Up') return 'Meet Up';
  if (region) return `${mop} ${region}`.trim();
  return mop || 'Unknown';
}

function getDeliverySummary(records: DatabaseRowType[]): string {
  const labels = records.map(getDeliveryLabel);
  const unique = [...new Set(labels)];
  if (unique.length === 1) return unique[0];
  return `🔴 MIXED: ${unique.join(', ')}`;
}

/** COD collects on delivery; everything else must be fully paid (downpayment,
 * layaway and amount received all count — compared with the item's full price).
 * Both parts of a split item round their prices on their own, so they can be
 * up to a dirham (two with a card fee) short of a payment that covered the
 * whole item; they get that much leeway. */
function canDispatch(record: DatabaseRowType): boolean {
  const isCOD = (record.modeOfPayment || '').toUpperCase().includes('COD');
  if (isCOD) return true;
  const ccFee = calcCCFee(record);
  const split = /\| Split (from row|[\d.]+g off)/.test(String(record.auditTrail ?? ''));
  const leeway = split ? (ccFee > 0 ? 2.5 : 1.5) : 0.5;
  return calcTotalPaid(record) + leeway >= calcItemPriceAED(record) + ccFee;
}

// ─── Item Edit Row ────────────────────────────────────────────────────────────
function ItemEditRow({ record, onSave, onCancel, saving }: {
  record: DatabaseRowType;
  onSave: (fields: Partial<DatabaseRowType>) => void;
  onCancel: () => void;
  saving: boolean;
}) {
  const [mop, setMop] = useState(record.modeOfPayment || '');
  const [grams, setGrams] = useState(String(record.grams ?? ''));
  const [gramsError, setGramsError] = useState('');
  const [freeSf, setFreeSf] = useState(String(record.freeSf).toLowerCase() === 'true');
  const existingPromo = getPromoSf(record);
  const [promoSfVal, setPromoSfVal] = useState(isPromoSf(record) ? String(record.freeSf) : '');
  const [promoSfCurrency, setPromoSfCurrency] = useState(existingPromo?.currency ?? 'AED');
  const [promoSfAmount, setPromoSfAmount] = useState(existingPromo ? String(existingPromo.amount) : '');
  const [itemDesc, setItemDesc] = useState(record.itemDescription || '');
  const isScrewType = (record.category || '').toLowerCase().includes('screw type');

  const parseAddCharge = (val?: string) => {
    if (!val || !val.startsWith('ADDCHARGE:')) return null;
    const parts = val.split(':');
    return { currency: parts[1] ?? 'AED', amount: parts[2] ?? '' };
  };
  const existingAddCharge = parseAddCharge(record.additionalCharges);
  const [addChargeEnabled, setAddChargeEnabled] = useState(!!existingAddCharge);
  const [addChargeCurrency, setAddChargeCurrency] = useState(existingAddCharge?.currency ?? 'AED');
  const [addChargeAmount, setAddChargeAmount] = useState(existingAddCharge?.amount ?? '');

  const validateGrams = (val: string): boolean => {
    const num = parseFloat(val);
    if (val !== '' && (isNaN(num) || num < 0)) {
      setGramsError('Grams must be a positive number');
      return false;
    }
    setGramsError('');
    return true;
  };

  const handleSave = () => {
    if (!isScrewType && !validateGrams(grams)) return;
    const fields: Partial<DatabaseRowType> = {};
    const descTrimmed = itemDesc.trim().toUpperCase();
    if (descTrimmed && descTrimmed !== (record.itemDescription || '').toUpperCase()) fields.itemDescription = descTrimmed;
    if (mop !== record.modeOfPayment) fields.modeOfPayment = mop;
    if (!isScrewType) {
      const gramsNum = parseFloat(grams);
      if (!isNaN(gramsNum) && gramsNum !== record.grams) fields.grams = gramsNum;
    }
    const currentFreeSf = String(record.freeSf).toLowerCase() === 'true';
    const currentPromoSf = isPromoSf(record) ? String(record.freeSf) : '';
    if (freeSf !== currentFreeSf || promoSfVal !== currentPromoSf) {
      if (promoSfVal) (fields as Record<string, unknown>).freeSf = promoSfVal;
      else fields.freeSf = freeSf ? 'TRUE' : '';
    }
    const newAddCharge = addChargeEnabled && addChargeAmount ? `ADDCHARGE:${addChargeCurrency}:${addChargeAmount}` : '';
    if (newAddCharge !== (record.additionalCharges ?? '')) fields.additionalCharges = newAddCharge;
    onSave(fields);
  };

  return (
    <div className="mt-2 space-y-2 border-t border-border/40 pt-2">
      <div className="flex flex-col gap-1.5">
        <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Item Description</label>
        <Input value={itemDesc} onChange={e => setItemDesc(e.target.value)} className="h-7 text-xs bg-background border-border uppercase" placeholder="e.g. GOLD RING 18K" />
      </div>
      <div className="flex flex-col gap-1.5">
        <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Mode of Payment</label>
        <Select value={mop} onValueChange={setMop}>
          <SelectTrigger className="h-7 text-xs bg-background border-border"><SelectValue placeholder="Select MOP..." /></SelectTrigger>
          <SelectContent className="bg-popover border-border">
            {getOptions('modeOfPayment').map(opt => <SelectItem key={opt} value={opt} className="text-xs">{opt}</SelectItem>)}
          </SelectContent>
        </Select>
      </div>
      {!isScrewType && (
        <div className="flex flex-col gap-1.5">
          <label className="text-[10px] text-muted-foreground uppercase tracking-wide">Grams</label>
          <Input
            value={grams}
            onChange={e => { setGrams(e.target.value); validateGrams(e.target.value); }}
            type="number" step="0.01" min="0"
            className={`h-7 text-xs bg-background ${gramsError ? 'border-destructive' : 'border-border'}`}
            placeholder="e.g. 1.71"
          />
          {gramsError && <p className="text-[10px] text-destructive">{gramsError}</p>}
        </div>
      )}
      <div className="flex items-center justify-between bg-muted/30 rounded-lg px-3 py-2 border border-border/40">
        <div><p className="text-xs font-medium">Free Shipping</p><p className="text-[10px] text-muted-foreground">Override SF to AED 0</p></div>
        <Switch checked={freeSf} onCheckedChange={v => { setFreeSf(v); if (v) setPromoSfVal(''); }} className="data-[state=checked]:bg-primary" />
      </div>
      <div className="rounded-lg border border-warning/30 bg-warning/5 px-3 py-2 space-y-1.5">
        <div className="flex items-center justify-between">
          <div><p className="text-xs font-medium text-warning">Promo SF</p><p className="text-[10px] text-muted-foreground">Set a discounted shipping fee</p></div>
          <Switch checked={!!promoSfVal} onCheckedChange={v => { if (!v) setPromoSfVal(''); else setFreeSf(false); }} className="data-[state=checked]:bg-warning" />
        </div>
        {!!promoSfVal && (
          <div className="flex items-center gap-1.5">
            <Select value={promoSfCurrency} onValueChange={v => { setPromoSfCurrency(v); setPromoSfVal(`PROMO:${v}:${promoSfAmount}`); }}>
              <SelectTrigger className="h-7 w-16 text-xs bg-background border-warning/40"><SelectValue /></SelectTrigger>
              <SelectContent className="bg-popover border-border">
                <SelectItem value="AED" className="text-xs">AED</SelectItem>
                <SelectItem value="PHP" className="text-xs">PHP</SelectItem>
                <SelectItem value="USD" className="text-xs">USD</SelectItem>
              </SelectContent>
            </Select>
            <Input type="number" value={promoSfAmount} onChange={e => { setPromoSfAmount(e.target.value); setPromoSfVal(`PROMO:${promoSfCurrency}:${e.target.value}`); }} className="h-7 text-xs flex-1 bg-background border-warning/40" placeholder="e.g. 20" />
          </div>
        )}
      </div>
      <div className="rounded-lg border border-info/30 bg-info/5 px-3 py-2 space-y-1.5">
        <div className="flex items-center justify-between">
          <div><p className="text-xs font-medium text-info">Additional Charges</p><p className="text-[10px] text-muted-foreground">Extra fee on top of price</p></div>
          <Switch checked={addChargeEnabled} onCheckedChange={v => setAddChargeEnabled(v)} className="data-[state=checked]:bg-info" />
        </div>
        {addChargeEnabled && (
          <div className="flex items-center gap-1.5">
            <Select value={addChargeCurrency} onValueChange={v => setAddChargeCurrency(v)}>
              <SelectTrigger className="h-7 w-16 text-xs bg-background border-info/40"><SelectValue /></SelectTrigger>
              <SelectContent className="bg-popover border-border">
                <SelectItem value="AED" className="text-xs">AED</SelectItem>
                <SelectItem value="PHP" className="text-xs">PHP</SelectItem>
                <SelectItem value="USD" className="text-xs">USD</SelectItem>
              </SelectContent>
            </Select>
            <Input type="number" value={addChargeAmount} onChange={e => setAddChargeAmount(e.target.value)} className="h-7 text-xs flex-1 bg-background border-info/40" placeholder="e.g. 50" />
          </div>
        )}
      </div>
      <div className="flex gap-2">
        <Button size="sm" className="h-7 text-xs flex-1" onClick={handleSave} disabled={saving}><Check className="h-3 w-3 mr-1" /> Save</Button>
        <Button size="sm" variant="outline" className="h-7 text-xs flex-1" onClick={onCancel} disabled={saving}><X className="h-3 w-3 mr-1" /> Cancel</Button>
      </div>
    </div>
  );
}

// ─── Dispatch Note Input ──────────────────────────────────────────────────────
function NoteInput({ onAdd, onCancel, saving }: { onAdd: (text: string) => void; onCancel: () => void; saving: boolean }) {
  const [text, setText] = useState('');
  const submit = () => {
    const t = text.trim();
    if (!t) return;
    onAdd(t);
  };
  return (
    <div className="mt-2 space-y-1.5 border-t border-attention/30 pt-2">
      <Textarea
        value={text}
        onChange={e => setText(e.target.value)}
        placeholder="Add a dispatch note..."
        className="text-xs bg-attention/5 border-attention/30 resize-none h-16 placeholder:text-muted-foreground/50"
        autoFocus
        onKeyDown={e => { if (e.key === 'Enter' && e.ctrlKey) submit(); if (e.key === 'Escape') onCancel(); }}
      />
      <p className="text-[9px] text-muted-foreground">Ctrl+Enter to save · Escape to cancel</p>
      <div className="flex gap-1.5">
        <Button size="sm" className="h-6 text-[10px] flex-1 bg-attention hover:bg-attention text-black" onClick={submit} disabled={saving || !text.trim()}>
          <Check className="h-3 w-3 mr-1" /> Add Note
        </Button>
        <Button size="sm" variant="outline" className="h-6 text-[10px]" onClick={onCancel} disabled={saving}><X className="h-3 w-3" /></Button>
      </div>
    </div>
  );
}

// ─── Sticky Note Display ──────────────────────────────────────────────────────
function StickyNotes({ notes }: { notes: ParsedNote[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="space-y-1.5 mt-1.5">
      {notes.map((note, i) => (
        <div key={i} className="rounded-md border border-attention/40 bg-attention/10 px-2.5 py-1.5">
          <div className="flex items-center gap-1 mb-0.5">
            <StickyNote className="h-2.5 w-2.5 text-attention" />
            <span className="text-[9px] font-bold text-attention">{note.author}</span>
            <span className="text-[9px] text-muted-foreground ml-auto">{note.time}</span>
          </div>
          <p className="text-[11px] text-foreground leading-snug">{note.text}</p>
        </div>
      ))}
    </div>
  );
}

// ─── Main Card ────────────────────────────────────────────────────────────────
function DispatchClientCard({ minerName, records, allRecords, onUpdate, userEmail, clientMilestones, selectedIds, onSelect, highlight, onRefresh, money, alsoUnder, confirmSameCustomer, onSaveTogether }: Props) {
  const [isExpanded, setIsExpanded] = useState(false);
  // Items whose details (fees, history, notes) are shown.
  const [openItems, setOpenItems] = useState<Set<number>>(new Set());
  const toggleItem = useCallback((id: number) => {
    setOpenItems(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);
  const q = (highlight ?? '').trim().toLowerCase();
  const isHit = useCallback((r: DatabaseRowType) => !!q && [r.itemDescription, r.orderId, r.pureWeight]
    .some(v => v != null && String(v).toLowerCase().includes(q)), [q]);
  // Searching opens the card so the highlighted items are in view.
  useEffect(() => {
    if (q && records.some(isHit)) setIsExpanded(true);
  }, [q, records, isHit]);
  // Newest order date first; one group per date.
  const itemsByDay = useMemo(() => {
    const t = (r: DatabaseRowType) => (r.dateOfLive ? parseDateRobust(r.dateOfLive)?.getTime() : undefined) ?? 0;
    const groups = new Map<string, DatabaseRowType[]>();
    for (const r of [...records].sort((a, b) => t(b) - t(a))) {
      const day = formatDate(r.dateOfLive);
      if (!groups.has(day)) groups.set(day, []);
      groups.get(day)!.push(r);
    }
    return [...groups];
  }, [records]);
  const [showInvoice, setShowInvoice] = useState(false);
  const [cancelRecord, setCancelRecord] = useState<DatabaseRowType | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  // The cancelled / returned status picked (Cancelled, Returned Item…), saved as picked.
  const [cancelStatus, setCancelStatus] = useState('Cancelled');
  const [resetKeys, setResetKeys] = useState<Record<number, number>>({});
  const [showHistory, setShowHistory] = useState(false);
  const [splitRecord, setSplitRecord] = useState<DatabaseRowType | null>(null);

  // Inline name editing
  const [editingName, setEditingName] = useState(false);
  const [nameValue, setNameValue] = useState(minerName);
  const [savingName, setSavingName] = useState(false);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // Per-item editing
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [savingItemId, setSavingItemId] = useState<number | null>(null);

  // Per-item note inputs
  const [addingNoteId, setAddingNoteId] = useState<number | null>(null);
  const [savingNoteId, setSavingNoteId] = useState<number | null>(null);

  // Optimistic local overrides: record id → partial fields applied optimistically
  const [localOverrides, setLocalOverrides] = useState<Map<number, Partial<DatabaseRowType>>>(new Map());

  // Sequential update queue per record id
  const updateQueues = useRef<Map<number, Promise<void>>>(new Map());

  const getEffective = useCallback((record: DatabaseRowType): DatabaseRowType => {
    const ov = localOverrides.get(record.id);
    return ov ? { ...record, ...ov } : record;
  }, [localOverrides]);

  // Enqueue update: apply optimistically, chain for sequential processing, rollback on failure
  const queueUpdate = useCallback(async (
    record: DatabaseRowType,
    fields: Partial<DatabaseRowType>,
  ): Promise<void> => {
    const id = record.id;
    const snapshot = localOverrides.get(id);

    // Optimistic apply
    setLocalOverrides(prev => {
      const next = new Map(prev);
      next.set(id, { ...(prev.get(id) || {}), ...fields });
      return next;
    });

    const prev = updateQueues.current.get(id) ?? Promise.resolve();
    const next = prev.then(async () => {
      try {
        await onUpdate(id, fields);
        // Success: clear the override (server is now source of truth)
        setLocalOverrides(m => { const n = new Map(m); n.delete(id); return n; });
      } catch {
        // Rollback
        setLocalOverrides(m => {
          const n = new Map(m);
          if (snapshot) n.set(id, snapshot); else n.delete(id);
          return n;
        });
        toast.error('Save failed — changes reverted', { icon: '↩️' });
      }
    });
    updateQueues.current.set(id, next);
    return next;
  }, [onUpdate, localOverrides]);

  const first = records[0];
  const contact = latestContact(records);
  const deliverySummary = getDeliverySummary(records);
  // Order dates on this card, e.g. "Ordered Sep 26 – Sep 30", so a card filed
  // under its latest (or shipped) date still shows when each item was ordered.
  const orderedRange = useMemo(() => orderedRangeLabel(records), [records]);
  const { isCompact } = useCompactMode();

  // Milestone computation — use pre-computed if available, fallback to local
  const clientMilestone = useMemo(() => {
    const customerId = first?.customerId?.trim();
    if (!customerId) return null;
    if (clientMilestones) return clientMilestones.get(customerId) ?? null;
    const milestones = computeClientMilestones(allRecords);
    return milestones.get(customerId) ?? null;
  }, [first?.customerId, allRecords, clientMilestones]);
  // The suki card replaces the old milestone gifts.
  const suki = useSuki();
  const milestoneAlert = clientMilestone && !suki ? getMilestoneAlert(clientMilestone.qualifyingCount) : null;
  const milestoneBadge = clientMilestone && !suki ? getMilestoneBadge(clientMilestone.qualifyingCount) : null;

  const handleStatusChange = async (record: DatabaseRowType, newStatus: string) => {
    setResetKeys(prev => ({ ...prev, [record.id]: (prev[record.id] || 0) + 1 }));
    // Cancelled or returned: ask for the reason first (the liver sees it).
    if (fulfilmentStage(newStatus) === 'excluded') { setCancelReason(''); setCancelStatus(newStatus); setCancelRecord(record); return; }
    // Dispatch / Delivered dates fill in on their own for any shipping status
    // (Shipment International, couriers…), never overwriting one already set.
    // The same customer under another page / liver: ask to move those too, in the same save.
    const extra = confirmSameCustomer ? await confirmSameCustomer([getEffective(record)], newStatus, records.map(r => r.id)) : [];
    if (extra === null) return;
    if (extra.length && onSaveTogether) { await onSaveTogether([getEffective(record), ...extra], newStatus); return; }
    const fields: Partial<DatabaseRowType> = { status: newStatus, ...autoStageDates(getEffective(record), newStatus) };
    if (userEmail) {
      const timestamp = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
      const newEntry = `[${newStatus} by ${userEmail.split('@')[0]} on ${timestamp}]`;
      fields.auditTrail = record.auditTrail ? `${record.auditTrail} ${newEntry}` : newEntry;
    }
    await queueUpdate(record, fields);
    toast.success(`Status: ${newStatus}`);
  };

  const copyName = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(minerName.trim())
      .then(() => toast.success(`Copied: ${minerName.trim()}`))
      .catch(() => toast.error('Could not copy the name'));
  };

  const startEditName = (e: React.MouseEvent) => {
    e.stopPropagation();
    setNameValue(minerName);
    setEditingName(true);
    setTimeout(() => nameInputRef.current?.focus(), 50);
  };

  const cancelEditName = (e?: React.MouseEvent) => { e?.stopPropagation(); setEditingName(false); setNameValue(minerName); };

  const saveEditName = async (e?: React.MouseEvent) => {
    e?.stopPropagation();
    const trimmed = nameValue.trim();
    if (!trimmed || trimmed === minerName) { cancelEditName(); return; }
    setSavingName(true);
    try {
      await Promise.all(records.map(r => onUpdate(r.id, { minerName: trimmed })));
      toast.success(`Name updated to "${trimmed}"`);
      setEditingName(false);
    } catch { toast.error('Failed to update name'); }
    finally { setSavingName(false); }
  };

  const handleItemSave = async (record: DatabaseRowType, fields: Partial<DatabaseRowType>) => {
    if (Object.keys(fields).length === 0) { setEditingItemId(null); return; }
    setSavingItemId(record.id);
    try {
      await queueUpdate(record, fields);
      toast.success('Item updated');
      setEditingItemId(null);
    } catch { /* error handled in queueUpdate */ }
    finally { setSavingItemId(null); }
  };

  const handleAddNote = async (record: DatabaseRowType, text: string) => {
    setSavingNoteId(record.id);
    const author = userEmail ? userEmail.split('@')[0] : 'Dispatch';
    const effective = getEffective(record);
    const newRemarks = buildNoteAppend(effective.liverAdminRemarks, author, text);
    try {
      await queueUpdate(record, { liverAdminRemarks: newRemarks });
      toast.success('Note added');
      setAddingNoteId(null);
    } catch { /* handled in queueUpdate */ }
    finally { setSavingNoteId(null); }
  };

  const cardIds = records.map(r => r.id);
  const cardTicked = !!selectedIds && cardIds.length > 0 && cardIds.every(id => selectedIds.has(id));
  const cardPartly = !!selectedIds && !cardTicked && cardIds.some(id => selectedIds.has(id));
  // Invoice: all of this customer's items, opened on this card's box (the other boxes are one click away).
  const customerRecords = allRecords.filter(r => r.minerName?.trim().toLowerCase() === minerName.trim().toLowerCase());

  return (
    <div className="mb-3 rounded-xl border border-border bg-card overflow-hidden">
      <div className="flex items-stretch border-b border-border/50">
      {onSelect && (
        <label className="flex items-center pl-3 cursor-pointer" title="Select all items of this card">
          <Checkbox
            checked={cardTicked ? true : cardPartly ? 'indeterminate' : false}
            onCheckedChange={v => onSelect(cardIds, v === true)}
          />
        </label>
      )}
      <button
        className="flex-1 min-w-0 px-4 py-2.5 flex items-center justify-between text-left focus:outline-none"
        onClick={() => setIsExpanded(prev => !prev)}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-0.5">
            {editingName ? (
              <div className="flex items-center gap-1.5 flex-1" onClick={e => e.stopPropagation()}>
                <Input ref={nameInputRef} value={nameValue} onChange={e => setNameValue(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveEditName(); if (e.key === 'Escape') cancelEditName(); }}
                  className="h-7 text-sm font-cinzel bg-background border-primary/50 text-primary w-full max-w-[220px]" disabled={savingName} />
                <button onClick={saveEditName} disabled={savingName} className="text-success hover:text-success transition-colors"><Check className="h-4 w-4" /></button>
                <button onClick={cancelEditName} className="text-muted-foreground hover:text-foreground transition-colors"><X className="h-4 w-4" /></button>
              </div>
            ) : (
              <>
                <span className="font-cinzel text-sm text-primary">{minerName}</span>
                <button className="shrink-0 text-muted-foreground hover:text-primary transition-colors" title="Copy name" onClick={copyName}><Copy className="h-3 w-3" /></button>
                <button className="shrink-0 text-muted-foreground hover:text-primary transition-colors" title="Edit customer name" onClick={startEditName}><Pencil className="h-3 w-3" /></button>
                {first?.customerId && (
                  <button className="shrink-0 text-muted-foreground hover:text-primary transition-colors" title="View Lifetime History" onClick={e => { e.stopPropagation(); setShowHistory(true); }}><History className="h-3.5 w-3.5" /></button>
                )}
                {first && <SukiBadge record={first} />}
                {milestoneBadge && (
                  <span className="text-[10px] font-bold bg-warning/20 text-warning px-1.5 py-0.5 rounded-full">{milestoneBadge}</span>
                )}
                {alsoUnder && alsoUnder.length > 0 && (
                  <span
                    className="inline-flex items-center gap-1 text-[10px] font-bold bg-attention/15 text-attention border border-attention/40 px-1.5 py-0.5 rounded-full"
                    title={`${minerName.trim()} also has items under ${alsoUnder.map(a => `${a.group} (${a.count})`).join(', ')} in this box. Move them together so none are left behind.`}
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    Also under {alsoUnder.map(a => `${a.group} · ${a.count} item${a.count !== 1 ? 's' : ''}`).join(', ')}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground mt-0.5">
            <span>{records.length} item{records.length !== 1 ? 's' : ''}</span>
            {records.some(r => /\bpull\s?out\b/i.test(r.status || '')) && (
              <Badge variant="outline" className="text-[10px]">For Pullout</Badge>
            )}
            {orderedRange && <span>{orderedRange}</span>}
            {!isCompact && <span className={deliverySummary.startsWith('🔴') ? 'text-destructive font-medium' : ''}>{deliverySummary}</span>}
            {!isCompact && first?.liverName && <span className="flex items-center gap-1"><Upload className="h-3 w-3" />{first.liverName}</span>}
            {contact.phone && <span className="flex items-center gap-1"><Phone className="h-3 w-3" />{contact.phone}</span>}
            {contact.address && <span className="flex items-center gap-1 truncate max-w-[240px]" title={contact.address}><MapPin className="h-3 w-3 shrink-0" />{contact.address}</span>}
          </div>
          {money && <MoneySummary money={money} inline className="sm:hidden mt-1" />}
        </div>
        <div className="flex items-center gap-2 ml-2 shrink-0">
          {money && <MoneySummary money={money} className="mr-1 hidden sm:block" />}
          <Button variant="outline" size="sm" className="border-primary/40 text-primary text-xs h-7" onClick={e => { e.stopPropagation(); setShowInvoice(true); }}>
            <FileText className="h-3 w-3 mr-1" /> Invoice
          </Button>
          <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`} />
        </div>
      </button>
      </div>

      {isExpanded && (
        <div className="px-3 py-2 space-y-2 animate-in fade-in slide-in-from-top-2 duration-200">
          {/* Milestone Alert Banner */}
          {milestoneAlert && (
            <div className="flex items-center gap-2 bg-warning/15 border border-warning/40 rounded-lg px-3 py-2 animate-pulse">
              <Gift className="h-4 w-4 text-warning shrink-0" />
              <p className="text-xs font-bold text-warning">{milestoneAlert}</p>
            </div>
          )}
          {suki && first && orderBox(first) === 'pickup' && <SukiPickupHint records={records} />}
          {/* Newest first, under one divider per order date, so an item is easy to find. */}
          {itemsByDay.map(([day, items]) => (
            <div key={day}>
              <div className="flex items-center gap-2 pt-1.5 pb-1">
                <span className="text-xs font-semibold text-foreground">{day === '—' ? 'No order date' : `Ordered ${day}`}</span>
                <span className="text-xs text-muted-foreground">· {items.length} item{items.length !== 1 ? 's' : ''}</span>
                <div className="h-px flex-1 bg-border" />
              </div>
              <div className="rounded-lg border border-border divide-y divide-border bg-background">
          {items.map(record => {
            const effective = getEffective(record);
            const givenToShopMode = isGivenToShopMode(effective);
            const latestAudit = effective.auditTrail ? effective.auditTrail.split(/(?=\[)/).pop() : null;
            const dispatchAllowed = canDispatch(effective);
            const isScrewType = (effective.category || '').toLowerCase().includes('screw type');
            const isEditingThis = editingItemId === record.id;
            const isAddingNote = addingNoteId === record.id;
            const { remarks, notes } = parseNotes(effective.liverAdminRemarks);
            const detailsOpen = openItems.has(record.id) || isEditingThis || isAddingNote;
            const hit = isHit(effective);

            return (
              <div key={record.id} className={`px-2.5 py-2 ${hit ? 'bg-warning/15 ring-2 ring-inset ring-warning' : ''}`}>
                <div className="flex items-center gap-2.5">
                  {onSelect && (
                    <Checkbox
                      className="h-5 w-5 shrink-0"
                      checked={!!selectedIds?.has(record.id)}
                      onCheckedChange={v => onSelect([record.id], v === true)}
                    />
                  )}
                  <button className="flex-1 min-w-0 text-left" onClick={() => toggleItem(record.id)} title="Show details">
                    <p className="text-sm font-semibold text-foreground truncate">{effective.itemDescription || '—'}</p>
                    <p className="text-xs text-muted-foreground truncate">
                      {isScrewType ? `${getQty(effective)} PCS` : (effective.grams ? `${effective.grams}g` : 'PC')}
                      {effective.category ? ` · ${effective.category}` : ''}
                      {effective.modeOfPayment ? ` · ${effective.modeOfPayment}` : ''}
                    </p>
                  </button>
                  {!dispatchAllowed && !givenToShopMode && (
                    <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-5 hidden sm:flex items-center gap-1 shrink-0">
                      <AlertTriangle className="h-2.5 w-2.5" /> Balance
                    </Badge>
                  )}
                  {notes.length > 0 && (
                    <span className="flex items-center gap-0.5 text-attention text-xs shrink-0" title={`${notes.length} dispatch note${notes.length !== 1 ? 's' : ''}`}>
                      <StickyNote className="h-3.5 w-3.5" />{notes.length}
                    </span>
                  )}
                  <span className="shrink-0"><StatusBadge status={effective.status} /></span>
                  {effective.status !== 'Cancelled' && (
                    <Select key={`status-${record.id}-${resetKeys[record.id] || 0}`} onValueChange={v => handleStatusChange(record, v)}>
                      <SelectTrigger className="h-8 text-xs w-[130px] sm:w-[160px] bg-background border-border shrink-0"><SelectValue placeholder="Set status..." /></SelectTrigger>
                      <SelectContent className="bg-popover border-border">
                        {(() => {
                          // Exactly the Dispatch list from Settings → Dropdown Options
                          // (not the item's own current status, so removed statuses stay removed).
                          const list = getEffectiveStatuses('dispatch');
                          const opts = givenToShopMode && !list.some(x => /^given to shop$/i.test(x)) ? ['Given to Shop', ...list] : list;
                          return opts.map((s) => (
                            <SelectItem
                              key={s}
                              value={s}
                              className={`text-xs font-medium ${/cancel/i.test(s) ? 'text-destructive' : 'text-foreground'}`}
                            >
                              {s}{/^(dispatched|delivered)$/i.test(s) && !dispatchAllowed ? ' (Balance Pending)' : ''}
                            </SelectItem>
                          ));
                        })()}
                      </SelectContent>
                    </Select>
                  )}
                  <button className="shrink-0 text-muted-foreground hover:text-foreground p-1" onClick={() => toggleItem(record.id)} title={detailsOpen ? 'Hide details' : 'Show details'}>
                    <ChevronDown className={`h-4 w-4 transition-transform ${detailsOpen ? 'rotate-180' : ''}`} />
                  </button>
                </div>

                {/* Details: one tap away instead of always shown. */}
                {detailsOpen && (
                <div className={`mt-2 space-y-1.5 ${onSelect ? 'pl-7' : ''}`}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <Truck className="h-3 w-3" />
                    <span>SF: AED {calcShippingFee(effective).toFixed(2)}</span>
                    {isFreeSf(effective) && <span className="text-primary">(FREE)</span>}
                    {isPromoSf(effective) && (() => { const p = getPromoSf(effective); return p ? <span className="text-warning">(PROMO {p.currency} {p.amount})</span> : null; })()}
                    {effective.additionalCharges && (effective.additionalCharges.startsWith('ADDCHARGE:') || effective.additionalCharges.startsWith('CHARGE:')) && (() => {
                      const parts = effective.additionalCharges.split(':');
                      return <span className="text-info">(+{parts[1]} {parts[2]})</span>;
                    })()}
                    {effective.additionalCharges?.includes('DISCOUNT:') && (
                      <span className="text-success">(Discount applied)</span>
                    )}
                    {effective.regions && <span>· {effective.regions}</span>}
                    {effective.source && <span className="border-l border-border/40 pl-2">📦 {effective.source}</span>}
                    {effective.orderId && <span className="border-l border-border/40 pl-2 font-mono">{effective.orderId}</span>}
                    <span className="ml-auto flex items-center gap-2">
                      {record.status === 'Outsource' && canSplitItem(record) && !isEditingThis && (
                        <button className="flex items-center gap-1 text-success hover:underline" onClick={() => setSplitRecord(record)}>
                          <Scissors className="h-3.5 w-3.5" /> Split
                        </button>
                      )}
                      {!isEditingThis && record.status !== 'Cancelled' && (
                        <button className="flex items-center gap-1 hover:text-primary" onClick={() => setEditingItemId(record.id)}>
                          <Pencil className="h-3.5 w-3.5" /> Edit MOP & grams
                        </button>
                      )}
                    </span>
                </div>

                {!dispatchAllowed && !givenToShopMode && (
                  <div className="flex items-center gap-1.5">
                    <Badge variant="destructive" className="text-[10px] px-1.5 py-0 h-5 flex items-center gap-1">
                      <AlertTriangle className="h-2.5 w-2.5" /> Balance Pending
                    </Badge>
                    <span className="text-xs text-muted-foreground">Paid: AED {roundPrice(calcTotalPaid(effective)).toLocaleString('en-US')} / {roundPrice(calcItemPriceAED(effective) + calcCCFee(effective)).toLocaleString('en-US')}</span>
                  </div>
                )}

                {remarks && (
                  <p className="text-xs text-muted-foreground italic">Remarks: {remarks}</p>
                )}

                {latestAudit && (
                  <p className="text-[10px] text-muted-foreground truncate flex items-center gap-1" title={effective.auditTrail}>
                    <History className="h-2.5 w-2.5 shrink-0" />{latestAudit}
                  </p>
                )}

                <StickyNotes notes={notes} />

                {!isAddingNote && !isEditingThis && record.status !== 'Cancelled' && (
                  <button
                    className="flex items-center gap-1 text-xs text-attention/80 hover:text-attention transition-colors"
                    onClick={() => { setAddingNoteId(record.id); setEditingItemId(null); }}
                  >
                    <Plus className="h-3 w-3" />
                    Add dispatch note
                  </button>
                )}

                {isAddingNote && (
                  <NoteInput
                    saving={savingNoteId === record.id}
                    onAdd={text => handleAddNote(record, text)}
                    onCancel={() => setAddingNoteId(null)}
                  />
                )}

                {isEditingThis && (
                  <ItemEditRow
                    record={effective}
                    saving={savingItemId === record.id}
                    onSave={fields => handleItemSave(record, fields)}
                    onCancel={() => setEditingItemId(null)}
                  />
                )}
                </div>
                )}
              </div>
            );
          })}
              </div>
            </div>
          ))}
        </div>
      )}

      {showInvoice && (
        <InvoiceModal
          records={customerRecords}
          accountRecords={allRecords}
          initialBox={first ? orderBox(first) : undefined}
          onClose={() => setShowInvoice(false)}
        />
      )}
      {splitRecord && (
        <SplitItemDialog record={splitRecord} onClose={() => setSplitRecord(null)} onComplete={() => onRefresh?.()} />
      )}
      {showHistory && first?.customerId && (
        <CustomerHistoryModal customerId={first.customerId} minerName={minerName} allRecords={allRecords} onClose={() => setShowHistory(false)} />
      )}

      <AlertDialog open={!!cancelRecord} onOpenChange={() => setCancelRecord(null)}>
        <AlertDialogContent className="bg-card border-border">
          <AlertDialogHeader>
            <AlertDialogTitle>{/^cancel/i.test(cancelStatus) ? 'Cancel this item?' : `Set this item to ${cancelStatus}?`}</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone from the app.</AlertDialogDescription>
          </AlertDialogHeader>
          <CancelReasonField value={cancelReason} onChange={setCancelReason} />
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" onClick={async () => {
              if (cancelRecord) {
                await queueUpdate(cancelRecord, { status: cancelStatus, cancelReason: cancelReason.trim() });
                toast.success(cancelStatus);
                setCancelRecord(null);
              }
            }}>{/^cancel/i.test(cancelStatus) ? 'Cancel Item' : `Set to ${cancelStatus}`}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export default memo(DispatchClientCard, (prev, next) => {
  if (prev.minerName !== next.minerName) return false;
  if (prev.records.length !== next.records.length) return false;
  for (let i = 0; i < prev.records.length; i++) {
    if (prev.records[i] !== next.records[i]) return false;
  }
  if (prev.allRecords !== next.allRecords) return false;
  if (prev.clientMilestones !== next.clientMilestones) return false;
  if (prev.onSelect !== next.onSelect) return false;
  if (prev.highlight !== next.highlight) return false;
  if (prev.confirmSameCustomer !== next.confirmSameCustomer || prev.onSaveTogether !== next.onSaveTogether) return false;
  if (JSON.stringify(prev.alsoUnder ?? []) !== JSON.stringify(next.alsoUnder ?? [])) return false;
  // Re-render when one of this card's ticks changes.
  if (prev.records.some(r => !!prev.selectedIds?.has(r.id) !== !!next.selectedIds?.has(r.id))) return false;
  return true;
});
