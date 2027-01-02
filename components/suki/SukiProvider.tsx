"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { DatabaseRowType } from '@/types';
import { generateInvoiceNumber, getSuki, saveSukiConfig, syncSukiCounts, updateSukiCard, type SukiOp } from '@/lib/api';
import { cardMoneyLookup } from '@/lib/cardMoney';
import { boxFromStatus } from '@/lib/fulfilment';
import { customerKey } from '@/lib/customerId';
import { profileFor } from '@/lib/customerMemory';
import { useCustomerMemory } from '@/lib/useCustomerMemory';
import { DATA_CHANGED_EVENT } from '@/lib/useLiveSync';
import { todayLocalISO } from '@/lib/businessConfig';
import { RATES_CHANGED_EVENT, goldTimesFor, type GoldTime } from '@/lib/ratesStore';
import {
  buildSuki, calcStamps, calcText, gainedBy, noStampReason, parseSukiConfig, rewardsReady, sukiKeyOf, sukiRate, sukiType, sumSukiGrams, takenDay, MAX_STAMPS,
  type MsgKey, type SukiCard, type SukiConfig, type SukiState,
} from '@/lib/suki';
import SukiDialogs, { type SukiWin } from './SukiDialogs';

export interface SukiCtx {
  cfg: SukiConfig;
  cards: SukiCard[];
  states: Map<string, SukiState>;
  records: DatabaseRowType[];
  today: string;
  /** The gold rate now (newest typed today): 18K and 24K, 0 until someone typed it today. */
  goldToday: number;
  gold24Today: number;
  /** The customer's private card link, '' until their card is made. */
  linkOf: (s: SukiState) => string;
  can: { staff: boolean; admin: boolean; superAdmin: boolean };
  stateOf: (r: Pick<DatabaseRowType, 'customerId' | 'minerName'>) => SukiState | undefined;
  byName: (name: string) => SukiState | undefined;
  /** Suki reseller price per gram for an item on a day, at the newest rate of that day; 0 when that rate isn't typed. */
  rateOn: (item: Pick<DatabaseRowType, 'category' | 'tog'>, day: string) => number;
  /** The same for every rate typed that day, oldest first. */
  ratesOn: (item: Pick<DatabaseRowType, 'category' | 'tog'>, day: string) => { at: string; rate: number }[];
  /** "18K AED 404 · SP AED 409 · …" at the rate now. */
  rateLine: string;
  open: (w: SukiWin | null) => void;
  /** Call after items were marked Picked Up (or a walk-in was saved). */
  afterTaken: (ids: number[], opts?: { invoice?: boolean }) => void;
  change: (s: Pick<SukiState, 'key' | 'name'>, op: SukiOp) => Promise<SukiCard | null>;
  saveConfig: (cfg: SukiConfig) => Promise<boolean>;
  /** Why the cards couldn't be read, or ''. */
  loadError: string;
  reload: () => void;
  onRefresh: () => Promise<void> | void;
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  /** `number`: the invoice these items join, else a new one is made. */
  numberInvoice: (rows: DatabaseRowType[], number?: string) => Promise<void>;
  userEmail?: string;
}

const Ctx = createContext<SukiCtx | null>(null);
/** null when this customer doesn't use the suki card. */
export const useSuki = () => useContext(Ctx);

interface Props {
  on: boolean;
  records: DatabaseRowType[];
  roles: string[];
  userEmail?: string;
  onRefresh: () => Promise<void> | void;
  onUpdate: (rowId: number, fields: Partial<DatabaseRowType>) => Promise<void>;
  onBulkUpdate: (u: { rowId: number; fields: Partial<DatabaseRowType> }[]) => Promise<void>;
  /** Set by the page: told about every status change to Picked Up. */
  takenRef: React.MutableRefObject<((ids: number[]) => void) | null>;
  children: ReactNode;
}

const NONE: DatabaseRowType[] = [];
const NO_GOLD: GoldTime = ['', 0, 0];

export function SukiProvider(props: Props) {
  return props.on ? <Active {...props} /> : <Ctx.Provider value={null}>{props.children}</Ctx.Provider>;
}

