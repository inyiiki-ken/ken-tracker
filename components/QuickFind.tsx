"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import type { LucideIcon } from 'lucide-react';
import { Search, ArrowLeft, CornerDownLeft, Copy, MessageCircle, Phone, User, Package, ChevronRight, X } from 'lucide-react';
import { toast } from 'sonner';
import type { DatabaseRowType } from '@/types';
import { normalizeMinerName, formatDateShort } from '@/lib/formatters';
import { calcItemPriceAED, gramsLabel, parseDateRobust } from '@/lib/calculations';
import { boxFromStatus, boxLabel, isStillWithAdmin, orderBox } from '@/lib/fulfilment';
import { SukiBadge } from '@/components/suki/SukiBits';
import StatusBadge from '@/components/StatusBadge';

export interface QuickFindTab<K extends string> {
  key: K;
  label: string;
  Icon: LucideIcon;
}

interface Props<K extends string> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  records: DatabaseRowType[];
  /** Tabs this user can open (already filtered by role and tab config). */
  tabs: QuickFindTab<K>[];
  /** Tabs that have a search box a customer name can be sent to. */
  searchableTabs: K[];
  /** Switch tab and, when given, fill that tab's search box. */
  onJump: (tab: K, query?: string) => void;
  /** Liver-only users: no money, phone or address. */
  restricted: boolean;
}

type Customer = {
  key: string;
  name: string;
  items: DatabaseRowType[];
  phone: string;
  fb: string;
  lastAt: number;
  openCount: number;
};

const MAX_CUSTOMERS = 6;
const MAX_ITEMS = 6;

const nameKey = (v?: string) => normalizeMinerName(v).toLowerCase();
const digits = (v?: string) => String(v ?? '').replace(/\D/g, '');
const timeOf = (r: DatabaseRowType) => parseDateRobust(r.dateOfLive)?.getTime() ?? 0;

/** Where the item is right now, in Crown's box names. */
function whereLabel(r: DatabaseRowType): string {
  if (!String(r.status ?? '').trim()) return 'No status';
  if (!boxFromStatus(r.status) && isStillWithAdmin(r.status)) return 'With Admin';
  return boxLabel(orderBox(r));
}

const isOpen = (r: DatabaseRowType) => !['delivered', 'cancelled'].includes(orderBox(r));

/** 0 = no match; higher is better. Every word of the query must match. */
function scoreText(text: string, words: string[]): number {
  const t = text.toLowerCase();
  if (!t) return 0;
  let score = 0;
  for (const w of words) {
    if (t.startsWith(w)) score += 3;
    else if (t.includes(` ${w}`)) score += 2;
    else if (t.includes(w)) score += 1;
    else return 0;
  }
  return score;
}

function buildCustomers(records: DatabaseRowType[]): Customer[] {
  const map = new Map<string, Customer>();
  for (const r of records) {
    const key = nameKey(r.minerName);
    if (!key) continue;
    let c = map.get(key);
    if (!c) {
      c = { key, name: normalizeMinerName(r.minerName), items: [], phone: '', fb: '', lastAt: 0, openCount: 0 };
      map.set(key, c);
    }
    c.items.push(r);
    const t = timeOf(r);
    // The newest order's phone / FB name wins (like the customer learning).
    if (t >= c.lastAt) {
      c.lastAt = t;
      if (String(r.clientNumber ?? '').trim()) c.phone = String(r.clientNumber).trim();
      if (String(r.fbProfileName ?? '').trim()) c.fb = String(r.fbProfileName).trim();
    }
    if (!c.phone && String(r.clientNumber ?? '').trim()) c.phone = String(r.clientNumber).trim();
    if (!c.fb && String(r.fbProfileName ?? '').trim()) c.fb = String(r.fbProfileName).trim();
    if (isOpen(r)) c.openCount++;
  }
  for (const c of map.values()) c.items.sort((a, b) => timeOf(b) - timeOf(a));
  return [...map.values()];
}

