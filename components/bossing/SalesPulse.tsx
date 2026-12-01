"use client";

/**
 * Bossing "Sales pulse": the numbers above, drawn. Sales over time, where
 * orders end up (ordered → confirmed → shipped → delivered, and what was
 * lost), and who sells the most (livers, pages, customers).
 *
 * Everything follows the dashboard's filters (period, liver, search), uses the
 * tenant's own theme colours, and names nobody that isn't in the tenant's data.
 */

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { BarChart3, Filter, Radio, Store, Table2, Users, X, XCircle } from 'lucide-react';
import { format } from 'date-fns';
import type { DatabaseRowType } from '@/types';
import { calcItemPriceAED, sumGrams } from '@/lib/calculations';
import { adminBucket } from '@/lib/adminBuckets';
import { dayKey, fulfilmentStage, isCancelledOrReturned, isSold } from '@/lib/fulfilment';
import { normalizeMinerName } from '@/lib/formatters';
import { isUnitMode } from '@/lib/businessConfig';
import { DashCard } from '@/components/ui/dash';

interface Props {
  /** Items in the dashboard's current filter (period, liver, search). */
  records: DatabaseRowType[];
  /** The same, but for every liver, so the liver ranking can compare them. */
  allLiverRecords: DatabaseRowType[];
  /** The date an item counts on (sold items on their ship day), as the dashboard filters. */
  saleDate: (r: DatabaseRowType) => string | undefined;
  selectedLiver: string;
  onSelectLiver: (liver: string) => void;
  onOpenCustomer?: (customerId: string, name: string) => void;
}

// ── Formatting ──────────────────────────────────────────────────────────────

