/**
 * Suki (stamp) card rules. Plain module: no storage, no screen.
 *
 * Stamps are never typed in or stored: they are worked out from the orders
 * (gold weight picked up per day), so undoing or cancelling an order corrects
 * the card by itself. Only what an order can't say is stored per customer:
 * manual fixes, rewards given, the reseller unlock, messages sent.
 */
import type { DatabaseRowType } from '@/types';
import { customerKey } from '@/lib/customerId';
import { dayKey } from '@/lib/fulfilment';
import { formatDate } from '@/lib/formatters';
import { isPerPiece } from '@/lib/calculations';
import { metalOf } from '@/lib/metal';
import { karatOf, type ResellerKarat } from '@/lib/resellers';

export const MAX_STAMPS = 10;

export type MsgKey = 'card' | 'stamp' | 'reward' | 'full' | 'unlock' | 'hint';
export const MSG_LABEL: Record<MsgKey, string> = {
  card: 'First message with the card',
  stamp: 'New stamp',
  reward: 'Reward ready',
  full: 'Card is full',
  unlock: 'Reseller rate is on',
  hint: 'Add more grams',
};

export interface SukiReward { n: number; text: string }
export interface SukiConfig {
  /** First day that counts (yyyy-mm-dd). Empty = no stamps yet. */
  start: string;
  /** Grams for one stamp, and from which day: a change never touches older stamps. */
  grams: { from: string; g: number }[];
  rewards: SukiReward[];
  idPrefix: string;
  /** Remind when a suki reseller has no purchase for this many months. */
  months: number;
  /** Making charge per gram for suki resellers. 24K empty = the price is typed by hand. */
  mc: Record<ResellerKarat, number> & { '24K'?: number | null };
  messages: Record<MsgKey, string>;
}

export const DEFAULT_SUKI: SukiConfig = {
  start: '',
  grams: [{ from: '', g: 5 }],
  rewards: [],
  idPrefix: 'CR',
  months: 6,
  mc: { '18K': 0, SP: 0, EF: 0 },
  messages: {
    card: 'Hi {name}! Thank you for shopping at {shop}. This is your suki card. You have {count} of 10 stamps.\n\nSee your card here: {link}',
    stamp: 'Hi {name}! You got {gained} today. You now have {count} of 10 stamps on your suki card.\n\nSee your card here: {link}',
    reward: 'Hi {name}! You now have {count} of 10 stamps on your suki card. Your reward is ready: {reward}.\n\nSee your card here: {link}',
    full: 'Hi {name}! Your suki card is full, 10 of 10 stamps. We will message you when your reseller rate is on.\n\nSee your card here: {link}',
    unlock: 'Hi {name}! Your reseller rate is now on for your new gold orders. Your reseller ID is {id}.\n\nSee your card here: {link}',
    hint: 'Hi {name}! Your gold is {grams} g. That gives you {gained}. Add {more} g more and you get {next}.',
  },
};

export function parseSukiConfig(json: string): SukiConfig {
  let p: Partial<SukiConfig> = {};
  try { p = JSON.parse(json || '{}') ?? {}; } catch { /* malformed: defaults */ }
  return {
    ...DEFAULT_SUKI,
    ...p,
    grams: Array.isArray(p.grams) && p.grams.length ? p.grams : DEFAULT_SUKI.grams,
    rewards: Array.isArray(p.rewards) ? p.rewards : [],
    mc: { ...DEFAULT_SUKI.mc, ...p.mc },
    messages: { ...DEFAULT_SUKI.messages, ...p.messages },
  };
}

