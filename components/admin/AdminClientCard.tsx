"use client";

import { SukiRateNotice } from '@/components/suki/SukiBits';
import { getRequirePaymentForPullout, isPulloutStatus } from '@/lib/appConfig';
import { useState, memo, useMemo, useEffect, useRef, useCallback } from 'react';
import { useCompactMode } from '@/lib/compactMode';
import { ChevronDown, FileText, MapPin, Upload, History, Copy, Check, AlertTriangle, Loader2, Layers } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';
import { DatabaseRowType } from '@/types';
import { isOverdue, calcItemPriceAED, calcTotalPaid, calcGroupBalance } from '@/lib/calculations';
import { formatDate, getLocationFromRegion } from '@/lib/formatters';
import { getEffectiveStatuses } from '@/lib/statusRegistry';
import { getOptions } from '@/lib/optionsConfig';
import { getPhpRate, setPhpRate, setSilverSellRate, setSilverBrandedSellRate, hasRatesSnapshotForDate } from '@/lib/ratesStore';
import StatusBadge from '@/components/StatusBadge';
import AdminItemRow from './AdminItemRow';
import RememberedTag from '@/components/RememberedTag';
import { rememberedFieldsOf } from '@/lib/customerMemory';
import PhpRateDialog from './PhpRateDialog';
import InvoiceModal from '@/components/InvoiceModal';
import GroupDownpaymentSection from './GroupDownpaymentSection';
import CustomerHistoryModal from '@/components/CustomerHistoryModal';
import CancelReasonField from '@/components/CancelReasonField';
import { fulfilmentStage, dayKey } from '@/lib/fulfilment';
import { adminBucket, adminPageName } from '@/lib/adminBuckets';
import { useSameCustomerCheck } from '@/components/SameCustomerCheck';
import { otherPagesOf, personKeyOf } from '@/lib/sameCustomer';

const nameKeyOf = personKeyOf(undefined);
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';

interface Props {
  minerName: string;
  records: DatabaseRowType[];
  allRecords: DatabaseRowType[];
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  onBulkUpdate?: (updates: { rowId: number; fields: Partial<DatabaseRowType> }[]) => Promise<void>;
  userEmail?: string;
  /** Reloads the sheet (quiet = no loading screen), e.g. after an item is split. */
  onRefresh?: (quiet?: boolean) => void;
  /** Open on first show (the Admin inbox shows one customer at a time). */
  defaultExpanded?: boolean;
}

/** The live day an item belongs to; the same day typed two ways is one day. */
function liveDay(r: DatabaseRowType): string {
  return dayKey(r.dateOfLive) || String(r.dateOfLive || '').trim() || 'Unknown Date';
}
const isIsoDay = (k: string) => /^\d{4}-\d{2}-\d{2}$/.test(k);

function isPinasRecord(r: DatabaseRowType) {
  return r.locationOfMiner === 'Pinas' || r.currency === 'PHP';
}