function boxSummary(items: DatabaseRowType[]): { label: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const r of items) {
    const l = whereLabel(r);
    counts.set(l, (counts.get(l) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

/**
 * "Find anything": one search box over the whole app. Type a customer's name,
 * phone, FB name, an order code or an item, and jump straight to them in any
 * tab (the tab's own search is filled in for you). Open with the search button,
 * Ctrl/Cmd + K, or "/".
 */
export default function QuickFind<K extends string>({ open, onOpenChange, records, tabs, searchableTabs, onJump, restricted }: Props<K>) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Customer | null>(null);
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Fresh each time it opens.
  useEffect(() => {
    if (open) { setQuery(''); setSelected(null); setCursor(0); }
  }, [open]);

  const customers = useMemo(() => (open ? buildCustomers(records) : []), [open, records]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const qDigits = digits(q);
    const phoneSearch = qDigits.length >= 4 && qDigits.length === q.replace(/[\s+()-]/g, '').length;

    if (!words.length) {
      // Nothing typed yet: the customers who ordered most recently.
      const recent = [...customers].sort((a, b) => b.lastAt - a.lastAt).slice(0, MAX_CUSTOMERS);
      return { customers: recent, items: [] as DatabaseRowType[], tabs: [] as QuickFindTab<K>[] };
    }

    const scored: { c: Customer; s: number }[] = [];
    for (const c of customers) {
      let s = scoreText(c.name, words) * 10;
      if (!s && c.fb) s = scoreText(c.fb, words) * 8;
      if (!s && !restricted && phoneSearch && digits(c.phone).includes(qDigits)) s = 25;
      if (s) scored.push({ c, s: s + c.openCount * 0.1 });
    }
    scored.sort((a, b) => b.s - a.s || b.c.lastAt - a.c.lastAt);

    const items: { r: DatabaseRowType; s: number }[] = [];
    for (const r of records) {
      const code = String(r.orderId ?? '').toLowerCase();
      let s = 0;
      if (code && code === q) s = 30;
      else if (code && code.startsWith(q)) s = 20;
      else s = scoreText(`${r.itemDescription ?? ''} ${r.orderId ?? ''}`, words);
      if (s) items.push({ r, s });
    }
    items.sort((a, b) => b.s - a.s || timeOf(b.r) - timeOf(a.r));

    const tabHits = tabs.filter(t => scoreText(t.label, words));
    return {
      customers: scored.slice(0, MAX_CUSTOMERS).map(x => x.c),
      items: items.slice(0, MAX_ITEMS).map(x => x.r),
      tabs: tabHits,
    };
  }, [query, customers, records, tabs, restricted]);

  // One flat list for the arrow keys.
  type Row = { kind: 'customer'; c: Customer } | { kind: 'item'; r: DatabaseRowType } | { kind: 'tab'; t: QuickFindTab<K> };
  const rows: Row[] = useMemo(() => [
    ...results.tabs.map(t => ({ kind: 'tab' as const, t })),
    ...results.customers.map(c => ({ kind: 'customer' as const, c })),
    ...results.items.map(r => ({ kind: 'item' as const, r })),
  ], [results]);

  useEffect(() => { setCursor(0); }, [query]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-row="${cursor}"]`);
    el?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const customerOf = useCallback((r: DatabaseRowType) => customers.find(c => c.key === nameKey(r.minerName)) ?? null, [customers]);

  const choose = (row: Row) => {
    if (row.kind === 'tab') { onJump(row.t.key); onOpenChange(false); return; }
    const c = row.kind === 'customer' ? row.c : customerOf(row.r);
    if (c) setSelected(c);
  };

  const jumpTabs = tabs.filter(t => searchableTabs.includes(t.key));
  const jump = (tab: K, name: string) => { onJump(tab, name); onOpenChange(false); };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (selected) {
      if (e.key === 'Backspace' && !query) { e.preventDefault(); setSelected(null); }
      if (e.key === 'Enter' && jumpTabs[0]) { e.preventDefault(); jump(jumpTabs[0].key, selected.name); }
      return;
    }
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(rows.length - 1, c + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(0, c - 1)); }
    else if (e.key === 'Enter' && rows[cursor]) { e.preventDefault(); choose(rows[cursor]); }
  };

  const copy = (text: string, what: string) => {
    navigator.clipboard?.writeText(text).then(() => toast.success(`${what} copied`)).catch(() => toast.error("Couldn't copy"));
  };

  let rowIndex = -1;
  const rowProps = (i: number) => ({
    'data-row': i,
    'data-active': cursor === i ? 'true' : undefined,
    onMouseMove: () => setCursor(i),
  });

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="kt-qf-overlay fixed inset-0 z-50 bg-black/55 backdrop-blur-sm data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => { e.preventDefault(); inputRef.current?.focus(); }}
          onKeyDown={onKeyDown}
          className="kt-qf fixed z-50 inset-0 md:inset-auto md:left-1/2 md:top-[10vh] md:-translate-x-1/2 md:w-[min(680px,calc(100vw-32px))] md:max-h-[76vh] flex flex-col bg-card md:border md:border-border md:rounded-2xl shadow-2xl overflow-hidden data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-[0.98]"
        >
          <DialogPrimitive.Title className="sr-only">Find anything</DialogPrimitive.Title>

          {/* Search field */}
          <div className="flex items-center gap-2 px-3 md:px-4 border-b border-border" style={{ paddingTop: 'max(10px, env(safe-area-inset-top))', paddingBottom: 10 }}>
            {selected ? (
              <button onClick={() => { setSelected(null); inputRef.current?.focus(); }} className="p-1.5 -ml-1 rounded-md hover:bg-accent text-muted-foreground" title="Back to results">
                <ArrowLeft className="h-4 w-4" />
              </button>
            ) : (
              <Search className="h-4 w-4 text-primary shrink-0" />
            )}
            <input
              ref={inputRef}
              value={selected ? '' : query}
              onChange={(e) => { if (selected) setSelected(null); setQuery(e.target.value); }}
              placeholder={selected ? `${selected.name}: pick where to open` : restricted ? 'Find a customer, code or item…' : 'Find a customer, phone, code or item…'}
              className="flex-1 min-w-0 bg-transparent py-2 text-[15px] md:text-base outline-none placeholder:text-muted-foreground/70"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              enterKeyHint="search"
            />
            <kbd className="hidden md:inline text-[10px] text-muted-foreground border border-border rounded px-1.5 py-0.5">Esc</kbd>
            <DialogPrimitive.Close className="md:hidden p-2 -mr-1 rounded-md text-muted-foreground hover:bg-accent" aria-label="Close">
              <X className="h-5 w-5" />
            </DialogPrimitive.Close>
          </div>

          <div ref={listRef} className="flex-1 overflow-y-auto overscroll-contain">
            {selected ? (
              <CustomerPanel
                c={selected}
                restricted={restricted}
                jumpTabs={jumpTabs}
                onJump={(t) => jump(t, selected.name)}
                onCopy={copy}
              />
            ) : (
              <div className="py-2">
                {results.tabs.length > 0 && (
                  <Section title="Go to">
                    {results.tabs.map(t => {
                      rowIndex++;
                      const i = rowIndex;
                      return (
                        <button key={t.key} {...rowProps(i)} onClick={() => choose({ kind: 'tab', t })} className="kt-qf-row w-full flex items-center gap-3 px-4 py-2.5 text-left">
                          <span className="kt-qf-icon"><t.Icon className="h-4 w-4" /></span>
                          <span className="flex-1 text-sm">{t.label}</span>
                          <CornerDownLeft className="kt-qf-enter h-3.5 w-3.5 text-muted-foreground" />
                        </button>
                      );
                    })}
                  </Section>
                )}

                {results.customers.length > 0 && (
                  <Section title={query.trim() ? 'Customers' : 'Ordered most recently'}>
                    {results.customers.map(c => {
                      rowIndex++;
                      const i = rowIndex;
                      const latest = c.items[0];
                      return (
                        <button key={c.key} {...rowProps(i)} onClick={() => choose({ kind: 'customer', c })} className="kt-qf-row w-full flex items-center gap-3 px-4 py-2.5 text-left">
                          <span className="kt-qf-avatar">{initialsOf(c.name)}</span>
                          <span className="flex-1 min-w-0">
                            <span className="block text-sm font-medium truncate"><Highlight text={c.name} query={query} /></span>
                            <span className="block text-[11px] text-muted-foreground truncate">
                              {c.items.length} item{c.items.length === 1 ? '' : 's'}
                              {c.openCount > 0 && <> · <span className="text-primary">{c.openCount} open</span></>}
                              {latest?.dateOfLive && <> · last {formatDateShort(latest.dateOfLive)}</>}
                              {c.fb && c.fb.toLowerCase() !== c.name.toLowerCase() && <> · FB {c.fb}</>}
                            </span>
                          </span>
                          <span className="hidden sm:inline text-[10px] text-muted-foreground truncate max-w-[140px]">{latest ? whereLabel(latest) : ''}</span>
                          <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                        </button>
                      );
                    })}
                  </Section>
                )}

                {results.items.length > 0 && (
                  <Section title="Items">
                    {results.items.map(r => {
                      rowIndex++;
                      const i = rowIndex;
                      return (
                        <button key={r.id} {...rowProps(i)} onClick={() => choose({ kind: 'item', r })} className="kt-qf-row w-full flex items-center gap-3 px-4 py-2.5 text-left">
                          <span className="kt-qf-icon"><Package className="h-4 w-4" /></span>
                          <span className="flex-1 min-w-0">
                            <span className="block text-sm truncate">
                              {r.orderId && <span className="font-mono text-primary mr-1.5"><Highlight text={r.orderId} query={query} /></span>}
                              <Highlight text={r.itemDescription || 'Item'} query={query} />
                            </span>
                            <span className="block text-[11px] text-muted-foreground truncate">
                              {normalizeMinerName(r.minerName) || 'No customer'} · {whereLabel(r)}{r.dateOfLive ? ` · ${formatDateShort(r.dateOfLive)}` : ''}
                            </span>
                          </span>
                          <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" />
                        </button>
                      );
                    })}
                  </Section>
                )}

                {rows.length === 0 && (
                  <div className="px-6 py-14 text-center">
                    <Search className="h-8 w-8 mx-auto text-muted-foreground/40 mb-3" />
                    <p className="text-sm text-muted-foreground">
                      {query.trim() ? <>Nothing matches <b className="text-foreground">&ldquo;{query.trim()}&rdquo;</b>.</> : 'No customers loaded yet.'}
                    </p>
                    {query.trim() && <p className="text-[11px] text-muted-foreground/80 mt-1">Try part of the name, the last digits of the phone, or the order code.</p>}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Keyboard hints (desktop) */}
          <div className="hidden md:flex items-center gap-4 px-4 py-2 border-t border-border bg-muted/40 text-[10px] text-muted-foreground">
            <span><kbd className="kt-qf-kbd">↑</kbd><kbd className="kt-qf-kbd">↓</kbd> move</span>
            <span><kbd className="kt-qf-kbd">Enter</kbd> {selected ? `open in ${jumpTabs[0]?.label ?? 'tab'}` : 'open'}</span>
            {selected && <span><kbd className="kt-qf-kbd">⌫</kbd> back</span>}
            <span className="ml-auto"><kbd className="kt-qf-kbd">Ctrl</kbd><kbd className="kt-qf-kbd">K</kbd> anywhere</span>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

function CustomerPanel<K extends string>({ c, restricted, jumpTabs, onJump, onCopy }: {
  c: Customer;
  restricted: boolean;
  jumpTabs: QuickFindTab<K>[];
  onJump: (tab: K) => void;
  onCopy: (text: string, what: string) => void;
}) {
  const boxes = boxSummary(c.items);
  const shown = c.items.slice(0, 30);
  const wa = digits(c.phone);
  const openValue = restricted ? 0 : c.items.filter(isOpen).reduce((s, r) => s + calcItemPriceAED(r), 0);

  return (
    <div className="pb-4">
      <div className="kt-qf-hero px-4 pt-4 pb-3">
        <div className="flex items-start gap-3">
          <span className="kt-qf-avatar kt-qf-avatar-lg">{initialsOf(c.name)}</span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h2 className="text-lg font-semibold truncate">{c.name}</h2>
              <button onClick={() => onCopy(c.name, 'Name')} className="p-1 rounded hover:bg-accent text-muted-foreground" title="Copy name"><Copy className="h-3.5 w-3.5" /></button>
              {c.items[0] && <SukiBadge record={c.items[0]} />}
            </div>
            <p className="text-[12px] text-muted-foreground">
              {c.items.length} item{c.items.length === 1 ? '' : 's'} · {c.openCount} open
              {!restricted && openValue > 0 && <> · <span className="text-foreground font-medium">AED {Math.round(openValue).toLocaleString()}</span> in open items</>}
            </p>
            {c.fb && c.fb.toLowerCase() !== c.name.toLowerCase() && <p className="text-[11px] text-muted-foreground flex items-center gap-1 mt-0.5"><User className="h-3 w-3" /> {c.fb}</p>}
          </div>
        </div>

        {!restricted && c.phone && (
          <div className="flex flex-wrap gap-2 mt-3">
            <a href={`tel:${c.phone.replace(/[^\d+]/g, '')}`} className="kt-qf-chip"><Phone className="h-3.5 w-3.5" /> {c.phone}</a>
            {wa.length >= 8 && (
              <a href={`https://wa.me/${wa}`} target="_blank" rel="noopener noreferrer" className="kt-qf-chip kt-qf-chip-wa"><MessageCircle className="h-3.5 w-3.5" /> WhatsApp</a>
            )}
            <button onClick={() => onCopy(c.phone, 'Phone')} className="kt-qf-chip"><Copy className="h-3.5 w-3.5" /> Copy</button>
          </div>
        )}

        <div className="flex flex-wrap gap-1.5 mt-3">
          {boxes.map(b => (
            <span key={b.label} className="text-[10px] px-2 py-0.5 rounded-full border border-border bg-muted/60">
              <b className="text-primary">{b.count}</b> {b.label}
            </span>
          ))}
        </div>
      </div>

      {jumpTabs.length > 0 && (
        <div className="px-4 pt-1 pb-3">
          <p className="text-[10px] font-cinzel uppercase tracking-[0.2em] text-muted-foreground mb-2">Open in</p>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {jumpTabs.map((t, i) => (
              <button key={t.key} onClick={() => onJump(t.key)} className={`kt-qf-jump ${i === 0 ? 'kt-qf-jump-primary' : ''}`}>
                <t.Icon className="h-4 w-4" />
                <span className="truncate">{t.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="px-4">
        <p className="text-[10px] font-cinzel uppercase tracking-[0.2em] text-muted-foreground mb-1.5">Items, newest first</p>
        <div className="rounded-xl border border-border divide-y divide-border overflow-hidden">
          {shown.map(r => (
            <div key={r.id} className="flex items-center gap-3 px-3 py-2 bg-background/40">
              <div className="min-w-0 flex-1">
                <p className="text-[13px] truncate">
                  {r.orderId && <span className="font-mono text-primary mr-1.5">{r.orderId}</span>}
                  {r.itemDescription || 'Item'}
                </p>
                <p className="text-[11px] text-muted-foreground truncate">
                  {r.dateOfLive ? formatDateShort(r.dateOfLive) : 'No date'}
                  {gramsLabel(r) ? ` · ${gramsLabel(r)}` : ''}
                  {r.liverName ? ` · ${r.liverName}` : ''}
                  {` · ${whereLabel(r)}`}
                </p>
              </div>
              <div className="text-right shrink-0">
                <StatusBadge status={r.status} className="rounded-full !text-[9px]" />
                {!restricted && <p className="text-[11px] font-medium mt-0.5">AED {Math.round(calcItemPriceAED(r)).toLocaleString()}</p>}
              </div>
            </div>
          ))}
        </div>
        {c.items.length > shown.length && (
          <p className="text-[11px] text-muted-foreground mt-2 text-center">and {c.items.length - shown.length} older items. Open a tab above to see them all.</p>
        )}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="mb-1">
      <p className="px-4 pt-2 pb-1 text-[10px] font-cinzel uppercase tracking-[0.2em] text-muted-foreground">{title}</p>
      {children}
    </div>
  );
}

function initialsOf(name: string): string {
  const parts = name.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Bold the part of the text the query matched. */
function Highlight({ text, query }: { text: string; query: string }) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return <>{text}</>;
  const lower = text.toLowerCase();
  const marks = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i !== -1) { for (let j = i; j < i + w.length; j++) marks[j] = true; i = lower.indexOf(w, i + w.length); }
  }
  const out: React.ReactNode[] = [];
  let i = 0;
  while (i < text.length) {
    const on = marks[i];
    let j = i;
    while (j < text.length && marks[j] === on) j++;
    const part = text.slice(i, j);
    out.push(on ? <mark key={i} className="bg-primary/20 text-foreground rounded-sm">{part}</mark> : <span key={i}>{part}</span>);
    i = j;
  }
  return <>{out}</>;
}