/** What is stored for one customer. */
export interface SukiCard {
  /** customerId, or the name key when the customer has none. */
  key: string;
  name: string;
  /** The name the customer chose for their own card. Only shown on the card; orders keep `name`. */
  nick?: string;
  /** A new name the customer asked for. The card keeps the old one until an admin approves. */
  ask?: { name: string; at: string };
  /** The last name asked for that was declined, so the customer's page can say so. */
  askNo?: string;
  /** When they asked (newest last), to limit how often. */
  nickAt?: string[];
  phone: string;
  createdAt: string;
  createdBy: string;
  waOk?: boolean;
  fixes: { at: string; day: string; by: string; n: number; why: string }[];
  given: { n: number; text: string; day: string; by: string }[];
  unlock?: { id: string; day: string; by: string } | null;
  /** Reseller rate looked at and kept on this day (stops the reminder). */
  keptOn?: string;
  removed: { id: string; at: string; day: string; by: string; why: string }[];
  /** Messages opened in WhatsApp; `c` = stamps the customer was told. */
  log: { k: MsgKey; at: string; by: string; c: number }[];
  /** Codes of the private card link. The first is the current one; a merged customer's old link keeps working. */
  links?: string[];
  /** Reseller IDs this customer no longer uses (after a merge), never given to someone else. */
  oldIds?: string[];
  /** The count saved in the sheet for livers and the card page (its own column). */
  stored?: number;
}

