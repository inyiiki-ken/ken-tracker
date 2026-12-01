/**
 * "Collect payments": customers whose live-sale orders are still unpaid
 * (Waiting for Details / Pending / Waiting for Downpayment / Tabby / Tamara),
 * ranked so the admin chases the right people first, plus the ready-to-send
 * WhatsApp reminder for each one.
 *
 * Nothing here is tenant-specific: the message uses the tenant's own company
 * name and its own saved template / payment details (Settings → App config),
 * else a neutral built-in one.
 */

import type { DatabaseRowType } from '@/types';
import { adminBucket } from '@/lib/adminBuckets';
import { calcGroupBalance, calcItemPriceAED, calcTotalPaid, isOverdue } from '@/lib/calculations';
import { dayKey } from '@/lib/fulfilment';
import { formatDate, normalizeMinerName } from '@/lib/formatters';
import { isUnitMode } from '@/lib/businessConfig';
import { trimAudit } from '@/lib/auditTrim';

/** Written to each item's change history when a reminder is sent. */
export const REMINDER_NOTE = 'Payment reminder sent';
const REMINDER_LINE = /^(\S+) \| ([^|]*?) \| Payment reminder sent/;

export const DEFAULT_REMINDER_TEMPLATE = [
  'Hi {name}! 💛',
  '',
  'Thank you for your order from {company} ({date}). Here is your summary:',
  '',
  '{items}',
  '',
  'Shipping & charges: {shipping}',
  'Total: {total}',
  'Paid: {paid}',
  'Balance: {balance}',
  '',
  '{payment_details}',
  'Kindly send your payment or downpayment so we can secure your items for you. Just reply here with your receipt. Thank you! 🙏',
].join('\n');

/** The placeholders the template understands, for the editor's help chips. */
export const REMINDER_PLACEHOLDERS: { key: string; label: string }[] = [
  { key: '{name}', label: 'Customer name' },
  { key: '{company}', label: 'Your company' },
  { key: '{date}', label: 'Live date(s)' },
  { key: '{items}', label: 'Item list' },
  { key: '{count}', label: 'No. of items' },
  { key: '{shipping}', label: 'Shipping & charges' },
  { key: '{total}', label: 'Total' },
  { key: '{paid}', label: 'Paid so far' },
  { key: '{balance}', label: 'Balance' },
  { key: '{payment_details}', label: 'Payment details' },
];

export interface CollectCustomer {
  /** Normalised customer name, the queue key. */
  key: string;
  name: string;
  fbName: string;
  phone: string;
  page: string;
  items: DatabaseRowType[];
  /** Items + shipping/charges, so Total − Paid = Balance. */
  total: number;
  /** Shipping, card surcharge and other charges on top of the items. */
  extras: number;
  paid: number;
  balance: number;
  /** Oldest live day of the open items (YYYY-MM-DD when known). */
  oldestDay: string;
  newestDay: string;
  /** Whole days since the oldest open item went live. */
  ageDays: number;
  overdue: boolean;
  /** When this customer was last reminded (ms), and by whom. */
  lastReminderAt: number;
  lastReminderBy: string;
  reminderCount: number;
}

function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** The newest reminder written in these items' change history. */
function reminderInfo(items: DatabaseRowType[]): { at: number; by: string; count: number } {
  let at = 0, by = '';
  const days = new Set<string>();
  for (const r of items) {
    for (const line of String(r.auditTrail ?? '').split('\n')) {
      const m = REMINDER_LINE.exec(line.trim());
      if (!m) continue;
      const t = Date.parse(m[1]);
      if (!Number.isFinite(t)) continue;
      days.add(m[1].slice(0, 10));
      if (t > at) { at = t; by = m[2].trim(); }
    }
  }
  return { at, by, count: days.size };
}

