"use client";

/**
 * Admin "Inbox": every customer waiting on Admin in ONE list, and the chosen
 * customer's card open beside it — instead of opening page → section → day →
 * customer one by one. Finish a customer and the next one is already there.
 *
 * It reuses the exact cards of the page view (AdminClientCard /
 * ReviewChasingCard), grouped the same way, so every control and rule is the
 * same; only the way you get to them changes.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ChevronLeft, ChevronRight, Inbox, ListChecks, Package, ShieldCheck, Clock, Sparkles } from 'lucide-react';
import type { DatabaseRowType } from '@/types';
import { applySearch, formatDate, groupByMiner, groupByMinerName } from '@/lib/formatters';
import { adminBucket, adminPageName, groupByDay, UNKNOWN_DATE, type AdminBucket } from '@/lib/adminBuckets';
import { calcGroupBalance, isOverdue } from '@/lib/calculations';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import AdminClientCard from './AdminClientCard';
import ReviewChasingCard from './ReviewChasingCard';

type BulkUpdate = (updates: { rowId: number; fields: Partial<DatabaseRowType> }[]) => Promise<void>;

interface Props {
  records: DatabaseRowType[];
  searchQuery: string;
  needsActionOnly: boolean;
  reviewHidden: boolean;
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  onBulkUpdate?: BulkUpdate;
  userEmail?: string;
  onRefresh?: () => void;
}

/** Literal class names (Tailwind only keeps classes it can see). */
const SECTIONS: { key: AdminBucket; label: string; short: string; text: string; soft: string; dot: string; Icon: typeof Clock }[] = [
  { key: 'mined', label: 'Mined items', short: 'Pending', text: 'text-primary', soft: 'bg-primary/15', dot: 'bg-primary', Icon: Sparkles },
  { key: 'wfdp', label: 'Waiting for DP / Tamara & Tabby', short: 'WFDP', text: 'text-warning', soft: 'bg-warning/15', dot: 'bg-warning', Icon: Clock },
  { key: 'verif', label: 'Payment for verification', short: 'Verif', text: 'text-info', soft: 'bg-info/15', dot: 'bg-info', Icon: ShieldCheck },
  { key: 'review', label: 'Review chasing', short: 'Review', text: 'text-attention', soft: 'bg-attention/15', dot: 'bg-attention', Icon: ListChecks },
  { key: 'hold', label: 'Items on hold', short: 'On hold', text: 'text-hold', soft: 'bg-hold/15', dot: 'bg-hold', Icon: Package },
];
const SECTION_OF = Object.fromEntries(SECTIONS.map(s => [s.key, s])) as Record<AdminBucket, (typeof SECTIONS)[number]>;

interface Entry {
  key: string;
  section: AdminBucket;
  page: string;
  day: string;
  name: string;
  items: DatabaseRowType[];
  owed: number;
  overdue: number;
  chased: boolean;
}

type Filter = 'all' | AdminBucket;

const VIEW_KEY = 'kt_admin_inbox_filter';

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/** Height of the app's sticky headers (app bar / page title), whichever is taller. */
function stuckHeight(): number {
  return Array.from(document.querySelectorAll<HTMLElement>('.kt-appbar, .kt-pagehead'))
    .reduce((m, h) => Math.max(m, h.offsetHeight), 0);
}

/** Scrolls so `el` starts just below the app's sticky headers. */
function scrollBelowHeaders(el: HTMLElement | null | undefined, extra = 8) {
  if (!el) return;
  window.scrollTo({ top: Math.max(0, el.getBoundingClientRect().top + window.scrollY - stuckHeight() - extra) });
}

function owedOf(items: DatabaseRowType[]): number {
  const active = items.filter(r => {
    const s = (r.status || '').toLowerCase();
    return s !== 'cancelled' && s !== 'completed' && s !== 'delivered';
  });
  return active.length ? Math.round(Math.max(0, calcGroupBalance(active))) : 0;
}