function compact(v: number): string {
  const a = Math.abs(v);
  if (a >= 1_000_000) return `${(v / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (a >= 10_000) return `${(v / 1_000).toFixed(a >= 100_000 ? 0 : 1).replace(/\.0$/, '')}K`;
  return Math.round(v).toLocaleString();
}
const aed = (v: number) => `AED ${Math.round(v).toLocaleString()}`;
const aedShort = (v: number) => `AED ${compact(v)}`;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0);
function weight(items: DatabaseRowType[]): string {
  if (isUnitMode()) return '';
  const g = sumGrams(items);
  return g > 0 ? `${g >= 100 ? Math.round(g).toLocaleString() : g.toFixed(1)}g` : '';
}
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// ── Time buckets ────────────────────────────────────────────────────────────

type Grain = 'day' | 'week' | 'month';
interface Slot { start: Date; value: number; items: DatabaseRowType[]; customers: Set<string> }

function parseDay(k: string): Date {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function slotStart(d: Date, grain: Grain): Date {
  if (grain === 'month') return new Date(d.getFullYear(), d.getMonth(), 1);
  if (grain === 'week') {
    const s = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    s.setDate(s.getDate() - ((s.getDay() + 6) % 7)); // Monday
    return s;
  }
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}
function nextSlot(d: Date, grain: Grain): Date {
  if (grain === 'month') return new Date(d.getFullYear(), d.getMonth() + 1, 1);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (grain === 'week' ? 7 : 1));
}
const slotKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

function slotLabel(d: Date, grain: Grain, long = false): string {
  if (grain === 'month') return format(d, long ? 'MMMM yyyy' : "MMM ''yy");
  if (grain === 'week') return long ? `Week of ${format(d, 'MMM d, yyyy')}` : format(d, 'MMM d');
  return format(d, long ? 'EEE, MMM d, yyyy' : 'MMM d');
}

function buildSlots(items: DatabaseRowType[], saleDate: Props['saleDate']): { slots: Slot[]; grain: Grain } {
  // Typos like "2062" or "1970" would stretch the axis to nothing: keep the
  // last 5 years up to two months ahead.
  const now = Date.now();
  const min = now - 5 * 366 * 86_400_000, max = now + 62 * 86_400_000;
  const dated: { d: Date; r: DatabaseRowType }[] = [];
  for (const r of items) {
    const k = dayKey(saleDate(r));
    if (!k) continue;
    const d = parseDay(k);
    if (d.getTime() < min || d.getTime() > max) continue;
    dated.push({ d, r });
  }
  if (!dated.length) return { slots: [], grain: 'day' };
  let lo = dated[0].d, hi = dated[0].d;
  for (const x of dated) { if (x.d < lo) lo = x.d; if (x.d > hi) hi = x.d; }
  const spanDays = Math.round((hi.getTime() - lo.getTime()) / 86_400_000);
  const grain: Grain = spanDays <= 62 ? 'day' : spanDays <= 380 ? 'week' : 'month';
  const slots: Slot[] = [];
  const index = new Map<string, Slot>();
  for (let s = slotStart(lo, grain); s <= hi; s = nextSlot(s, grain)) {
    const slot: Slot = { start: s, value: 0, items: [], customers: new Set() };
    slots.push(slot);
    index.set(slotKey(s), slot);
  }
  for (const { d, r } of dated) {
    const slot = index.get(slotKey(slotStart(d, grain)));
    if (!slot) continue;
    slot.value += calcItemPriceAED(r);
    slot.items.push(r);
    const who = normalizeMinerName(r.minerName).toLowerCase();
    if (who) slot.customers.add(who);
  }
  return { slots, grain };
}

/** 0 and 3–5 round steps that cover `max`. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0];
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw) ?? 10 * p;
  const ticks: number[] = [];
  for (let t = 0; t < max + step * 0.999; t += step) ticks.push(Math.round(t * 100) / 100);
  return ticks;
}

// ── Pieces ──────────────────────────────────────────────────────────────────

function ViewToggle({ table, onChange }: { table: boolean; onChange: (t: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!table)}
      aria-pressed={table}
      className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[10px] font-semibold text-muted-foreground transition-colors hover:text-foreground"
      title={table ? 'Show the chart' : 'Show as a table'}
    >
      {table ? <BarChart3 className="h-3 w-3" /> : <Table2 className="h-3 w-3" />}
      {table ? 'Chart' : 'Table'}
    </button>
  );
}

function SimpleTable({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="max-h-64 overflow-auto rounded-lg border border-border">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-card">
          <tr className="border-b border-border text-left text-[10px] uppercase tracking-wider text-muted-foreground">
            {head.map((h, i) => <th key={h} className={`px-2.5 py-1.5 font-semibold ${i > 0 ? 'text-right' : ''}`}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-border/50 last:border-0">
              {r.map((c, j) => <td key={j} className={`px-2.5 py-1.5 ${j > 0 ? 'text-right tabular-nums' : ''}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Columns over time with a hover / tap / arrow-key readout. */
function SalesChart({ slots, grain }: { slots: Slot[]; grain: Grain }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const H = 200, padL = 46, padR = 6, padT = 20, padB = 24;
  const plotW = width - padL - padR, plotH = H - padT - padB, base = padT + plotH;
  const max = Math.max(0, ...slots.map(s => s.value));
  const ticks = niceTicks(max);
  const top = ticks[ticks.length - 1] || 1;
  const slotW = plotW / Math.max(1, slots.length);
  const barW = Math.max(2, Math.min(24, slotW - 2));
  const y = (v: number) => base - (v / top) * plotH;
  const cx = (i: number) => padL + slotW * i + slotW / 2;
  const peak = slots.reduce((best, s, i) => (s.value > (slots[best]?.value ?? -1) ? i : best), 0);
  const labelEvery = Math.max(1, Math.ceil(slots.length / Math.max(1, Math.floor(plotW / 58))));

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - rect.left - padL) / slotW);
    setHover(i >= 0 && i < slots.length ? i : null);
  };
  const onKey = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    setHover(h => {
      const cur = h ?? (e.key === 'ArrowRight' ? -1 : slots.length);
      return Math.max(0, Math.min(slots.length - 1, cur + (e.key === 'ArrowRight' ? 1 : -1)));
    });
  };

  const h = hover !== null ? slots[hover] : null;
  const tipW = 196;
  const tipLeft = hover !== null ? Math.max(0, Math.min(width - tipW, cx(hover) - tipW / 2)) : 0;

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <svg
        width={width}
        height={H}
        className="block touch-pan-y outline-none focus-visible:ring-1 focus-visible:ring-ring rounded"
        role="img"
        aria-label={`Sales by ${grain}. Highest: ${slotLabel(slots[peak].start, grain, true)}, ${aed(slots[peak].value)}. Use left and right arrows to read each ${grain}.`}
        tabIndex={0}
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHover(null); }}
        onKeyDown={onKey}
        onBlur={() => setHover(null)}
      >
        {/* Grid + y ticks */}
        {ticks.map(t => (
          <g key={t}>
            <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} stroke="hsl(var(--border))" strokeWidth={1} shapeRendering="crispEdges" />
            <text x={padL - 6} y={y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill="hsl(var(--muted-foreground))" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {max >= 10_000 ? compact(t) : Math.round(t).toLocaleString()}
            </text>
          </g>
        ))}
        {/* Crosshair band */}
        {hover !== null && (
          <rect x={padL + slotW * hover} y={padT} width={slotW} height={plotH} fill="hsl(var(--foreground))" opacity={0.05} />
        )}
        {/* Columns: rounded data end, square on the baseline */}
        {slots.map((s, i) => {
          if (s.value <= 0) return null;
          const x = cx(i) - barW / 2;
          const yy = y(s.value);
          const r = Math.min(4, barW / 2, base - yy);
          return (
            <path
              key={i}
              d={`M${x},${base}L${x},${yy + r}Q${x},${yy} ${x + r},${yy}L${x + barW - r},${yy}Q${x + barW},${yy} ${x + barW},${yy + r}L${x + barW},${base}Z`}
              fill="hsl(var(--primary))"
              opacity={hover === null || hover === i ? 1 : 0.45}
            />
          );
        })}
        {/* Label only the best slot */}
        {slots[peak] && slots[peak].value > 0 && hover === null && (() => {
          const text = aedShort(slots[peak].value);
          const half = text.length * 3.2;
          const x = Math.max(padL + half, Math.min(width - padR - half, cx(peak)));
          return (
            <text x={x} y={y(slots[peak].value) - 6} textAnchor="middle" fontSize={10} fontWeight={700} fill="hsl(var(--foreground))">
              {text}
            </text>
          );
        })()}
        {/* X labels */}
        {slots.map((s, i) => (i % labelEvery === 0 ? (
          <text key={i} x={cx(i)} y={H - 6} textAnchor="middle" fontSize={10} fill="hsl(var(--muted-foreground))">
            {slotLabel(s.start, grain)}
          </text>
        ) : null))}
      </svg>
      {h && (
        <div
          className="pointer-events-none absolute top-0 z-10 rounded-lg border border-border bg-popover px-3 py-2 shadow-lg"
          style={{ left: tipLeft, width: tipW }}
          role="status"
        >
          <p className="text-sm font-bold text-foreground">{aed(h.value)}</p>
          <p className="text-[11px] text-muted-foreground">{slotLabel(h.start, grain, true)}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {h.items.length ? [plural(h.items.length, 'item'), weight(h.items), plural(h.customers.size, 'customer')].filter(Boolean).join(' · ') : 'No sales'}
          </p>
        </div>
      )}
    </div>
  );
}