export const MAX_NICK = 30;
/** A name a customer typed for their card: tidy, or '' when it can't be used. */
export function cleanNick(v: unknown): string {
  const t = String(v ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!t || [...t].length > MAX_NICK || !/\p{L}/u.test(t)) return '';
  // Letters, numbers and normal name marks only: no links, no code.
  return /^[\p{L}\p{M}\p{N} .,'’&()\-]+$/u.test(t) && !/\bwww\b|\.(com|net|org|info|shop|link|ae|ph|me|io|ly|co)\b/i.test(t) ? t : '';
}

/** More than a saved count: made for the customer, or touched by staff. */
export const hasCard = (c: SukiCard | null | undefined) => !!c && !!(c.createdAt || c.unlock || c.fixes.length || c.removed.length || c.given.length);

/** Day the card started again from 0 (reseller rate removed), or ''. */
export const restartedOn = (c: SukiCard | null | undefined) => c?.removed.at(-1)?.day ?? '';

/** Two cards of the same person as one. `a` wins where only one value can stay. */
export function mergeCards(a: SukiCard, b: SukiCard): SukiCard {
  const by = <T,>(f: (x: T) => string) => (x: T, y: T) => f(x).localeCompare(f(y));
  // The same entry can sit on both when a card was added twice at once.
  const all = <T,>(x: T[], y: T[]) => [...new Map([...x, ...y].map(v => [JSON.stringify(v), v])).values()];
  const first = [a, b].filter(c => c.createdAt).sort(by(c => c.createdAt))[0];
  const retired = a.unlock && b.unlock && a.unlock.id !== b.unlock.id ? [b.unlock.id] : [];
  return {
    ...a,
    name: a.name || b.name, nick: a.nick || b.nick, ask: (a.ask?.at ?? '') >= (b.ask?.at ?? '') ? a.ask : b.ask, phone: a.phone || b.phone,
    createdAt: first?.createdAt ?? '', createdBy: first?.createdBy ?? '',
    waOk: a.waOk || b.waOk,
    fixes: all(a.fixes, b.fixes).sort(by(f => f.at)),
    given: all(a.given, b.given).sort(by(g => g.day)),
    removed: all(a.removed, b.removed).sort(by(r => r.at)),
    log: all(a.log, b.log).sort(by(l => l.at)).slice(-50),
    unlock: a.unlock ?? b.unlock ?? null,
    keptOn: [a.keptOn ?? '', b.keptOn ?? ''].sort()[1] || undefined,
    links: all(a.links ?? [], b.links ?? []),
    oldIds: all([...(a.oldIds ?? []), ...retired], b.oldIds ?? []),
    stored: Math.max(a.stored ?? 0, b.stored ?? 0),
  };
}

export interface StampLine { day: string; n: number; what: string; /** From gold picked up that day, not a manual fix. */ gold?: boolean }
export interface SukiState {
  key: string;
  name: string;
  phone: string;
  reseller: boolean;
  card: SukiCard | null;
  count: number;
  lines: StampLine[];
  /** Counted gold per day. */
  gramsByDay: Record<string, number>;
  /** Taken but not fully paid: stamps wait. */
  unpaidIds: number[];
  lastPurchase: string;
}

export const sukiKeyOf = (r: Pick<DatabaseRowType, 'customerId' | 'minerName'>) =>
  String(r.customerId ?? '').trim() || customerKey(r.minerName ?? '');

export const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const stampsText = (n: number) => `${n} stamp${n === 1 ? '' : 's'}`;

export function isWalkIn(r: DatabaseRowType): boolean {
  return /^(in-store|walk-in|walk in)$/i.test((r.modeOfSale || '').trim());
}
const isPicked = (r: DatabaseRowType) => /^picked ?up$/i.test((r.status || '').trim());
/** Given to the customer at the shop: a pick up marked Picked Up, or a walk-in sale. */
export function isTaken(r: DatabaseRowType): boolean {
  return isPicked(r) || (isWalkIn(r) && /^delivered$/i.test((r.status || '').trim()));
}
export const takenDay = (r: DatabaseRowType) => dayKey(r.deliveredDate) || dayKey(r.dateOfLive);

/** Gold grams that count for stamps: no silver, no gold bars, per piece only with its weight typed. */
export function sukiGrams(r: DatabaseRowType): number {
  const g = Number(r.grams) || 0;
  if (g <= 0 || metalOf(r) !== 'gold') return 0;
  if (/\bbars?\b/i.test(`${r.itemDescription ?? ''} ${r.category ?? ''}`)) return 0;
  return r2(isPerPiece(r) ? g * (Number(r.qty) || 1) : g);
}
export const sumSukiGrams = (rows: DatabaseRowType[]) => r2(rows.reduce((s, r) => s + sukiGrams(r), 0));

/** Grams for one stamp on a day. */
export function gramsPerStamp(cfg: SukiConfig, day: string): number {
  const list = [...cfg.grams].sort((a, b) => a.from.localeCompare(b.from));
  return ([...list].reverse().find(x => x.from <= day) ?? list[0]).g || 5;
}
export const stampsFor = (grams: number, per: number) => Math.floor(grams / per + 1e-9);

export interface SukiInput {
  records: DatabaseRowType[];
  cfg: SukiConfig;
  cards: SukiCard[];
  isReseller: (name: string) => boolean;
  /** Still to pay on the item's parcel, from the Accounts ledger. */
  dueOf: (r: DatabaseRowType) => number;
}

export function buildSuki({ records, cfg, cards, isReseller, dueOf }: SukiInput): Map<string, SukiState> {
  const out = new Map<string, SukiState>();
  const cardOf = new Map(cards.map(c => [c.key, c]));
  // ... also when staff corrected the name on such a card.
  const cardOfName = new Map(cards.filter(c => !/^CUST/i.test(c.key)).map(c => [customerKey(c.name), c]));
  // A card made before the customer had an ID is kept under the name.
  const used = new Set<string>();
  const byName = (name: string) => { const c = cardOfName.get(customerKey(name)); return c && !used.has(c.key) ? c : null; };
  const get = (key: string, name: string) => {
    let s = out.get(key);
    if (!s) {
      const card = cardOf.get(key) ?? cardOf.get(customerKey(name)) ?? byName(name);
      if (card) used.add(card.key);
      s = { key, name: card?.name || name, phone: card?.phone || '', reseller: isReseller(name), card, count: 0, lines: [], gramsByDay: {}, unpaidIds: [], lastPurchase: '' };
      out.set(key, s);
    }
    return s;
  };
  for (const r of records) {
    const key = sukiKeyOf(r);
    if (!key || !r.minerName) continue;
    const s = get(key, r.minerName);
    if (!s.phone && r.clientNumber) s.phone = String(r.clientNumber);
    if (/^(cancel|returned)/i.test((r.status || '').trim())) continue;
    const bought = dayKey(r.dateOfLive);
    if (bought > s.lastPurchase) s.lastPurchase = bought;
    if (!isTaken(r)) continue;
    const day = takenDay(r);
    if (day > s.lastPurchase) s.lastPurchase = day;
    const g = sukiGrams(r);
    if (s.reseller || !g || !cfg.start || day < cfg.start) continue;
    // After a reseller rate was removed, the card starts again from 0.
    const since = restartedOn(s.card);
    if (since && day <= since) continue;
    if (dueOf(r) > 0.5) { s.unpaidIds.push(r.id); continue; }
    s.gramsByDay[day] = r2((s.gramsByDay[day] ?? 0) + g);
  }
  for (const c of cards) if (!used.has(c.key)) get(c.key, c.name);
  for (const s of out.values()) {
    const since = s.card?.removed.at(-1)?.at;
    const lines: StampLine[] = Object.entries(s.gramsByDay).map(([day, g]) => ({ day, n: stampsFor(g, gramsPerStamp(cfg, day)), what: `${g} g picked up`, gold: true }));
    for (const f of s.card?.fixes ?? []) if (!since || f.at > since) lines.push({ day: f.day, n: f.n, what: `By hand, ${f.by}: ${f.why}` });
    lines.sort((a, b) => a.day.localeCompare(b.day));
    s.lines = lines;
    s.count = s.card?.unlock ? MAX_STAMPS : countLines(lines);
  }
  return out;
}
const countLines = (lines: StampLine[]) => lines.reduce((n, l) => Math.max(0, Math.min(MAX_STAMPS, n + l.n)), 0);

/** How many stamps these items added to the card (they are already counted in `s`). */
export function gainedBy(rows: DatabaseRowType[], s: SukiState, cfg: SukiConfig, day: string): number {
  const without = stampsFor(Math.max(0, r2((s.gramsByDay[day] ?? 0) - sumSukiGrams(rows))), gramsPerStamp(cfg, day));
  return Math.max(0, s.count - countLines(s.lines.map(l => (l.gold && l.day === day ? { ...l, n: without } : l))));
}

export const startsText = (cfg: SukiConfig) => `The suki card starts on ${formatDate(cfg.start)}. Sales before that day give no stamps.`;

/** Why these items give no stamps, or ''. */
export function noStampReason(rows: DatabaseRowType[], s: SukiState | undefined, cfg: SukiConfig, day: string): string {
  if (s?.reseller) return 'Reseller. No stamps and no card.';
  if (s?.card?.unlock) return 'Card is full. Reseller rate is on.';
  if (!sumSukiGrams(rows)) {
    return rows.some(r => isPerPiece(r) && metalOf(r) === 'gold') ? 'Per piece, no weight typed. No stamps.' : 'No gold jewellery here. No stamps.';
  }
  if (!cfg.start) return 'Suki card has no start date yet. Set it in Suki cards, Rules.';
  if (day < cfg.start) return startsText(cfg);
  return '';
}

export interface StampCalc {
  /** Counted gold already picked up that day. */
  before: number;
  adding: number;
  total: number;
  have: number;
  gain: number;
  /** Stamps the whole day makes. */
  dayStamps: number;
  /** Grams to add for one more stamp. */
  more: number;
  fills: boolean;
}
export function calcStamps(adding: number, s: SukiState | undefined, cfg: SukiConfig, day: string): StampCalc {
  const per = gramsPerStamp(cfg, day);
  const before = s?.gramsByDay[day] ?? 0;
  const total = r2(before + adding);
  const have = s?.count ?? 0;
  const dayStamps = stampsFor(total, per);
  const gain = Math.min(dayStamps - stampsFor(before, per), MAX_STAMPS - have);
  return { before, adding, total, have, gain, dayStamps, more: r2((dayStamps + 1) * per - total), fills: have + gain >= MAX_STAMPS };
}
/** What this customer already bought at the counter today, newest last. */
export function walkInsOf(records: DatabaseRowType[], s: Pick<SukiState, 'key'> | undefined, day: string): DatabaseRowType[] {
  if (!s) return [];
  return records.filter(r => sukiKeyOf(r) === s.key && isWalkIn(r) && isTaken(r) && takenDay(r) === day)
    .sort((a, b) => String(a.deliveredDate ?? '').localeCompare(String(b.deliveredDate ?? '')) || a.id - b.id);
}
/** "13 g today = 2 stamps. 2 g more makes 3." or '' when more gold gives no stamp. */
export function moreText(s: SukiState, cfg: SukiConfig, day: string): string {
  const k = calcStamps(0, s, cfg, day);
  if (!k.before || s.reseller || s.card?.unlock || s.count >= MAX_STAMPS) return '';
  return `${k.before} g today${k.dayStamps ? ` = ${stampsText(k.dayStamps)}` : ', no stamp yet'}. ${k.more} g more makes ${k.dayStamps + 1}.`;
}
export function calcText(k: StampCalc): { grams: string; gain: string; rest: string } {
  return {
    grams: k.before && k.adding ? `${k.total} g today (${k.before} + ${k.adding})` : `${k.total} g`,
    // The whole day's stamps, and how many of them are new when they already bought today.
    gain: !k.dayStamps ? 'no stamp yet' : k.before && k.adding ? `${stampsText(k.dayStamps)} (${k.gain || 'none'} new)` : stampsText(k.dayStamps),
    rest: k.fills ? 'This fills the card.' : `${k.more} g more makes ${k.dayStamps + 1}.`,
  };
}

export const rewardsReady = (s: SukiState, cfg: SukiConfig) => {
  const since = restartedOn(s.card);
  return cfg.rewards.filter(m => m.n <= s.count && !s.card?.given.some(g => g.n === m.n && (!since || g.day > since)));
};

/** Same day `months` earlier. */
export function monthsBefore(day: string, months: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - months, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 - months, Math.min(d, last))).toISOString().slice(0, 10);
}
export function isQuiet(s: SukiState, cfg: SukiConfig, today: string): boolean {
  if (!s.card?.unlock) return false;
  const limit = monthsBefore(today, cfg.months);
  return s.lastPurchase < limit && (s.card.keptOn ?? '') < limit && s.card.unlock.day < limit;
}