/** Everyone with an unpaid balance on an open (not yet paid) order. */
export function buildCollectQueue(records: DatabaseRowType[], reviewHidden: boolean, now = Date.now()): CollectCustomer[] {
  const groups = new Map<string, DatabaseRowType[]>();
  for (const r of records) {
    const b = adminBucket(r, reviewHidden);
    if (b !== 'mined' && b !== 'wfdp') continue;
    const name = normalizeMinerName(r.minerName);
    if (!name) continue;
    const key = name.toLowerCase();
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const out: CollectCustomer[] = [];
  for (const [key, items] of groups) {
    const balance = Math.round(Math.max(0, calcGroupBalance(items)));
    if (balance <= 0) continue;
    const itemsTotal = Math.round(items.reduce((s, r) => s + calcItemPriceAED(r), 0));
    const paid = Math.round(items.reduce((s, r) => s + calcTotalPaid(r), 0));
    // Whatever the balance carries beyond the items (shipping, card surcharge).
    const extras = Math.max(0, balance + paid - itemsTotal);
    const total = itemsTotal + extras;
    const days = items.map(r => dayKey(r.dateOfLive)).filter(Boolean).sort();
    const oldestDay = days[0] ?? '';
    const newestDay = days[days.length - 1] ?? '';
    const oldestMs = oldestDay ? Date.parse(`${oldestDay}T12:00:00`) : NaN;
    const ageDays = Number.isFinite(oldestMs) ? Math.max(0, Math.floor((startOfDay(now) - startOfDay(oldestMs)) / 86_400_000)) : 0;
    // Newest order's phone / FB name / page wins, like the customer card.
    const newestFirst = [...items].sort((a, b) => String(dayKey(b.dateOfLive)).localeCompare(String(dayKey(a.dateOfLive))));
    const pick = (f: (r: DatabaseRowType) => unknown) => String(newestFirst.map(f).find(v => String(v ?? '').trim()) ?? '').trim();
    const rem = reminderInfo(items);
    out.push({
      key,
      name: normalizeMinerName(items[0].minerName),
      fbName: pick(r => r.fbProfileName),
      phone: pick(r => r.clientNumber),
      page: pick(r => r.page),
      items,
      total, extras, paid, balance,
      oldestDay, newestDay, ageDays,
      overdue: items.some(isOverdue),
      lastReminderAt: rem.at,
      lastReminderBy: rem.by,
      reminderCount: rem.count,
    });
  }
  return out;
}

/** True when the customer was already reminded today (local day). */
export function remindedToday(c: Pick<CollectCustomer, 'lastReminderAt'>, now = Date.now()): boolean {
  return c.lastReminderAt > 0 && c.lastReminderAt >= startOfDay(now);
}

/**
 * Chase order: not yet reminded today first, then overdue, then the biggest
 * balance, then the oldest order.
 */
export function sortCollectQueue(list: CollectCustomer[], now = Date.now()): CollectCustomer[] {
  return [...list].sort((a, b) =>
    Number(remindedToday(a, now)) - Number(remindedToday(b, now))
    || Number(b.overdue) - Number(a.overdue)
    || b.balance - a.balance
    || b.ageDays - a.ageDays
    || a.name.localeCompare(b.name));
}

/**
 * The number to open in WhatsApp (digits with country code), or '' when it
 * can't be told — then WhatsApp lets the admin pick the chat instead.
 */
export function whatsappNumber(raw: string | undefined): string {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  // Several numbers in one cell ("050… / 056…"): the first one.
  const first = s.split(/[\/,;]| or /i)[0].trim();
  if (first.startsWith('+')) return first.replace(/\D/g, '');
  const d = first.replace(/\D/g, '');
  if (!d) return '';
  if (d.startsWith('00')) return d.slice(2);
  if (/^05\d{8}$/.test(d)) return `971${d.slice(1)}`;   // UAE mobile 05x xxx xxxx
  if (/^5\d{8}$/.test(d)) return `971${d}`;
  if (/^09\d{9}$/.test(d)) return `63${d.slice(1)}`;    // PH mobile 09xx xxx xxxx
  if (/^9\d{9}$/.test(d)) return `63${d}`;
  if (d.length >= 11 && d.length <= 15 && !d.startsWith('0')) return d; // already international
  return '';
}

export function whatsappLink(phone: string, message: string): string {
  const n = whatsappNumber(phone);
  return `https://wa.me/${n}?text=${encodeURIComponent(message)}`;
}

/** "JOANNA dela CRUZ" → "Joanna Dela Cruz" (names are often typed in capitals). */
function titleCase(s: string): string {
  return s.toLowerCase().split(/(\s+|-)/).map(w => w.charAt(0).toUpperCase() + w.slice(1)).join('');
}

const money = (v: number) => `AED ${Math.round(v).toLocaleString()}`;

function itemLine(r: DatabaseRowType): string {
  const bits: string[] = [];
  const code = String(r.orderId ?? '').trim();
  const desc = String(r.itemDescription ?? '').trim() || 'Item';
  bits.push(code ? `${code} ${desc}` : desc);
  const g = Number(r.grams);
  if (!isUnitMode() && Number.isFinite(g) && g > 0) bits.push(`${g}g`);
  const price = calcItemPriceAED(r);
  if (price > 0) bits.push(money(price));
  return `• ${bits.join(' – ')}`;
}

function dateText(c: CollectCustomer): string {
  if (!c.oldestDay) return 'our live';
  if (c.oldestDay === c.newestDay) return `live ${formatDate(c.oldestDay)}`;
  return `lives ${formatDate(c.oldestDay)} – ${formatDate(c.newestDay)}`;
}

/**
 * The message for one customer. A line whose only content is an empty
 * placeholder (no payment details saved, nothing paid yet) is dropped.
 */
export function renderReminder(template: string, c: CollectCustomer, opts: { company: string; paymentDetails: string }): string {
  const firstName = titleCase(c.name.split(' ')[0] || c.name);
  const values: Record<string, string> = {
    '{name}': firstName,
    '{fullname}': titleCase(c.name),
    '{shipping}': c.extras > 0 ? money(c.extras) : '',
    '{company}': opts.company.trim() || 'us',
    '{date}': dateText(c),
    '{items}': c.items.map(itemLine).join('\n'),
    '{count}': String(c.items.length),
    '{total}': c.total > 0 ? money(c.total) : '',
    '{paid}': c.paid > 0 ? money(c.paid) : '',
    '{balance}': money(c.balance),
    '{payment_details}': opts.paymentDetails.trim(),
  };
  const lines = (template.trim() || DEFAULT_REMINDER_TEMPLATE).split('\n');
  const out: string[] = [];
  for (const line of lines) {
    const keys = line.match(/\{[a-z_]+\}/g) ?? [];
    if (keys.length && keys.every(k => k in values && !values[k])) continue;
    out.push(line.replace(/\{[a-z_]+\}/g, k => (k in values ? values[k] : k)));
  }
  // No double blank lines left behind by dropped lines.
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The change-history update that records a reminder on each open item. */
export function reminderAuditUpdates(c: CollectCustomer, who: string, channel: 'WhatsApp' | 'copied', at = new Date()) {
  const line = `${at.toISOString()} | ${who || 'unknown'} | ${REMINDER_NOTE} (${channel}, balance ${money(c.balance)})`;
  return c.items.map(r => ({
    rowId: r.id,
    fields: { auditTrail: trimAudit([...String(r.auditTrail ?? '').split('\n').filter(Boolean), line], 20).join('\n') } as Partial<DatabaseRowType>,
  }));
}

/** "2h ago", "yesterday", "3 days ago". */
export function timeAgo(ms: number, now = Date.now()): string {
  if (!ms) return '';
  const mins = Math.max(0, Math.round((now - ms) / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (startOfDay(ms) === startOfDay(now)) return `${hours}h ago`;
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (days === 1) return 'yesterday';
  return `${days} days ago`;
}

/** "ana@crown.ae" → "ana"; "staff" stays "staff". */
export function whoShort(email: string): string {
  const e = String(email || '').trim();
  return e.includes('@') ? e.split('@')[0] : e;
}