interface RankRow { key: string; label: string; value: number; sub: string; customerId?: string }

/** Ranked horizontal bars, biggest first, the tail folded into "Others". */
function RankedBars({ rows, emphasis, onPick, pickHint, canPick }: {
  rows: RankRow[];
  emphasis?: string;
  onPick?: (row: RankRow) => void;
  pickHint?: string;
  canPick?: (row: RankRow) => boolean;
}) {
  const max = Math.max(1, ...rows.filter(r => r.key !== '__others__').map(r => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map(r => {
        if (r.key === '__others__') {
          return (
            <li key={r.key} className="flex items-baseline gap-2 border-t border-border/60 pt-2 text-[11px] text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">+ {r.label}</span>
              <span className="shrink-0 tabular-nums">{aedShort(r.value)} · {r.sub}</span>
            </li>
          );
        }
        const dim = !!emphasis && r.key !== emphasis;
        const clickable = !!onPick && (!canPick || canPick(r));
        const body = (
          <>
            <div className="flex items-baseline gap-2">
              <span className={`min-w-0 flex-1 truncate text-xs font-semibold ${dim ? 'text-muted-foreground' : 'text-foreground'}`}>{r.label}</span>
              <span className="shrink-0 text-xs font-bold tabular-nums text-foreground">{aedShort(r.value)}</span>
            </div>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-2 flex-1">
                <div
                  className="h-2 rounded-r transition-[width] duration-500"
                  style={{ width: `${Math.max(1.5, (r.value / max) * 100)}%`, background: dim ? 'hsl(var(--muted-foreground) / 0.35)' : 'hsl(var(--primary))' }}
                />
              </div>
              <span className="w-24 shrink-0 truncate text-right text-[10px] text-muted-foreground">{r.sub}</span>
            </div>
          </>
        );
        return (
          <li key={r.key}>
            {clickable ? (
              <button type="button" onClick={() => onPick!(r)} title={pickHint} className="-mx-1.5 block w-[calc(100%+0.75rem)] rounded-lg px-1.5 py-1 text-left transition-colors hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                {body}
              </button>
            ) : (
              <div className="py-1">{body}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function rank(items: DatabaseRowType[], keyOf: (r: DatabaseRowType) => { key: string; label: string } | null, top = 5, keep?: string): RankRow[] {
  const groups = new Map<string, { label: string; items: DatabaseRowType[]; value: number; customerId?: string }>();
  for (const r of items) {
    const k = keyOf(r);
    if (!k) continue;
    let g = groups.get(k.key);
    if (!g) { g = { label: k.label, items: [], value: 0 }; groups.set(k.key, g); }
    g.items.push(r);
    g.value += calcItemPriceAED(r);
    if (!g.customerId && r.customerId) g.customerId = String(r.customerId);
  }
  const sorted = [...groups.entries()].sort((a, b) => b[1].value - a[1].value);
  // The selected entry always stays visible, even outside the top.
  let head = sorted.slice(0, top);
  if (keep && !head.some(([k]) => k === keep)) {
    const kept = sorted.find(([k]) => k === keep);
    if (kept) head = [...sorted.slice(0, top - 1), kept];
  }
  const headKeys = new Set(head.map(([k]) => k));
  const tail = sorted.filter(([k]) => !headKeys.has(k));
  const rows: RankRow[] = head.map(([key, g]) => ({
    key, label: g.label, value: g.value, customerId: g.customerId,
    sub: [plural(g.items.length, 'item'), weight(g.items)].filter(Boolean).join(' · '),
  }));
  if (tail.length) {
    const tailItems = tail.flatMap(([, g]) => g.items);
    rows.push({
      key: '__others__',
      label: `${tail.length} other${tail.length !== 1 ? 's' : ''}`,
      value: tail.reduce((s, [, g]) => s + g.value, 0),
      sub: [plural(tailItems.length, 'item'), weight(tailItems)].filter(Boolean).join(' · '),
    });
  }
  return rows;
}

// ── The section ─────────────────────────────────────────────────────────────

export default function SalesPulse({ records, allLiverRecords, saleDate, selectedLiver, onSelectLiver, onOpenCustomer }: Props) {
  const [tables, setTables] = useState<Record<string, boolean>>({});
  const view = (k: string) => ({ table: !!tables[k], onChange: (t: boolean) => setTables(p => ({ ...p, [k]: t })) });

  const live = useMemo(() => records.filter(r => !isCancelledOrReturned(r)), [records]);
  const { slots, grain } = useMemo(() => buildSlots(live, saleDate), [live, saleDate]);
  const total = useMemo(() => live.reduce((s, r) => s + calcItemPriceAED(r), 0), [live]);

  const funnel = useMemo(() => {
    const ordered = records;
    const lost = records.filter(isCancelledOrReturned);
    const alive = records.filter(r => !isCancelledOrReturned(r));
    const confirmed = alive.filter(r => {
      const b = adminBucket(r, false);
      return b !== 'mined' && b !== 'wfdp' && b !== 'verif';
    });
    const shipped = confirmed.filter(r => isSold(r) || ['dispatched', 'delivered'].includes(fulfilmentStage(r.status)));
    const delivered = shipped.filter(r => fulfilmentStage(r.status) === 'delivered');
    const value = (xs: DatabaseRowType[]) => xs.reduce((s, r) => s + calcItemPriceAED(r), 0);
    return {
      total: ordered.length,
      stages: [
        { key: 'ordered', label: 'Ordered', hint: 'Every item in this period', n: ordered.length, v: value(ordered) },
        { key: 'confirmed', label: 'Confirmed', hint: 'Paid, downpayment, COD or on its way', n: confirmed.length, v: value(confirmed) },
        { key: 'shipped', label: 'Shipped', hint: 'Dispatched, delivered or picked up', n: shipped.length, v: value(shipped) },
        { key: 'delivered', label: 'Delivered', hint: 'Delivered or picked up', n: delivered.length, v: value(delivered) },
      ],
      lost: { n: lost.length, v: value(lost) },
    };
  }, [records]);

  const liverRows = useMemo(() => rank(
    allLiverRecords.filter(r => !isCancelledOrReturned(r)),
    r => { const n = String(r.liverName ?? '').trim().toUpperCase(); return n ? { key: n, label: n } : null; },
    5,
    selectedLiver !== 'all' ? selectedLiver : undefined,
  ), [allLiverRecords, selectedLiver]);
  const pageRows = useMemo(() => rank(live, r => {
    const p = String(r.page ?? '').trim().replace(/\s+/g, ' ');
    return p ? { key: p.toLowerCase(), label: p } : null;
  }), [live]);
  const customerRows = useMemo(() => rank(live, r => {
    const n = normalizeMinerName(r.minerName);
    return n ? { key: n.toLowerCase(), label: n } : null;
  }), [live]);

  if (records.length === 0) return null;

  const best = slots.reduce<Slot | null>((b, s) => (s.value > (b?.value ?? 0) ? s : b), null);
  const activeSlots = slots.filter(s => s.value > 0).length;
  const grainWord = grain === 'day' ? 'day' : grain === 'week' ? 'week' : 'month';

  return (
    <section className="kt-stagger mb-6 grid gap-3 lg:grid-cols-3" aria-label="Sales pulse">
      {/* Sales over time */}
      <DashCard
        className="lg:col-span-2"
        icon={<BarChart3 className="h-3.5 w-3.5" />}
        title={`Sales by ${grainWord}`}
        action={<ViewToggle {...view('sales')} />}
      >
        <div className="mb-3 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <p className="text-2xl font-bold text-foreground">{aed(total)}</p>
          <p className="text-[11px] text-muted-foreground">
            {plural(live.length, 'item')}{weight(live) ? ` · ${weight(live)}` : ''}
            {best && activeSlots > 1 ? <> · best {grainWord} <span className="font-semibold text-foreground">{slotLabel(best.start, grain)}</span> ({aedShort(best.value)})</> : null}
          </p>
        </div>
        {slots.length === 0 ? (
          <p className="py-10 text-center text-xs text-muted-foreground">No dated sales in this period.</p>
        ) : tables.sales ? (
          <SimpleTable
            head={[grainWord[0].toUpperCase() + grainWord.slice(1), 'Sales', 'Items', 'Customers']}
            rows={[...slots].reverse().filter(s => s.value > 0 || s.items.length).map(s => [slotLabel(s.start, grain, true), aed(s.value), s.items.length, s.customers.size])}
          />
        ) : (
          <SalesChart slots={slots} grain={grain} />
        )}
        <p className="mt-2 text-[10px] text-muted-foreground">Order value without cancelled or returned items. Shipped items count on their ship day, the rest on their live day, like the totals above.</p>
      </DashCard>

      {/* Funnel */}
      <DashCard icon={<Filter className="h-3.5 w-3.5" />} title="Where orders end up" action={<ViewToggle {...view('funnel')} />}>
        {tables.funnel ? (
          <SimpleTable
            head={['Stage', 'Items', 'Share', 'Value']}
            rows={[
              ...funnel.stages.map(s => [s.label, s.n, `${pct(s.n, funnel.total)}%`, aed(s.v)]),
              ['Cancelled / returned', funnel.lost.n, `${pct(funnel.lost.n, funnel.total)}%`, aed(funnel.lost.v)],
            ]}
          />
        ) : (
          <div className="space-y-3">
            {funnel.stages.map((s, i) => {
              const share = pct(s.n, funnel.total);
              const prev = i > 0 ? funnel.stages[i - 1].n : 0;
              return (
                <div key={s.key} title={s.hint}>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-xs font-semibold text-foreground">{s.label}</span>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      <span className="font-bold text-foreground">{s.n.toLocaleString()}</span>
                      {i > 0 && <> · {share}%</>}
                    </span>
                  </div>
                  <div className="mt-1 h-3 w-full rounded-r bg-transparent">
                    <div className="h-3 rounded-r transition-[width] duration-500" style={{ width: `${Math.max(s.n ? 1.5 : 0, share)}%`, background: 'hsl(var(--primary))' }} />
                  </div>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">
                    {aedShort(s.v)}
                    {i > 0 && prev > 0 && <> · {pct(s.n, prev)}% of {funnel.stages[i - 1].label.toLowerCase()}</>}
                  </p>
                </div>
              );
            })}
            <div className="flex items-center gap-2 rounded-lg border border-destructive/25 bg-destructive/5 px-2.5 py-2">
              <XCircle className="h-4 w-4 shrink-0 text-destructive" />
              <span className="flex-1 text-xs font-semibold text-foreground">Cancelled / returned</span>
              <span className="text-xs tabular-nums text-muted-foreground">
                <span className="font-bold text-foreground">{funnel.lost.n.toLocaleString()}</span> · {pct(funnel.lost.n, funnel.total)}% · {aedShort(funnel.lost.v)}
              </span>
            </div>
          </div>
        )}
      </DashCard>

      {/* Leaderboards */}
      <DashCard
        icon={<Radio className="h-3.5 w-3.5" />}
        title="Top livers"
        action={selectedLiver !== 'all' ? (
          <button type="button" onClick={() => onSelectLiver('all')} className="flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground">
            <X className="h-3 w-3" /> All livers
          </button>
        ) : <ViewToggle {...view('livers')} />}
      >
        {liverRows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">No liver names on these items.</p>
        ) : tables.livers ? (
          <SimpleTable head={['Liver', 'Sales', 'Items']} rows={liverRows.map(r => [r.label, aed(r.value), r.sub])} />
        ) : (
          <>
            <RankedBars
              rows={liverRows}
              emphasis={selectedLiver !== 'all' ? selectedLiver : undefined}
              onPick={(r) => onSelectLiver(r.key === selectedLiver ? 'all' : r.key)}
              pickHint="Show only this liver"
            />
            <p className="mt-3 text-[10px] text-muted-foreground">Tap a liver to see the whole dashboard for them.</p>
          </>
        )}
      </DashCard>

      <DashCard icon={<Store className="h-3.5 w-3.5" />} title="Top pages" action={<ViewToggle {...view('pages')} />}>
        {pageRows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">No page names on these items.</p>
        ) : tables.pages ? (
          <SimpleTable head={['Page', 'Sales', 'Items']} rows={pageRows.map(r => [r.label, aed(r.value), r.sub])} />
        ) : (
          <RankedBars rows={pageRows} />
        )}
      </DashCard>

      <DashCard icon={<Users className="h-3.5 w-3.5" />} title="Top customers" action={<ViewToggle {...view('customers')} />}>
        {customerRows.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">No customers in this period.</p>
        ) : tables.customers ? (
          <SimpleTable head={['Customer', 'Sales', 'Items']} rows={customerRows.map(r => [r.label, aed(r.value), r.sub])} />
        ) : (
          <RankedBars
            rows={customerRows}
            onPick={onOpenCustomer ? (r) => { if (r.customerId) onOpenCustomer(r.customerId, r.label); } : undefined}
            canPick={(r) => !!r.customerId}
            pickHint="Open this customer's history"
          />
        )}
      </DashCard>
    </section>
  );
}