function dayLabel(day: string): string {
  if (!day) return '';
  if (day === UNKNOWN_DATE) return 'No live date';
  const f = formatDate(day);
  const year = `, ${new Date().getFullYear()}`;
  return f.endsWith(year) ? f.slice(0, -year.length) : f;
}

export default function AdminInbox({ records, searchQuery, needsActionOnly, reviewHidden, onUpdate, onBulkUpdate, userEmail, onRefresh }: Props) {
  const [filter, setFilter] = useState<Filter>(() => {
    try {
      const v = localStorage.getItem(VIEW_KEY);
      if (v === 'all' || SECTIONS.some(s => s.key === v)) return v as Filter;
    } catch { /* private mode */ }
    return 'all';
  });
  useEffect(() => { try { localStorage.setItem(VIEW_KEY, filter); } catch { /* ignore */ } }, [filter]);
  const [page, setPage] = useState('all');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const lastIndex = useRef(0);
  // Phones: the list, or one customer full screen.
  const [mobileDetail, setMobileDetail] = useState(false);
  const detailTop = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  // Desktop: the list stays in view just under the sticky headers while the
  // customer's card scrolls.
  const [headerH, setHeaderH] = useState(96);
  useEffect(() => {
    const measure = () => setHeaderH(stuckHeight() || 96);
    measure();
    const heads = document.querySelectorAll<HTMLElement>('.kt-appbar, .kt-pagehead');
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    heads.forEach(h => ro?.observe(h));
    window.addEventListener('resize', measure);
    return () => { ro?.disconnect(); window.removeEventListener('resize', measure); };
  }, []);

  // Every Admin customer card, grouped exactly like the page view.
  const all = useMemo(() => {
    const visible = applySearch(records, searchQuery).filter(r => {
      const b = adminBucket(r, reviewHidden);
      if (!b) return false;
      if (needsActionOnly && !isOverdue(r)) return false;
      return true;
    });
    const byPage = new Map<string, { name: string; items: DatabaseRowType[] }>();
    for (const r of visible) {
      const name = adminPageName(r);
      const k = name.toLowerCase();
      if (!byPage.has(k)) byPage.set(k, { name, items: [] });
      byPage.get(k)!.items.push(r);
    }
    const out: Entry[] = [];
    const push = (section: AdminBucket, page: string, day: string, name: string, items: DatabaseRowType[], chased = false) => {
      out.push({
        key: `${section}|${page.toLowerCase()}|${day}|${name}`,
        section, page, day, name, items, chased,
        owed: section === 'review' ? 0 : owedOf(items),
        overdue: items.filter(isOverdue).length,
      });
    };
    for (const { name: pageName, items } of byPage.values()) {
      const inBucket = (b: AdminBucket) => items.filter(r => adminBucket(r, reviewHidden) === b);
      for (const b of ['mined', 'wfdp', 'verif'] as AdminBucket[]) {
        for (const [day, byMiner] of groupByDay(inBucket(b))) {
          for (const [name, its] of byMiner) push(b, pageName, day, name, its);
        }
      }
      for (const [name, its] of groupByMinerName(inBucket('review'))) push('review', pageName, '', name, its, its[0]?.reviewChasing === 'Chased');
      for (const [name, its] of groupByMiner(inBucket('hold'))) push('hold', pageName, '', name, its);
    }
    const order = Object.fromEntries(SECTIONS.map((s, i) => [s.key, i]));
    const dated = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
    return out.sort((a, b) =>
      order[a.section] - order[b.section]
      // Review: not chased yet first.
      || Number(a.chased) - Number(b.chased)
      // Newest live day first, like the page view.
      || (dated(a.day) !== dated(b.day) ? (dated(a.day) ? -1 : 1) : b.day.localeCompare(a.day))
      || a.page.localeCompare(b.page)
      || a.name.localeCompare(b.name));
  }, [records, searchQuery, needsActionOnly, reviewHidden]);

  const pages = useMemo(() => {
    const m = new Map<string, { name: string; n: number }>();
    for (const e of all) {
      const k = e.page.toLowerCase();
      if (!m.has(k)) m.set(k, { name: e.page, n: 0 });
      if (e.section !== 'hold') m.get(k)!.n++;
    }
    return [...m.entries()].sort((a, b) => a[1].name.localeCompare(b[1].name));
  }, [all]);
  // A page that's gone (all done, or searched away) falls back to all pages.
  const pageKey = page !== 'all' && pages.some(([k]) => k === page) ? page : 'all';

  const inPage = useMemo(() => (pageKey === 'all' ? all : all.filter(e => e.page.toLowerCase() === pageKey)), [all, pageKey]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: 0 };
    for (const s of SECTIONS) c[s.key] = 0;
    for (const e of inPage) {
      c[e.section]++;
      // "All" is the work to do: parked (on hold) customers have their own tab.
      if (e.section !== 'hold') c.all++;
    }
    return c;
  }, [inPage]);
  const list = useMemo(() => inPage.filter(e => (filter === 'all' ? e.section !== 'hold' : e.section === filter)), [inPage, filter]);

  // The chosen customer; when they leave the list (status changed, done),
  // the next one in line takes their place.
  let index = selectedKey ? list.findIndex(e => e.key === selectedKey) : -1;
  if (index === -1 && list.length) index = Math.min(lastIndex.current, list.length - 1);
  const current = index >= 0 ? list[index] : null;
  useEffect(() => { if (index >= 0) lastIndex.current = index; }, [index]);
  // Phones show the customer full screen; with nobody left, back to the list.
  const showDetail = mobileDetail && !!current;
  useEffect(() => { if (mobileDetail && !current) setMobileDetail(false); }, [mobileDetail, current]);
  // A new customer (picked, or the next one after a status change): if the
  // page was scrolled down the last card, bring the new card's top into view.
  const currentKey = current?.key;
  useEffect(() => {
    const el = detailTop.current;
    if (!currentKey || !el || el.offsetParent === null) return;
    if (el.getBoundingClientRect().top < stuckHeight()) scrollBelowHeaders(el);
  }, [currentKey]);

  const select = useCallback((i: number) => {
    const e = list[i];
    if (!e) return;
    lastIndex.current = i;
    setSelectedKey(e.key);
    setMobileDetail(true);
    requestAnimationFrame(() => {
      const row = listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(e.key)}"]`);
      if (window.matchMedia('(min-width: 1024px)').matches) {
        // Desktop: keep the row in view inside the list.
        row?.scrollIntoView({ block: 'nearest' });
      } else {
        // Phones: the customer starts just under the sticky headers.
        scrollBelowHeaders(detailTop.current);
      }
    });
  }, [list]);

  const backToList = () => {
    setMobileDetail(false);
    requestAnimationFrame(() => {
      const row = current ? listRef.current?.querySelector<HTMLElement>(`[data-entry="${CSS.escape(current.key)}"]`) : null;
      scrollBelowHeaders(row ?? listRef.current, 120);
    });
  };

  // J / K (or [ and ]) move through customers, as in a mail inbox.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(input|textarea|select)$/i.test(el.tagName) || el.closest('[role="combobox"]'))) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"][data-state="open"]')) return;
      const k = e.key.toLowerCase();
      if (k === 'j' || k === ']') { e.preventDefault(); select(Math.min(list.length - 1, index + 1)); }
      if (k === 'k' || k === '[') { e.preventDefault(); select(Math.max(0, index - 1)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [select, index, list.length]);

  const chips: { key: Filter; label: string }[] = [
    { key: 'all', label: 'All' },
    ...SECTIONS.filter(s => counts[s.key] > 0 || filter === s.key).map(s => ({ key: s.key as Filter, label: s.short })),
  ];

  const totalOwed = list.reduce((s, e) => s + e.owed, 0);

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(300px,360px)_minmax(0,1fr)]">
      {/* ── The list ── */}
      <div
        className={`${showDetail ? 'hidden lg:block' : 'block'} lg:sticky lg:top-[var(--kt-inbox-top)] lg:self-start`}
        style={{ '--kt-inbox-top': `${headerH + 12}px`, '--kt-inbox-max': `calc(100vh - ${headerH + 28}px)` } as React.CSSProperties}
      >
        <div className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card lg:max-h-[var(--kt-inbox-max)]">
          <div className="shrink-0 space-y-2.5 border-b border-border p-3">
            <div className="flex items-center gap-2">
              <Inbox className="h-4 w-4 text-primary" />
              <span className="flex-1 text-sm font-bold">To do <span className="font-normal text-muted-foreground">· {list.length} customer{list.length !== 1 ? 's' : ''}</span></span>
              {totalOwed > 0 && <span className="text-[11px] font-semibold text-warning">AED {totalOwed.toLocaleString()} owed</span>}
            </div>
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Section">
              {chips.map(c => {
                const s = c.key === 'all' ? null : SECTION_OF[c.key as AdminBucket];
                const on = filter === c.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    role="tab"
                    aria-selected={on}
                    onClick={() => { setFilter(c.key); setSelectedKey(null); lastIndex.current = 0; }}
                    className={`flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition-colors ${
                      on ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-background text-muted-foreground hover:text-foreground'
                    }`}
                  >
                    {s && <span className={`h-1.5 w-1.5 rounded-full ${on ? 'bg-primary-foreground' : s.dot}`} />}
                    {c.label}
                    <span className={on ? 'opacity-80' : 'opacity-60'}>{counts[c.key]}</span>
                  </button>
                );
              })}
            </div>
            {pages.length > 1 && (
              <Select value={pageKey} onValueChange={(v) => { setPage(v); setSelectedKey(null); lastIndex.current = 0; }}>
                <SelectTrigger className="h-8 border-border bg-background text-xs">
                  <SelectValue placeholder="All pages" />
                </SelectTrigger>
                <SelectContent className="border-border bg-popover">
                  <SelectItem value="all" className="text-xs">All pages ({all.filter(e => e.section !== 'hold').length})</SelectItem>
                  {pages.map(([k, p]) => <SelectItem key={k} value={k} className="text-xs">{p.name} ({p.n})</SelectItem>)}
                </SelectContent>
              </Select>
            )}
          </div>

          <div ref={listRef} className="lg:min-h-0 lg:flex-1 lg:overflow-y-auto" role="listbox" aria-label="Customers waiting on Admin">
            {list.length === 0 && (
              <div className="px-4 py-12 text-center">
                <p className="text-sm font-semibold">All clear 🎉</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {searchQuery ? 'No customer matches your search here.' : needsActionOnly ? 'Nothing overdue.' : 'Nobody is waiting in this list.'}
                </p>
              </div>
            )}
            {list.map((e, i) => {
              const s = SECTION_OF[e.section];
              const newSection = filter === 'all' && (i === 0 || list[i - 1].section !== e.section);
              const on = current?.key === e.key;
              return (
                <div key={e.key}>
                  {newSection && (
                    <div className={`sticky top-0 z-[1] flex items-center gap-1.5 border-b border-border/60 bg-card/95 px-3 py-1.5 text-[10px] font-black uppercase tracking-[0.15em] backdrop-blur ${s.text}`}>
                      <s.Icon className="h-3 w-3" /> {s.label}
                      <span className="ml-auto font-bold text-muted-foreground">{counts[e.section]}</span>
                    </div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={on}
                    data-entry={e.key}
                    onClick={() => select(i)}
                    className={`relative flex w-full items-center gap-3 border-b border-border/50 px-3 py-2.5 text-left transition-colors ${
                      on ? 'bg-primary/10' : 'hover:bg-secondary/40'
                    }`}
                  >
                    {on && <span className="absolute inset-y-0 left-0 w-[3px] bg-primary" />}
                    <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${s.soft} ${s.text}`}>
                      {initials(e.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5">
                        <span className={`truncate text-[13px] font-semibold ${e.chased ? 'text-muted-foreground' : 'text-foreground'}`}>{e.name}</span>
                        {e.overdue > 0 && <AlertTriangle className="h-3 w-3 shrink-0 text-destructive" aria-label="Overdue" />}
                      </span>
                      <span className="block truncate text-[11px] text-muted-foreground">
                        {[e.page, dayLabel(e.day), `${e.items.length} item${e.items.length !== 1 ? 's' : ''}`].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      {e.section === 'review' ? (
                        <span className={`text-[10px] font-semibold ${e.chased ? 'text-muted-foreground' : 'text-attention'}`}>{e.chased ? 'Chased' : 'To chase'}</span>
                      ) : e.owed > 0 ? (
                        <span className="text-[11px] font-bold tabular-nums text-warning">AED {e.owed.toLocaleString()}</span>
                      ) : (
                        <span className="text-[10px] font-semibold text-success">Paid</span>
                      )}
                      {e.overdue > 0 && <span className="block text-[10px] font-semibold text-destructive">Overdue</span>}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
          {list.length > 1 && (
            <p className="hidden shrink-0 border-t border-border px-3 py-1.5 text-[10px] text-muted-foreground lg:block">
              Tip: press <kbd className="rounded border border-border bg-muted px-1">J</kbd> / <kbd className="rounded border border-border bg-muted px-1">K</kbd> for the next / previous customer.
            </p>
          )}
        </div>
      </div>

      {/* ── The chosen customer ── */}
      <div ref={detailTop} className={`${showDetail ? 'block' : 'hidden lg:block'} min-w-0`}>
        {current ? (
          <>
            <div className="mb-3 flex items-center gap-2">
              <button
                type="button"
                onClick={backToList}
                className="flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground lg:hidden"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> List
              </button>
              <span className={`flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${SECTION_OF[current.section].soft} ${SECTION_OF[current.section].text}`}>
                {SECTION_OF[current.section].short}
              </span>
              <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                {[current.page, dayLabel(current.day)].filter(Boolean).join(' · ')}
              </span>
              <span className="text-[11px] tabular-nums text-muted-foreground">{index + 1} / {list.length}</span>
              <button type="button" onClick={() => select(index - 1)} disabled={index <= 0} className="rounded-lg border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label="Previous customer" title="Previous (K)">
                <ChevronLeft className="h-4 w-4" />
              </button>
              <button type="button" onClick={() => select(index + 1)} disabled={index >= list.length - 1} className="rounded-lg border border-border p-1.5 text-muted-foreground hover:text-foreground disabled:opacity-40" aria-label="Next customer" title="Next (J)">
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            {current.section === 'review' ? (
              <ReviewChasingCard key={current.key} minerName={current.name} records={current.items} allRecords={records} onUpdate={onUpdate} onBulkUpdate={onBulkUpdate} />
            ) : (
              <AdminClientCard
                key={current.key}
                defaultExpanded
                minerName={current.name}
                records={current.items}
                allRecords={records}
                onUpdate={onUpdate}
                onBulkUpdate={onBulkUpdate}
                userEmail={userEmail}
                onRefresh={onRefresh}
              />
            )}
            {list.length > 1 && (
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button type="button" onClick={() => select(index - 1)} disabled={index <= 0} className="flex items-center justify-center gap-1.5 rounded-xl border border-border bg-card py-3 text-xs font-semibold text-muted-foreground hover:text-foreground disabled:opacity-40">
                  <ChevronLeft className="h-4 w-4" /> Previous
                </button>
                <button type="button" onClick={() => select(index + 1)} disabled={index >= list.length - 1} className="flex items-center justify-center gap-1.5 rounded-xl border border-primary/40 bg-primary/10 py-3 text-xs font-bold text-primary hover:bg-primary/15 disabled:opacity-40">
                  Next customer <ChevronRight className="h-4 w-4" />
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="hidden h-64 items-center justify-center rounded-2xl border border-dashed border-border text-sm text-muted-foreground lg:flex">
            Pick a customer on the left.
          </div>
        )}
      </div>
    </div>
  );
}