function AdminClientCard({ minerName, records, allRecords, onUpdate, onBulkUpdate, userEmail, onRefresh, defaultExpanded }: Props) {
  // An item whose name was a remembered misspelling, fixed on upload.
  const nameFixedFrom = useMemo(() => {
    for (const r of records) {
      if (!rememberedFieldsOf(r.auditTrail).has('minerName')) continue;
      const m = /\(name was ([^)]*)\)/.exec(String(r.auditTrail ?? ''));
      return m ? m[1].trim() : '';
    }
    return null;
  }, [records]);
  const [expanded, setExpanded] = useState(!!defaultExpanded);
  const [showInvoice, setShowInvoice] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [collapsedDates, setCollapsedDates] = useState<Record<string, boolean>>({});
  const [phpRateDialogDate, setPhpRateDialogDate] = useState<string | null>(null);
  const [phpRates, setPhpRates] = useState<Record<string, number>>({});
  const [copiedName, setCopiedName] = useState(false);
  const [bulkApplying, setBulkApplying] = useState<string | null>(null);
  // "Apply to all" with Cancelled / Returned asks for the reason first.
  const [bulkCancel, setBulkCancel] = useState<string | null>(null);
  const [bulkCancelReason, setBulkCancelReason] = useState('');
  const first = records[0];
  const overdueRecords = records.filter(isOverdue);
  const hasOverdue = overdueRecords.length > 0;

  // The latest items, read by the group-update helpers below. Item rows keep
  // the first helper they were given, so the helpers must not close over an
  // old list (a new item added to this card would otherwise be skipped).
  const recordsRef = useRef(records);
  recordsRef.current = records;

  // Oldest → newest, by the real day (not the text of the date).
  const uniqueDates = useMemo(() => {
    const days = [...new Set(records.map(liveDay))];
    return days.filter(isIsoDay).sort().concat(days.filter(d => !isIsoDay(d)));
  }, [records]);
  // The raw dates as typed, for the PHP rate lookups (stored per typed date).
  const rawDates = useMemo(() => [...new Set(records.map(r => r.dateOfLive).filter(Boolean) as string[])], [records]);

  const dateLabel = uniqueDates.length === 1
    ? formatDate(uniqueDates[0])
    : uniqueDates.length > 1
      ? `${formatDate(uniqueDates[0])} – ${formatDate(uniqueDates[uniqueDates.length - 1])}`
      : '—';

  // Quick balance summary for the collapsed header
  const quickSummary = useMemo(() => {
    const activeRecords = records.filter(r => {
      const s = (r.status || '').toLowerCase();
      return s !== 'cancelled' && s !== 'completed' && s !== 'delivered';
    });
    if (activeRecords.length === 0) return null;
    const totalValue = activeRecords.reduce((s, r) => s + calcItemPriceAED(r), 0);
    const totalPaid = activeRecords.reduce((s, r) => s + calcTotalPaid(r), 0);
    const totalOwed = Math.max(0, calcGroupBalance(activeRecords));
    return { totalValue: Math.round(totalValue), totalPaid: Math.round(totalPaid), totalOwed: Math.round(totalOwed) };
  }, [records]);

  const grouped = useMemo(() => {
    const map: Record<string, Record<string, Record<string, DatabaseRowType[]>>> = {};
    for (const r of records) {
      const date = liveDay(r);
      const liver = r.liverName?.trim().toUpperCase() || 'UNKNOWN LIVER';
      // A blank status (typed straight into the sheet) is Waiting for Details.
      const status = String(r.status || '').trim() || 'Waiting for Details';
      if (!map[date]) map[date] = {};
      if (!map[date][liver]) map[date][liver] = {};
      if (!map[date][liver][status]) map[date][liver][status] = [];
      map[date][liver][status].push(r);
    }
    return map;
  }, [records]);

  // Newest date first
  const sortedDates = Object.keys(grouped).sort((a, b) => {
    if (isIsoDay(a) !== isIsoDay(b)) return isIsoDay(a) ? -1 : 1;
    return b.localeCompare(a);
  });

  const toggleDate = (date: string) =>
    setCollapsedDates(prev => ({ ...prev, [date]: !prev[date] }));

  const sendUpdates = useCallback(async (updates: { rowId: number; fields: Partial<DatabaseRowType> }[]) => {
    if (updates.length === 0) return;
    if (onBulkUpdate) await onBulkUpdate(updates);
    else for (const u of updates) await onUpdate(u.rowId, u.fields);
  }, [onBulkUpdate, onUpdate]);

  // Sets the fields on every item in this card, in ONE request.
  const handleGroupUpdate = useCallback(async (fields: Partial<DatabaseRowType>) => {
    await sendUpdates(recordsRef.current.map((r) => ({ rowId: r.id, fields })));
  }, [sendUpdates]);

  // Mode of Payment read from the remarks ("TABBY APPROVED"…) fills only the
  // items that have none yet; one already chosen by hand is never replaced.
  const fillMissingMop = useCallback(async (fields: Partial<DatabaseRowType>) => {
    await sendUpdates(recordsRef.current.filter(r => !String(r.modeOfPayment || '').trim()).map((r) => ({ rowId: r.id, fields })));
  }, [sendUpdates]);

  // Sets the fields on every item of one live day (the invoice # is per day).
  const handleDayUpdate = useCallback(async (day: string, fields: Partial<DatabaseRowType>) => {
    await sendUpdates(recordsRef.current.filter(r => liveDay(r) === day).map((r) => ({ rowId: r.id, fields })));
  }, [sendUpdates]);

  // Bulk-set a field on EVERY item in this client's card (unconditional overwrite).
  const bulkApplyAll = async (fields: Partial<DatabaseRowType>, label: string) => {
    if (bulkApplying) return;
    setBulkApplying(label);
    try {
      if (onBulkUpdate) {
        // One batched request for every row — no per-row round-trips or delays.
        await onBulkUpdate(records.map((r) => ({ rowId: r.id, fields })));
      } else {
        for (const r of records) await onUpdate(r.id, fields);
      }
      toast.success(`Set ${label} on all ${records.length} items.`);
    } catch {
      toast.error(`Could not set ${label} on all items — please try again.`);
    } finally {
      setBulkApplying(null);
    }
  };

  // The same customer under another page / liver (MAI MAI under 3RD and AMBIE):
  // a status change here asks to bring those items along, in the same save.
  const { confirm: confirmSameCustomer, dialog: sameCustomerDialog } = useSameCustomerCheck(allRecords);
  // Only other pages are asked about: this page's other days have their own cards on purpose.
  const samePageIds = useCallback(() => {
    const k = nameKeyOf(minerName);
    const pages = new Set(records.map(r => adminPageName(r).toLowerCase()));
    return allRecords.filter(r => nameKeyOf(r.minerName) === k && pages.has(adminPageName(r).toLowerCase())).map(r => r.id);
  }, [allRecords, records, minerName]);
  const confirmForCard = useCallback((moving: DatabaseRowType[], status: string) => confirmSameCustomer(moving, status, samePageIds()), [confirmSameCustomer, samePageIds]);
  const alsoUnder = useMemo(() => otherPagesOf(allRecords, records, nameKeyOf, true), [allRecords, records]);

  /** Bulk status with the same checks as changing one item. */
  const bulkApplyStatus = async (status: string, cancelReason?: string) => {
    if (fulfilmentStage(status) === 'excluded' && cancelReason === undefined) {
      setBulkCancelReason('');
      setBulkCancel(status);
      return;
    }
    const extra = cancelReason !== undefined ? [] : await confirmForCard(records.filter(r => r.status !== status), status);
    if (extra === null) return;
    await applyStatusTo([...records, ...extra], status, cancelReason);
  };

  /** Saves one status on these items in one go, skipping any that aren't ready for it. */
  const applyStatusTo = async (list: DatabaseRowType[], status: string, cancelReason?: string) => {
    const fields: Partial<DatabaseRowType> = cancelReason !== undefined ? { status, cancelReason } : { status };
    const skipped: string[] = [];
    const ok = list.filter((r) => {
      if (r.status === status) return false;
      const dp = String(r.downpayment || '').trim();
      const hasDp = dp === 'acknowledged' || dp.toUpperCase() === 'EID' || parseFloat(dp) > 0 || (dp.toUpperCase().startsWith('CHARGE:') && parseFloat(dp.split(':')[2] || '0') > 0);
      if (!/cancel/i.test(status) && getRequirePaymentForPullout() && r.status === 'Waiting for Downpayment' && !hasDp) {
        skipped.push(`${r.itemDescription || r.orderId || '#' + r.id} (no downpayment)`); return false;
      }
      if (isPulloutStatus(status)) {
        if (!r.modeOfPayment) { skipped.push(`${r.itemDescription || '#' + r.id} (no Mode of Payment)`); return false; }
        if (r.locationOfMiner === 'Local' && !r.regions) { skipped.push(`${r.itemDescription || '#' + r.id} (no Region)`); return false; }
      }
      return true;
    });
    if (skipped.length) toast.error(`Skipped ${skipped.length}: ${skipped.slice(0, 4).join(', ')}${skipped.length > 4 ? '…' : ''}`);
    if (!ok.length) return;
    if (bulkApplying) return;
    setBulkApplying('status');
    try {
      if (onBulkUpdate) await onBulkUpdate(ok.map((r) => ({ rowId: r.id, fields })));
      else for (const r of ok) await onUpdate(r.id, fields);
      toast.success(`Set status "${status}" on ${ok.length} item${ok.length === 1 ? '' : 's'}.`);
    } catch {
      toast.error('Could not set the status on all items — please try again.');
    } finally {
      setBulkApplying(null);
    }
  };

  const handleCopyName = (e: React.MouseEvent) => {
    e.stopPropagation();
    navigator.clipboard.writeText(minerName).then(() => {
      setCopiedName(true);
      setTimeout(() => setCopiedName(false), 1500);
    });
  };

  useEffect(() => {
    if (!expanded) return;
    const hasPinas = records.some(isPinasRecord);
    if (!hasPinas) return;

    const loaded: Record<string, number> = {};
    for (const date of rawDates) {
      const r = getPhpRate(date);
      if (r !== null) loaded[date] = r;
    }
    setPhpRates(loaded);

    const pinasRecords = records.filter(isPinasRecord);
    const pinasDates = [...new Set(pinasRecords.map(r => r.dateOfLive).filter(Boolean) as string[])];
    const needsRate = pinasDates.find(d => !hasRatesSnapshotForDate(d));
    if (needsRate) setPhpRateDialogDate(needsRate);
  }, [expanded, records, rawDates]);

  const handleRateConfirm = (phpRate: number, silverRate?: number, silverBrandedRate?: number) => {
    if (!phpRateDialogDate) return;
    setPhpRate(phpRateDialogDate, phpRate);
    if (silverRate) setSilverSellRate(phpRateDialogDate, silverRate);
    if (silverBrandedRate) setSilverBrandedSellRate(phpRateDialogDate, silverBrandedRate);
    setPhpRates(prev => ({ ...prev, [phpRateDialogDate!]: phpRate }));
    setPhpRateDialogDate(null);
  };

  const invoicePhpRate = useMemo(() => {
    const pinasRecords = records.filter(isPinasRecord);
    if (pinasRecords.length === 0) return undefined;
    const date = pinasRecords[0].dateOfLive;
    if (!date) return undefined;
    return phpRates[date] ?? getPhpRate(date) ?? undefined;
  }, [records, phpRates]);

  // Liver/Admin remarks shown on the collapsed card so staff see the note
  // (e.g. "TABBY CARD, DUBAI, RIGGA APPROVED") without expanding.
  const remarksSummary = useMemo(() => {
    const all = records.map(r => (r.liverAdminRemarks || '').trim()).filter(Boolean);
    if (all.length === 0) return null;
    const unique = [...new Set(all)];
    return unique.length === 1 ? unique[0] : `${unique[0]} +${unique.length - 1} more`;
  }, [records]);

  // Any item with an invoice # unlocks the invoice (not only the first one).
  // Admin's card for an item, keyed as AdminPipeline groups them: section +
  // page + live day + client (an "Items on Hold" card spans days). Items that
  // have left Admin are a "card" of their own each.
  const cardKeyOf = useCallback((r: DatabaseRowType) => {
    const b = adminBucket(r, false);
    if (!b || b === 'review') return `row|${r.id}`;
    const page = adminPageName(r).toLowerCase();
    const name = r.minerName?.trim() || 'Unknown Client';
    return b === 'hold' ? `hold|${page}|${name}` : `${b}|${page}|${liveDay(r)}|${name}`;
  }, []);

  // Every item of this card, including any hidden by the search or the Needs
  // Action filter, so the invoice never leaves one out.
  const cardAll = useMemo(() => {
    if (!expanded || records.length === 0) return records;
    const own = cardKeyOf(records[0]);
    return allRecords.filter(r => cardKeyOf(r) === own);
  }, [expanded, records, allRecords, cardKeyOf]);

  // The invoice covers THIS card's items only (ken, 2026-10-06). The client's
  // cards before this one, by first live day then sheet row (undated last), go
  // in whole as earlier invoices, so shipping is charged once per client and
  // their credit carries over once, as on the Invoicing tab.
  const invoicePrior = useMemo(() => {
    if (!showInvoice || cardAll.length === 0) return [];
    const dayOf = (r: DatabaseRowType) => { const d = liveDay(r); return isIsoDay(d) ? d : '9999-99-99'; };
    const before = (a: DatabaseRowType, b: DatabaseRowType) => dayOf(a) < dayOf(b) || (dayOf(a) === dayOf(b) && a.id < b.id);
    const cardFirst = cardAll.reduce((m, r) => (before(r, m) ? r : m), cardAll[0]);
    const own = cardKeyOf(cardFirst);
    const name = minerName.trim().toLowerCase();
    const others = allRecords.filter(r =>
      cardKeyOf(r) !== own
      && (r.minerName?.trim() || 'Unknown Client').toLowerCase() === name
      && fulfilmentStage(r.status) !== 'excluded');
    // A card is earlier when its first item is: then all of it counts.
    const earlier = new Set(others.filter(r => before(r, cardFirst)).map(cardKeyOf));
    return others.filter(r => earlier.has(cardKeyOf(r)));
  }, [showInvoice, cardAll, allRecords, minerName, cardKeyOf]);

  const hasInvoiceNumber = records.some(r => String(r.pureWeight ?? '').trim() !== '');
  const { isCompact } = useCompactMode();

  return (
    <div className={`kt-lift mb-3 border overflow-hidden brand-left-bar rounded-md bg-card ${hasOverdue ? 'border-destructive/30' : 'border-border'}`}>
      {/* A div, not a button: it holds the copy / history buttons, and a
          button inside a button is invalid and misfires on some phones. */}
      <div
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        className="w-full text-left px-3 sm:px-4 py-3 flex items-center justify-between cursor-pointer"
        onClick={() => setExpanded(e => !e)}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); setExpanded(v => !v); } }}
      >
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 min-w-0">
            <span className="font-cinzel text-[13px] truncate text-primary min-w-0">{minerName}</span>
            <RememberedTag show={nameFixedFrom !== null} title={nameFixedFrom ? `Name spelling fixed automatically (was ${nameFixedFrom}). Please double-check.` : undefined} />
            {/* Copy name button */}
            <button
              type="button"
              onClick={handleCopyName}
              className="shrink-0 p-1 -m-1 text-muted-foreground hover:text-primary transition-colors"
              title="Copy client name"
              aria-label="Copy client name"
            >
              {copiedName ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
            </button>
            {alsoUnder.length > 0 && (
              <span
                className="shrink-0 inline-flex items-center gap-1 text-[10px] font-bold bg-attention/15 text-attention border border-attention/40 px-1.5 py-0.5 rounded-full"
                title={`${minerName.trim()} also has items still with Admin under ${alsoUnder.map(a => `${a.group} (${a.count})`).join(', ')}. Changing the status here offers to move them too.`}
              >
                <AlertTriangle className="h-2.5 w-2.5" />
                Also under {alsoUnder.map(a => `${a.group} · ${a.count}`).join(', ')}
              </span>
            )}
            {hasOverdue && (
              <span className="shrink-0 flex items-center gap-1 text-xs font-bold px-1.5 py-0.5 animate-pulse rounded-md text-destructive bg-destructive/10 border border-destructive/30">
                <AlertTriangle className="h-2.5 w-2.5" />
                {overdueRecords.length > 1 ? `${overdueRecords.length} OVERDUE` : 'NEEDS ATTENTION'}
              </span>
            )}
            {first?.customerId && (
              <button
                type="button"
                className="shrink-0 p-1 -m-1 text-muted-foreground hover:text-primary transition-colors"
                title="View Lifetime History"
                aria-label="View lifetime history"
                onClick={e => { e.stopPropagation(); setShowHistory(true); }}
              >
                <History className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {!isCompact && <span className="flex items-center gap-1"><MapPin className="h-3 w-3" />{first?.locationOfMiner || '—'}</span>}
            {!isCompact && first?.liverName && <span className="flex items-center gap-1"><Upload className="h-3 w-3" />{first.liverName}</span>}
            <span>{records.length} item{records.length !== 1 ? 's' : ''}</span>
          </div>
          {remarksSummary && (
            <p className="text-[11px] italic text-muted-foreground truncate mt-0.5" title={remarksSummary}>
              🗨 {remarksSummary}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-0.5">
            {!isCompact && <div className="text-[11px] text-primary/70 font-semibold">📅 {dateLabel}</div>}
            {/* Quick balance summary when collapsed */}
            {!expanded && quickSummary && quickSummary.totalOwed > 0 && (
              <div className="text-[10px] font-bold px-1.5 py-0.5 rounded-md text-warning bg-warning/10 border border-warning/20">
                AED {quickSummary.totalOwed.toLocaleString()} owed
              </div>
            )}
            {!expanded && quickSummary && quickSummary.totalOwed === 0 && quickSummary.totalPaid > 0 && (
              <div className="text-[10px] font-bold px-1.5 py-0.5 rounded-md text-success bg-success/10 border border-success/20">
                ✓ Fully Paid
              </div>
            )}
          </div>
        </div>
        <ChevronDown className={`h-4 w-4 shrink-0 ml-2 transition-transform text-muted-foreground ${expanded ? 'rotate-180' : ''}`} />
      </div>

      {expanded && (
        <div className="px-2 sm:px-3 pb-3 border-t border-border pt-3">
          {/* Bulk apply to all items in this client's card */}
          <div className="mb-3 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
            <p className="text-[10px] font-semibold text-primary uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
              <Layers className="h-3 w-3" /> Apply to all {records.length} items
            </p>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <BulkSelect label="Status" options={getEffectiveStatuses('admin')} disabled={!!bulkApplying}
                onPick={(v) => bulkApplyStatus(v)} />
              <BulkSelect label="Mode of Payment" options={getOptions('modeOfPayment')} disabled={!!bulkApplying}
                onPick={(v) => bulkApplyAll({ modeOfPayment: v }, 'mode of payment')} />
              <BulkSelect label="Region" options={getOptions('region')} disabled={!!bulkApplying}
                onPick={(v) => bulkApplyAll({ regions: v, locationOfMiner: getLocationFromRegion(v) }, 'region')} />
              <BulkSelect label="T.O.G" options={getOptions('tog')} disabled={!!bulkApplying}
                onPick={(v) => bulkApplyAll({ tog: v }, 'T.O.G')} />
            </div>
            {bulkApplying ? (
              <p className="text-[10px] text-muted-foreground mt-1.5 flex items-center gap-1">
                <Loader2 className="h-3 w-3 animate-spin" /> Setting {bulkApplying} on all items… please wait.
              </p>
            ) : (
              <p className="text-[10px] text-muted-foreground mt-1.5">Sets the whole list at once. To change just one item, use its own controls below.</p>
            )}
          </div>

          {records.some(isPinasRecord) && invoicePhpRate && (
            <div className="flex items-center justify-between mb-2 px-2 py-1.5 rounded-lg bg-warning/10 border border-warning/20">
              <span className="text-xs text-warning font-medium">
                💱 1 AED = {invoicePhpRate} PHP
              </span>
              <button
                className="text-[10px] text-warning/70 underline"
                onClick={() => setPhpRateDialogDate(records.filter(isPinasRecord)[0]?.dateOfLive || null)}
              >
                Change
              </button>
            </div>
          )}

          <SukiRateNotice records={records} />
          {/* Balance summary when expanded */}
          {quickSummary && (
            <div className="flex items-center gap-3 mb-3 px-2 py-2 rounded-lg bg-secondary/40 border border-border/60 text-[10px]">
              <div className="flex flex-col items-center">
                <span className="text-muted-foreground">Value</span>
                <span className="font-bold text-foreground">AED {quickSummary.totalValue.toLocaleString()}</span>
              </div>
              <div className="h-6 w-px bg-border" />
              <div className="flex flex-col items-center">
                <span className="text-muted-foreground">Paid</span>
                <span className="font-bold text-success">AED {quickSummary.totalPaid.toLocaleString()}</span>
              </div>
              <div className="h-6 w-px bg-border" />
              <div className="flex flex-col items-center">
                <span className="text-muted-foreground">Owed</span>
                <span className={`font-bold ${quickSummary.totalOwed > 0 ? 'text-warning' : 'text-success'}`}>
                  {quickSummary.totalOwed > 0 ? `AED ${quickSummary.totalOwed.toLocaleString()}` : '✓ Clear'}
                </span>
              </div>
            </div>
          )}

          <Button
            variant="outline"
            size="sm"
            onClick={(e) => {
              if (!hasInvoiceNumber) {
                e.preventDefault();
                e.stopPropagation();
                return;
              }
              setShowInvoice(true);
            }}
            disabled={!hasInvoiceNumber}
            className={`w-full mb-3 text-xs font-cinzel uppercase tracking-wider ${!hasInvoiceNumber ? 'opacity-50 cursor-not-allowed pointer-events-none' : ''}`}
            style={hasInvoiceNumber ? {} : { opacity: 0.5 }}
          >
            <FileText className="h-3.5 w-3.5 mr-1.5" />
            {hasInvoiceNumber ? `Generate Invoice (${cardAll.length} items)` : 'Click "Gen" on an item below to unlock'}
          </Button>

          {sortedDates.map(date => {
            const isDateCollapsed = collapsedDates[date];
            const dateAllItems = Object.values(grouped[date]).flatMap(s => Object.values(s)).flat();
            const dateRecordCount = dateAllItems.length;
            const dateHasOverdue = dateAllItems.some(isOverdue);

            return (
              <div key={date} className="mb-3 rounded-lg border border-border/40 overflow-hidden">
                <button
                  className="w-full flex items-center justify-between px-3 py-2 bg-secondary/30 text-left"
                  onClick={() => toggleDate(date)}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-bold text-primary uppercase tracking-widest">
                      📅 {date === 'Unknown Date' ? 'No live date' : formatDate(date)}
                    </span>
                    {dateHasOverdue && (
                      <span className="text-[9px] font-bold text-destructive bg-destructive/10 border border-destructive/20 px-1 py-0.5 rounded">
                        OVERDUE
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-[10px] text-muted-foreground">{dateRecordCount} item{dateRecordCount !== 1 ? 's' : ''}</span>
                    <ChevronDown className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${isDateCollapsed ? '' : 'rotate-180'}`} />
                  </div>
                </button>

                {!isDateCollapsed && (
                  <div className="px-2 sm:px-3 pt-2 pb-2">
                    {Object.entries(grouped[date]).map(([liver, statuses]) => (
                      <div key={liver} className="mb-2">
                        <div className="text-[10px] font-semibold text-primary/70 uppercase tracking-wide mb-1 px-0.5">
                          🧑 {liver}
                        </div>
                        {Object.entries(statuses).map(([status, items]) => {
                          const groupHasDP = items.some(r => {
                            const v = String(r.downpayment || '').trim();
                            if (!v) return false;
                            if (v === 'acknowledged') return true;
                            // Handle CHARGE:CURR:AMT:DESC format from GroupDownpaymentSection
                            if (v.toUpperCase().startsWith('CHARGE:')) {
                              const amt = parseFloat(v.split(':')[2] || '0');
                              return amt > 0;
                            }
                            return parseFloat(v) > 0;
                          });
                          return (
                            <div key={status} className="mb-2 sm:ml-2">
                              <div className="flex items-center gap-1.5 mb-1">
                                <StatusBadge status={status} />
                                <span className="text-[10px] text-muted-foreground">({items.length})</span>
                                <div className="h-px flex-1 bg-border/30" />
                              </div>
                              {status === 'Waiting for Downpayment' && (
                                <GroupDownpaymentSection items={items} onUpdate={onUpdate} onBulkUpdate={onBulkUpdate} />
                              )}
                              {items.map(record => (
                                <AdminItemRow
                                  key={record.id}
                                  record={record}
                                  onUpdate={onUpdate}
                                  onGroupUpdate={handleGroupUpdate}
                                  onDateGroupUpdate={(fields) => handleDayUpdate(date, fields)}
                                  onFillMissingMop={fillMissingMop}
                                  groupHasDP={groupHasDP}
                                  userEmail={userEmail}
                                  onSplitDone={() => onRefresh?.(true)}
                                  confirmSameCustomer={confirmForCard}
                                  onSaveTogether={applyStatusTo}
                                />
                              ))}
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {phpRateDialogDate && (
        <PhpRateDialog
          date={phpRateDialogDate}
          onConfirm={handleRateConfirm}
          onSkip={() => setPhpRateDialogDate(null)}
        />
      )}

      {showInvoice && (
        <InvoiceModal
          records={cardAll}
          priorRecords={invoicePrior}
          accountRecords={allRecords}
          onClose={() => setShowInvoice(false)}
        />
      )}

      {showHistory && first?.customerId && (
        <CustomerHistoryModal
          customerId={first.customerId}
          minerName={minerName}
          allRecords={allRecords}
          onClose={() => setShowHistory(false)}
        />
      )}

      {sameCustomerDialog}

      <AlertDialog open={!!bulkCancel} onOpenChange={open => { if (!open) setBulkCancel(null); }}>
        <AlertDialogContent className="bg-card border-border">
          <AlertDialogHeader>
            <AlertDialogTitle>Set ALL {records.length} items of {minerName} to {bulkCancel}?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone from the app.</AlertDialogDescription>
          </AlertDialogHeader>
          <CancelReasonField value={bulkCancelReason} onChange={setBulkCancelReason} />
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground"
              onClick={() => {
                const status = bulkCancel;
                setBulkCancel(null);
                if (status) void bulkApplyStatus(status, bulkCancelReason.trim());
              }}
            >
              Set to {bulkCancel}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** A reset-on-pick dropdown for the bulk-apply bar — shows the field name as its
 * placeholder and fires onPick when a value is chosen. */
function BulkSelect({
  label,
  options,
  onPick,
  disabled,
}: {
  label: string;
  options: string[];
  onPick: (value: string) => void;
  disabled?: boolean;
}) {
  const [key, setKey] = useState(0);
  return (
    <Select
      key={key}
      disabled={disabled}
      onValueChange={(v) => { onPick(v); setKey((k) => k + 1); }}
    >
      <SelectTrigger className="h-8 text-xs bg-background border-border">
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent className="bg-popover border-border max-h-72">
        {options.map((o) => (
          <SelectItem key={o} value={o} className="text-xs text-foreground">{o}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export default memo(AdminClientCard, (prev, next) => {
  if (prev.minerName !== next.minerName) return false;
  if (prev.records.length !== next.records.length) return false;
  for (let i = 0; i < prev.records.length; i++) {
    if (prev.records[i] !== next.records[i]) return false;
  }
  if (prev.allRecords !== next.allRecords) return false;
  if (prev.onBulkUpdate !== next.onBulkUpdate) return false;
  if (prev.onUpdate !== next.onUpdate) return false;
  if (prev.userEmail !== next.userEmail) return false;
  if (prev.onRefresh !== next.onRefresh) return false;
  return true;
});