export function nextSukiId(cards: SukiCard[], prefix: string): string {
  let max = 0;
  for (const c of cards) for (const id of [c.unlock?.id, ...(c.oldIds ?? []), ...c.removed.map(x => x.id)]) {
    const m = /(\d+)\s*$/.exec(id ?? '');
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${prefix || 'CR'}-${String(max + 1).padStart(4, '0')}`;
}

export type SukiType = ResellerKarat | '24K';
type Priced = Pick<DatabaseRowType, 'category' | 'tog'>;

/** Which making charge an item gets, or null when its price is typed by hand (per piece, 21K, 22K, 24K without a charge). */
export function sukiType(item: Priced, cfg: SukiConfig): SukiType | null {
  const cat = String(item.category ?? '');
  const k = karatOf(cat);
  if (k === 'PC') return null;
  const carat = /(\d\d)\s*K/i.exec(String(item.tog ?? ''))?.[1] ?? (/24\s*K|GOLD\s*BAR/i.test(cat) ? '24' : '18');
  if (carat === '24') return cfg.mc['24K'] == null ? null : '24K';
  return carat === '18' ? k : null;
}

/** Suki reseller price per gram: the gold rate of the item's own carat + making charge. SP and EF are 18K. 0 when it can't be worked out. */
export function sukiRate(item: Priced, [, k18, k24]: readonly [string, number, number], cfg: SukiConfig): number {
  const k = sukiType(item, cfg);
  const gold = k === '24K' ? k24 : k18;
  return k && gold > 0 ? r2(gold + (cfg.mc[k] || 0)) : 0;
}

/** WhatsApp number: digits with country code, or ''. UAE numbers may be typed as 05X. */
export function waNumber(v: string): string {
  let d = String(v ?? '').replace(/[^\d+]/g, '').replace(/^\+/, '').replace(/^00/, '');
  if (/^05\d{8}$/.test(d)) d = `971${d.slice(1)}`;
  else if (/^5\d{8}$/.test(d)) d = `971${d}`;
  return /^[1-9]\d{8,14}$/.test(d) ? d : '';
}
export function firstName(name: string): string {
  const w = String(name).trim().split(/\s+/)[0] ?? '';
  return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
}
export const fillMessage = (tpl: string, v: Record<string, string | number>) => tpl.replace(/\{(\w+)\}/g, (m, k) => (v[k] === undefined ? m : String(v[k])));
