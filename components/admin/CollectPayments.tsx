"use client";

/**
 * "Collect payments": the money still waiting on live-sale orders, and a
 * focused one-customer-at-a-time mode to chase it on WhatsApp.
 *
 * Shown on the Admin tab only (admin / super admin), so no liver ever sees
 * these amounts or phone numbers.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, CheckCircle2, ChevronDown, Clock, Copy, MessageCircle, Pencil, PartyPopper, RotateCcw, Send, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import type { DatabaseRowType } from '@/types';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useBrand } from '@/components/BrandThemeLoader';
import { useIsSuperAdmin } from '@/lib/useIsSuperAdmin';
import { useDevAccess } from '@/lib/devAccess';
import { getAppConfig, isFieldHidden, serializeAppConfig, setAppConfig } from '@/lib/appConfig';
import { saveAppConfig } from '@/lib/api';
import { calcItemPriceAED } from '@/lib/calculations';
import { formatDate } from '@/lib/formatters';
import { isUnitMode } from '@/lib/businessConfig';
import {
  buildCollectQueue, sortCollectQueue, remindedToday, renderReminder, reminderAuditUpdates,
  whatsappLink, whatsappNumber, timeAgo, whoShort, DEFAULT_REMINDER_TEMPLATE, REMINDER_PLACEHOLDERS,
  type CollectCustomer,
} from '@/lib/paymentReminder';

type BulkUpdate = (updates: { rowId: number; fields: Partial<DatabaseRowType> }[]) => Promise<void>;

interface Props {
  records: DatabaseRowType[];
  reviewHidden: boolean;
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  onBulkUpdate?: BulkUpdate;
  userEmail?: string;
}

const aed = (v: number) => `AED ${Math.round(v).toLocaleString()}`;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** The Admin tab's hero: how much is waiting to be paid, and the way in. */
export default function CollectPayments({ records, reviewHidden, onUpdate, onBulkUpdate, userEmail }: Props) {
  const [open, setOpen] = useState(false);
  const queue = useMemo(() => buildCollectQueue(records, reviewHidden), [records, reviewHidden]);
  const stats = useMemo(() => {
    const total = queue.reduce((s, c) => s + c.balance, 0);
    const overdue = queue.filter(c => c.overdue).length;
    const done = queue.filter(c => remindedToday(c)).length;
    return { total, overdue, done, count: queue.length };
  }, [queue]);

  if (stats.count === 0) {
    return (
      <div className="mb-3 flex items-center gap-2 rounded-xl border border-success/25 bg-success/10 px-3 py-2.5 text-xs text-success">
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span className="font-medium">Nothing waiting to be paid. Every open order is paid or has no price yet.</span>
      </div>
    );
  }

  const pct = Math.round((stats.done / stats.count) * 100);
  return (
    <>
      <section
        className="relative mb-3 overflow-hidden rounded-2xl border border-primary/30 bg-gradient-to-br from-primary/20 via-card to-card p-4 sm:p-5"
        aria-label="Money waiting to be paid"
      >
        <div className="pointer-events-none absolute -right-16 -top-20 h-56 w-56 rounded-full bg-primary/20 blur-3xl" />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.2em] text-primary">
              <Wallet className="h-3.5 w-3.5" /> Waiting to be paid
            </p>
            <p className="mt-1 text-3xl font-bold tabular-nums tracking-tight text-foreground sm:text-4xl">{aed(stats.total)}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {stats.count} customer{stats.count !== 1 ? 's' : ''}
              {stats.overdue > 0 && <> · <span className="font-semibold text-destructive">{stats.overdue} overdue</span></>}
              {' · '}
              <span className={stats.done > 0 ? 'font-semibold text-success' : ''}>{stats.done} reminded today</span>
            </p>
          </div>
          <Button
            onClick={() => setOpen(true)}
            className="h-12 w-full gap-2 rounded-xl px-6 text-sm font-bold shadow-lg shadow-primary/20 sm:w-auto"
          >
            <MessageCircle className="!size-5" />
            {stats.done >= stats.count ? 'Review reminders' : stats.done > 0 ? 'Continue collecting' : 'Start collecting'}
            <ArrowRight className="!size-4" />
          </Button>
        </div>
        <div className="relative mt-4 h-1.5 overflow-hidden rounded-full bg-background/60" title={`${stats.done} of ${stats.count} reminded today`}>
          <div className="h-full rounded-full bg-success transition-all duration-700" style={{ width: `${pct}%` }} />
        </div>
      </section>
      {open && (
        <CollectMode
          open={open}
          onOpenChange={setOpen}
          queue={queue}
          onUpdate={onUpdate}
          onBulkUpdate={onBulkUpdate}
          userEmail={userEmail}
        />
      )}
    </>
  );
}