function Active({ records, roles, userEmail, onRefresh, onUpdate, onBulkUpdate, takenRef, children }: Props) {
  const [data, setData] = useState<{ cfg: SukiConfig; cards: SukiCard[]; linkBase: string } | null>(null);
  const [loadError, setLoadError] = useState('');
  const [win, setWin] = useState<SukiWin | null>(null);
  const [queue, setQueue] = useState<SukiWin[]>([]);
  const [, setRatesV] = useState(0);

  const reload = useCallback(async () => {
    try {
      const res = await getSuki();
      setData(res && { cfg: parseSukiConfig(res.config), cards: res.cards, linkBase: res.linkBase });
      setLoadError('');
    } catch (e) {
      console.error('Suki cards could not be loaded:', e);
      setLoadError('Check the internet, then tap Try again.');
    }
  }, []);
  useEffect(() => {
    void reload();
    const bump = () => setRatesV(v => v + 1);
    const again = () => { void reload(); };
    window.addEventListener(DATA_CHANGED_EVENT, again);
    window.addEventListener(RATES_CHANGED_EVENT, bump);
    return () => { window.removeEventListener(DATA_CHANGED_EVENT, again); window.removeEventListener(RATES_CHANGED_EVENT, bump); };
  }, [reload]);

  const { memory, loaded: memoryLoaded } = useCustomerMemory(data ? records : NONE);
  const cfg = useMemo(() => data?.cfg ?? parseSukiConfig(''), [data]);
  const cards = useMemo(() => data?.cards ?? [], [data]);
  const states = useMemo(() => {
    const moneyOf = cardMoneyLookup(records);
    return buildSuki({ records, cfg, cards, isReseller: n => profileFor(n, memory)?.type === 'Reseller', dueOf: r => moneyOf([r])?.due ?? 0 });
  }, [records, cfg, cards, memory]);
  const names = useMemo(() => new Map([...states.values()].map(s => [customerKey(s.name), s])), [states]);
  const live = useRef({ records, states, cfg });
  live.current = { records, states, cfg };

  const today = todayLocalISO();
  const can = { staff: roles.some(r => ['super_admin', 'admin', 'dispatch', 'accounts'].includes(r)), admin: roles.some(r => r === 'super_admin' || r === 'admin'), superAdmin: roles.includes('super_admin') };

  // Livers and the customer's card page can't count by themselves (prices need the
  // staff screens), so the count is saved with the card shortly after it changes.
  const sent = useRef(new Map<string, number>());
  useEffect(() => {
    if (!data || !memoryLoaded || !can.staff || !records.length) return;
    const t = setTimeout(async () => {
      const counts = [...states.values()].filter(s => !s.reseller || s.card).map(s => ({ key: s.card?.key ?? s.key, name: s.name, count: s.count, was: s.card?.stored ?? 0 }))
        // Two screens that disagree must not keep correcting each other.
        .filter(c => c.count !== c.was && (sent.current.get(c.key) ?? 0) < 6);
      if (!counts.length) return;
      for (const c of counts) sent.current.set(c.key, (sent.current.get(c.key) ?? 0) + 1);
      try {
        const { cards: saved } = await syncSukiCounts({ counts: counts.map(({ key, name, count }) => ({ key, name, count })) });
        const keys = new Set(saved.map(c => c.key));
        setData(d => d && { ...d, cards: [...d.cards.filter(c => !keys.has(c.key)), ...saved] });
      } catch (e) { console.warn('Suki counts could not be saved:', e); }
    }, 2500);
    return () => clearTimeout(t);
  }, [data, memoryLoaded, can.staff, records.length, states]);

  /** What to show the staff for one customer who just took items home. */
  const afterFlush = useCallback((ids: number[], invoice?: boolean) => {
    const { records: all, states: st, cfg: c } = live.current;
    const groups = new Map<string, DatabaseRowType[]>();
    for (const r of all) if (ids.includes(r.id)) groups.set(sukiKeyOf(r), [...(groups.get(sukiKeyOf(r)) ?? []), r]);
    const next: SukiWin[] = [];
    for (const [key, rows] of groups) {
      const s = st.get(key);
      if (!s) continue;
      const day = takenDay(rows[0]);
      const why = noStampReason(rows, s, c, day);
      const adding = sumSukiGrams(rows);
      const unpaid = rows.some(r => s.unpaidIds.includes(r.id));
      const gained = unpaid || why ? 0 : gainedBy(rows, s, c, day);
      if (gained > 0) next.push({ t: s.card?.createdAt ? 'msg' : 'make', key, k: messageFor(s, c), gained, rows });
      else {
        if (unpaid) toast.message(`${s.name}: stamps wait until this is fully paid.`);
        else if (why) { if (invoice || (c.start && day < c.start)) toast.message(`${s.name}: ${why}`, { duration: 8000 }); }
        else { const x = calcText(calcStamps(0, s, c, day)); toast.message(`${s.name}: ${s.gramsByDay[day] ?? adding} g today, ${x.gain}. ${x.rest}`); }
        if (invoice) next.push({ t: 'inv', rows });
      }
    }
    if (next.length) { setWin(next[0]); setQueue(next.slice(1)); }
  }, []);

  const pending = useRef<{ ids: Set<number>; at: number; invoice?: boolean; timer?: ReturnType<typeof setTimeout> }>({ ids: new Set(), at: 0 });
  const afterTaken = useCallback((ids: number[], opts?: { invoice?: boolean }) => {
    const p = pending.current;
    ids.forEach(i => p.ids.add(i));
    p.at = Date.now();
    p.invoice = opts?.invoice;
    const wait = (ms: number) => { clearTimeout(p.timer); p.timer = setTimeout(flush, ms); };
    // Items are often marked one by one: never open over an open list or window,
    // and give time to mark the customer's other pick up items.
    const flush = () => {
      if (document.querySelector('[data-radix-popper-content-wrapper],[role="dialog"][data-state="open"]')) { wait(400); return; }
      const keys = new Set(live.current.records.filter(r => p.ids.has(r.id)).map(sukiKeyOf));
      const moreWaiting = !p.invoice && live.current.records.some(r => !p.ids.has(r.id) && keys.has(sukiKeyOf(r)) && boxFromStatus(r.status) === 'pickup');
      if (moreWaiting && Date.now() - p.at < 5000) { wait(500); return; }
      const list = [...p.ids];
      p.ids.clear();
      afterFlush(list, p.invoice);
    };
    wait(opts?.invoice ? 200 : 600);
  }, [afterFlush]);
  useEffect(() => { takenRef.current = can.staff ? afterTaken : null; return () => { takenRef.current = null; }; }, [takenRef, afterTaken, can.staff]);

  const change = useCallback(async (s: Pick<SukiState, 'key' | 'name'>, op: SukiOp) => {
    try {
      const { card, error } = await updateSukiCard({ key: live.current.states.get(s.key)?.card?.key ?? s.key, name: s.name, change: op });
      if (!card) { toast.error(error || 'Not saved. Try again.'); return null; }
      setData(d => (d ? { ...d, cards: [...d.cards.filter(c => c.key !== card.key), card] } : d));
      return card;
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Not saved. Try again.'); return null; }
  }, []);
  const saveConfig = useCallback(async (next: SukiConfig) => {
    try {
      await saveSukiConfig({ config: JSON.stringify(next) });
      setData(d => ({ cards: d?.cards ?? [], linkBase: d?.linkBase ?? '', cfg: next }));
      return true;
    } catch (e) { toast.error(e instanceof Error ? e.message : 'Not saved. Try again.'); return false; }
  }, []);
  /** One invoice number for all items of a walk-in, made the same way as Admin's "Gen". */
  const numberInvoice = useCallback(async (rows: DatabaseRowType[], number?: string) => {
    const r = rows[0];
    const [y, m, d] = takenDay(r).split('-');
    const { invoiceNumber } = number ? { invoiceNumber: number } : await generateInvoiceNumber({ prefix: `${m}${d}${y.slice(2)}`, recordId: r.id, dateOfLive: r.dateOfLive || '', minerName: r.minerName || '', rowKey: r.rowKey || undefined });
    await onBulkUpdate(rows.map(x => ({ rowId: x.id, fields: { pureWeight: invoiceNumber, invoiceNumber } })));
  }, [onBulkUpdate]);

  const close = useCallback(() => { setWin(queue[0] ?? null); setQueue(q => q.slice(1)); }, [queue]);
  const open = useCallback((w: SukiWin | null) => { if (w) setWin(w); else close(); }, [close]);

  const now = goldTimesFor(today).at(-1) ?? NO_GOLD;
  const value: SukiCtx = {
    loadError, reload: () => { void reload(); },
    cfg, cards, states, records, today, can, open, afterTaken, change, saveConfig, onRefresh, onUpdate, numberInvoice, userEmail,
    goldToday: now[1], gold24Today: now[2],
    linkOf: s => (data?.linkBase && s.card?.links?.[0] ? data.linkBase + s.card.links[0] : ''),
    stateOf: r => states.get(sukiKeyOf(r)) ?? names.get(customerKey(r.minerName ?? '')),
    byName: n => names.get(customerKey(n)),
    rateOn: (item, day) => sukiRate(item, goldTimesFor(day).at(-1) ?? NO_GOLD, cfg),
    ratesOn: (item, day) => goldTimesFor(day).map(g => ({ at: g[0], rate: sukiRate(item, g, cfg) })).filter(x => x.rate > 0),
    rateLine: (['18K', 'SP', 'EF', '24K'] as const).filter(k => sukiType({ category: k }, cfg)).map(k => { const v = sukiRate({ category: k }, now, cfg); return v ? `${k} AED ${v}` : `${k} waiting for its gold rate`; }).join(' · '),
  };
  return (
    <Ctx.Provider value={value}>
      {children}
      {win && <SukiDialogs ctx={value} win={win} />}
    </Ctx.Provider>
  );
}

export function messageFor(s: SukiState, cfg: SukiConfig): MsgKey {
  if (s.count >= MAX_STAMPS) return 'full';
  if (rewardsReady(s, cfg).length) return 'reward';
  return s.card?.log.length ? 'stamp' : 'card';
}