type Filter = 'todo' | 'overdue' | 'all';

function CollectMode({ open, onOpenChange, queue, onUpdate, onBulkUpdate, userEmail }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  queue: CollectCustomer[];
  onUpdate: Props['onUpdate'];
  onBulkUpdate?: BulkUpdate;
  userEmail?: string;
}) {
  const { settings: brand } = useBrand();
  const isSuperAdmin = useIsSuperAdmin();
  const dev = useDevAccess();
  const phoneHidden = isFieldHidden('clientNumber');

  // The chase order is fixed when the screen opens, so nobody jumps around
  // while reminders are being sent; amounts stay live.
  const [snapshot] = useState(() => {
    const sorted = sortCollectQueue(queue);
    return { order: sorted.map(c => c.key), remindedAtOpen: new Set(sorted.filter(c => remindedToday(c)).map(c => c.key)) };
  });
  const live = useMemo(() => new Map(queue.map(c => [c.key, c])), [queue]);
  const [filter, setFilter] = useState<Filter>(() => (snapshot.remindedAtOpen.size < snapshot.order.length ? 'todo' : 'all'));
  const [index, setIndex] = useState(0);
  const [sent, setSent] = useState<Record<string, 'WhatsApp' | 'copied'>>({});
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [configVersion, setConfigVersion] = useState(0);

  const list = useMemo(() => snapshot.order
    .map(k => live.get(k))
    .filter((c): c is CollectCustomer => !!c)
    .filter(c => filter === 'all' || (filter === 'overdue' ? c.overdue : !snapshot.remindedAtOpen.has(c.key))),
  [snapshot, live, filter]);
  const counts = useMemo(() => {
    const all = snapshot.order.map(k => live.get(k)).filter((c): c is CollectCustomer => !!c);
    return { all: all.length, overdue: all.filter(c => c.overdue).length, todo: all.filter(c => !snapshot.remindedAtOpen.has(c.key)).length };
  }, [snapshot, live]);

  const finished = index >= list.length;
  const current = finished ? null : list[index];

  const cfg = getAppConfig();
  void configVersion;
  const template = cfg.paymentReminderTemplate || DEFAULT_REMINDER_TEMPLATE;
  const rendered = current ? renderReminder(template, current, { company: brand.companyName, paymentDetails: cfg.paymentDetails }) : '';
  const draft = current ? (drafts[current.key] ?? rendered) : '';
  const edited = !!current && drafts[current.key] !== undefined && drafts[current.key] !== rendered;

  const go = useCallback((delta: number) => {
    setIndex(i => Math.max(0, Math.min(list.length, i + delta)));
  }, [list.length]);

  // ← / → move between customers (not while typing).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName))) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); go(1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, go]);

  const changeFilter = (f: Filter) => { setFilter(f); setIndex(0); };

  const logReminder = async (c: CollectCustomer, channel: 'WhatsApp' | 'copied') => {
    setSent(s => ({ ...s, [c.key]: channel }));
    // Once a day per customer is enough for the history; previews never write.
    if (remindedToday(c) || dev.previewing) return;
    const updates = reminderAuditUpdates(c, userEmail || '', channel);
    try {
      if (onBulkUpdate) await onBulkUpdate(updates);
      else for (const u of updates) await onUpdate(u.rowId, u.fields);
    } catch {
      toast.error("Sent, but the reminder couldn't be saved to the history.");
    }
  };

  const sendWhatsApp = async () => {
    if (!current || busy) return;
    // Open first, straight from the tap, so the browser doesn't block it.
    window.open(whatsappLink(phoneHidden ? '' : current.phone, draft), '_blank', 'noopener');
    setBusy(true);
    await logReminder(current, 'WhatsApp');
    setBusy(false);
    toast.success(`Reminder to ${current.name} logged`, { duration: 2000 });
    go(1);
  };

  const copyMessage = async () => {
    if (!current || busy) return;
    try {
      await navigator.clipboard.writeText(draft);
    } catch {
      toast.error("Couldn't copy. Select the message and copy it by hand.");
      return;
    }
    setBusy(true);
    await logReminder(current, 'copied');
    setBusy(false);
    toast.success('Message copied. Paste it in Messenger or WhatsApp.', { duration: 2500 });
  };

  const sentCount = Object.keys(sent).length;
  const sentTotal = Object.keys(sent).reduce((s, k) => s + (live.get(k)?.balance ?? 0), 0);
  const progress = list.length ? Math.round((Math.min(index, list.length) / list.length) * 100) : 100;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[100dvh] max-h-[100dvh] w-full max-w-2xl flex-col gap-0 overflow-hidden p-0 focus:outline-none sm:h-[min(820px,92vh)] sm:max-h-[92vh] sm:rounded-2xl"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        {/* Header */}
        <div className="shrink-0 border-b border-border bg-card px-4 pb-3 pt-4 pr-12">
          <div className="flex items-baseline justify-between gap-3">
            <DialogTitle className="font-cinzel text-sm uppercase tracking-[0.2em] text-primary">Collect payments</DialogTitle>
            <span className="text-xs font-semibold tabular-nums text-muted-foreground">
              {finished ? 'Done' : `${index + 1} of ${list.length}`}
            </span>
          </div>
          <DialogDescription className="sr-only">Send each customer a payment reminder on WhatsApp, one at a time.</DialogDescription>
          <div className="mt-2 h-1 overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary transition-all duration-500" style={{ width: `${progress}%` }} />
          </div>
          <div className="mt-3 flex gap-1.5 overflow-x-auto no-scrollbar">
            {([
              ['todo', `To remind ${counts.todo}`],
              ['overdue', `Overdue ${counts.overdue}`],
              ['all', `All ${counts.all}`],
            ] as [Filter, string][]).map(([f, label]) => (
              <button
                key={f}
                type="button"
                onClick={() => changeFilter(f)}
                aria-pressed={filter === f}
                className={`whitespace-nowrap rounded-full border px-3 py-1 text-[11px] font-bold transition-colors ${
                  filter === f ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:text-foreground'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Body */}
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
          {finished || !current ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 py-10 text-center">
              <div className="flex h-16 w-16 items-center justify-center rounded-full bg-success/15 text-success">
                <PartyPopper className="h-8 w-8" />
              </div>
              <h3 className="text-lg font-bold">{list.length === 0 ? 'Nobody here' : 'All done for now'}</h3>
              <p className="max-w-xs text-sm text-muted-foreground">
                {sentCount > 0
                  ? <>You reminded <b className="text-foreground">{sentCount}</b> customer{sentCount !== 1 ? 's' : ''} about <b className="text-foreground">{aed(sentTotal)}</b>. Payments will show up as they come in.</>
                  : list.length === 0 ? 'No customer matches this filter.' : 'You went through everyone in this list.'}
              </p>
              <div className="mt-2 flex gap-2">
                {list.length > 0 && <Button variant="outline" onClick={() => setIndex(0)}><RotateCcw /> Start again</Button>}
                {filter !== 'all' && <Button variant="outline" onClick={() => changeFilter('all')}>Show all</Button>}
                <Button onClick={() => onOpenChange(false)}>Close</Button>
              </div>
            </div>
          ) : (
            <CustomerPanel
              c={current}
              phoneHidden={phoneHidden}
              sentNow={sent[current.key]}
              draft={draft}
              edited={edited}
              onDraft={(v) => setDrafts(d => ({ ...d, [current.key]: v }))}
              onResetDraft={() => setDrafts(d => { const n = { ...d }; delete n[current.key]; return n; })}
            />
          )}

          {isSuperAdmin && !finished && current && (
            <TemplateEditor
              open={editingTemplate}
              onToggle={() => setEditingTemplate(v => !v)}
              onSaved={() => { setConfigVersion(v => v + 1); setDrafts({}); }}
            />
          )}
        </div>

        {/* Actions */}
        {!finished && current && (
          <div className="shrink-0 border-t border-border bg-card px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-2">
              <Button variant="outline" size="icon" className="h-12 w-12 shrink-0 rounded-xl" onClick={() => go(-1)} disabled={index === 0} aria-label="Previous customer">
                <ArrowLeft />
              </Button>
              <Button
                onClick={sendWhatsApp}
                disabled={busy}
                className="h-12 flex-1 gap-2 rounded-xl bg-[#25D366] text-sm font-bold text-[#0b2e13] shadow-lg shadow-[#25D366]/20 hover:bg-[#20bd5a]"
              >
                <Send className="!size-5" />
                <span className="truncate">{sent[current.key] ? 'Send again' : 'Send on WhatsApp'}</span>
              </Button>
              <Button variant="outline" className="h-12 shrink-0 gap-1.5 rounded-xl px-3" onClick={copyMessage} disabled={busy} title="Copy the message (for Messenger)">
                <Copy /> <span className="hidden sm:inline">Copy</span>
              </Button>
              <Button variant="outline" className="h-12 shrink-0 gap-1 rounded-xl px-3" onClick={() => go(1)} aria-label="Next customer">
                <span className="hidden sm:inline">{sent[current.key] ? 'Next' : 'Skip'}</span> <ArrowRight />
              </Button>
            </div>
            {sentCount > 0 && (
              <p className="mt-2 text-center text-[11px] text-muted-foreground">
                <Check className="mr-1 inline h-3 w-3 text-success" />
                {sentCount} reminded this session · {aed(sentTotal)} chased
              </p>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CustomerPanel({ c, phoneHidden, sentNow, draft, edited, onDraft, onResetDraft }: {
  c: CollectCustomer;
  phoneHidden: boolean;
  sentNow?: 'WhatsApp' | 'copied';
  draft: string;
  edited: boolean;
  onDraft: (v: string) => void;
  onResetDraft: () => void;
}) {
  const hasNumber = !phoneHidden && !!whatsappNumber(c.phone);
  const ageText = c.ageDays === 0 ? 'Ordered today' : c.ageDays === 1 ? 'Ordered yesterday' : `Ordered ${c.ageDays} days ago`;
  const showGrams = !isUnitMode();
  return (
    <div className="space-y-4">
      {/* Who */}
      <div className="flex items-start gap-3">
        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary/15 font-cinzel text-sm font-bold text-primary ring-1 ring-primary/30">
          {initials(c.name)}
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-xl font-bold leading-tight">{c.name}</h3>
          <p className="truncate text-xs text-muted-foreground">
            {[c.fbName && c.fbName.toLowerCase() !== c.name.toLowerCase() ? `FB: ${c.fbName}` : '', c.page].filter(Boolean).join(' · ') || ' '}
          </p>
          {!phoneHidden && (
            <p className={`mt-0.5 text-xs ${hasNumber ? 'text-foreground' : 'text-warning'}`}>
              {c.phone ? c.phone : 'No phone number'}
              {!hasNumber && <span className="text-muted-foreground"> · WhatsApp will ask which chat</span>}
            </p>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {c.overdue && (
          <span className="rounded-full border border-destructive/30 bg-destructive/10 px-2 py-0.5 text-[10px] font-bold text-destructive">Overdue</span>
        )}
        <span className="flex items-center gap-1 rounded-full border border-border bg-secondary/40 px-2 py-0.5 text-[10px] font-semibold text-muted-foreground">
          <Clock className="h-3 w-3" /> {ageText}
        </span>
        {sentNow ? (
          <span className="flex items-center gap-1 rounded-full border border-success/30 bg-success/10 px-2 py-0.5 text-[10px] font-bold text-success">
            <Check className="h-3 w-3" /> {sentNow === 'WhatsApp' ? 'Sent on WhatsApp' : 'Message copied'}
          </span>
        ) : c.lastReminderAt ? (
          <span className="rounded-full border border-info/30 bg-info/10 px-2 py-0.5 text-[10px] font-semibold text-info">
            Reminded {timeAgo(c.lastReminderAt)}{c.lastReminderBy ? ` by ${whoShort(c.lastReminderBy)}` : ''}{c.reminderCount > 1 ? ` · ${c.reminderCount}×` : ''}
          </span>
        ) : (
          <span className="rounded-full border border-warning/30 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold text-warning">Never reminded</span>
        )}
      </div>

      {/* Money */}
      <div className="grid grid-cols-3 gap-2">
        {[
          { label: 'Total', value: c.total, cls: 'text-foreground' },
          { label: 'Paid', value: c.paid, cls: c.paid > 0 ? 'text-success' : 'text-muted-foreground' },
          { label: 'Balance', value: c.balance, cls: 'text-warning' },
        ].map(t => (
          <div key={t.label} className={`rounded-xl border p-2.5 ${t.label === 'Balance' ? 'border-warning/40 bg-warning/10' : 'border-border bg-secondary/30'}`}>
            <p className="text-[9px] font-bold uppercase tracking-widest text-muted-foreground">{t.label}</p>
            <p className={`mt-0.5 text-base font-bold tabular-nums sm:text-lg ${t.cls}`}>{aed(t.value)}</p>
          </div>
        ))}
      </div>

      {/* Items */}
      <div className="rounded-xl border border-border">
        <p className="border-b border-border px-3 py-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          {c.items.length} item{c.items.length !== 1 ? 's' : ''} · {c.oldestDay === c.newestDay ? formatDate(c.oldestDay) : `${formatDate(c.oldestDay)} – ${formatDate(c.newestDay)}`}
        </p>
        <ul className="max-h-40 divide-y divide-border overflow-y-auto">
          {c.items.map(r => {
            const price = calcItemPriceAED(r);
            return (
              <li key={r.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                {r.orderId && <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">{r.orderId}</span>}
                <span className="min-w-0 flex-1 truncate">{r.itemDescription || 'Item'}</span>
                {showGrams && Number(r.grams) > 0 && <span className="shrink-0 tabular-nums text-muted-foreground">{Number(r.grams)}g</span>}
                <span className="shrink-0 font-semibold tabular-nums">{price > 0 ? aed(price) : 'No price'}</span>
              </li>
            );
          })}
          {c.extras > 0 && (
            <li className="flex items-center gap-2 px-3 py-1.5 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">Shipping &amp; charges</span>
              <span className="shrink-0 font-semibold tabular-nums">{aed(c.extras)}</span>
            </li>
          )}
        </ul>
      </div>

      {/* Message */}
      <div>
        <div className="mb-1.5 flex items-center justify-between">
          <label htmlFor="collect-message" className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Message</label>
          {edited && (
            <button type="button" onClick={onResetDraft} className="flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
              <RotateCcw className="h-3 w-3" /> Reset
            </button>
          )}
        </div>
        <Textarea
          id="collect-message"
          value={draft}
          onChange={(e) => onDraft(e.target.value)}
          rows={9}
          className="resize-y rounded-xl bg-[#0b141a]/5 text-[13px] leading-relaxed dark:bg-black/20"
        />
        <p className="mt-1 text-[11px] text-muted-foreground">Edit it for this customer if you like. Sending saves a note in their order history.</p>
      </div>
    </div>
  );
}

/** Super admins set the message (and payment details) everyone sends. */
function TemplateEditor({ open, onToggle, onSaved }: { open: boolean; onToggle: () => void; onSaved: () => void }) {
  const cfg = getAppConfig();
  const [template, setTemplate] = useState(cfg.paymentReminderTemplate || DEFAULT_REMINDER_TEMPLATE);
  const [details, setDetails] = useState(cfg.paymentDetails);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    const before = getAppConfig();
    try {
      setAppConfig({
        ...before,
        paymentReminderTemplate: template.trim() === DEFAULT_REMINDER_TEMPLATE ? '' : template,
        paymentDetails: details,
      });
      await saveAppConfig({ config: serializeAppConfig() });
      toast.success('Reminder message saved for everyone.');
      onSaved();
      onToggle();
    } catch (err) {
      setAppConfig(before);
      toast.error(err instanceof Error ? err.message : "Couldn't save the message.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-4 rounded-xl border border-dashed border-border">
      <button type="button" onClick={onToggle} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-semibold text-muted-foreground hover:text-foreground">
        <Pencil className="h-3.5 w-3.5" />
        <span className="flex-1">Message for everyone &amp; payment details</span>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-3 border-t border-dashed border-border px-3 pb-3 pt-3">
          <div>
            <label htmlFor="collect-details" className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Payment details</label>
            <Textarea
              id="collect-details"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              rows={3}
              placeholder={'e.g. Bank, account name and number, or your payment link'}
              className="mt-1 rounded-lg text-xs"
            />
          </div>
          <div>
            <label htmlFor="collect-template" className="text-[10px] font-bold uppercase tracking-widest text-muted-foreground">Message</label>
            <Textarea id="collect-template" value={template} onChange={(e) => setTemplate(e.target.value)} rows={10} className="mt-1 rounded-lg text-xs leading-relaxed" />
            <div className="mt-1.5 flex flex-wrap gap-1">
              {REMINDER_PLACEHOLDERS.map(p => (
                <button
                  key={p.key}
                  type="button"
                  title={p.label}
                  onClick={() => setTemplate(t => `${t}${t.endsWith('\n') || !t ? '' : ' '}${p.key}`)}
                  className="rounded border border-border bg-secondary/50 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground hover:text-foreground"
                >
                  {p.key}
                </button>
              ))}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">A line with only an empty value (nothing paid yet, no payment details) is left out.</p>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" size="sm" onClick={() => setTemplate(DEFAULT_REMINDER_TEMPLATE)}>Use default</Button>
            <Button size="sm" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save for everyone'}</Button>
          </div>
        </div>
      )}
    </div>
  );
}
