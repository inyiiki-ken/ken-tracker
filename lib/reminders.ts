"use client";

import type { DatabaseRowType } from "@/types";
import { getAppConfig, type StatusDeadline } from "@/lib/appConfig";
import { parseDateRobust, customerKey, businessDay } from "@/lib/calculations";
import { lineDate, newestPurchaseByCustomer } from "@/lib/purchaseDates";
import { boxFromStatus, fulfilmentStage, isStillWithAdmin, orderBox, type OrderBox } from "@/lib/fulfilment";

/**
 * Status deadlines ("an item may stay For COD for 3 days, Reseller for 3 weeks").
 * Used by the Dispatch reminders, the liver's own reminders, and the pullout
 * report's "needs to be cancelled" list.
 */

export interface ReminderRule {
  status: string;
  /** Other status values treated as the same (legacy "Dispatch" = "For Pullout"). */
  aliases?: string[];
  days: number;
  title: string;
  hint: string;
  /** Built-in rules only nag; configured deadlines mean "cancel if not done". */
  cancelWhenOverdue: boolean;
  /** Legacy card look: show "ACTION NEEDED" only after this many hours. */
  urgentAfterHours: number;
}

const LEGACY_RULES: ReminderRule[] = [
  {
    status: "Dispatched",
    days: 2,
    title: "Dispatched — Courier Follow-Up",
    hint: "Items dispatched but not yet delivered after 48+ hours.",
    cancelWhenOverdue: false,
    urgentAfterHours: 72,
  },
  {
    status: "For Pullout",
    aliases: ["Dispatch"],
    days: 1,
    title: "For Pullout — Waiting 24h+",
    hint: "Items marked for pullout but still waiting after 24+ hours.",
    cancelWhenOverdue: false,
    urgentAfterHours: 72,
  },
];

function daysLabel(d: number): string {
  if (d % 7 === 0 && d >= 7) return `${d / 7} week${d === 7 ? "" : "s"}`;
  return `${d} day${d === 1 ? "" : "s"}`;
}

export function ruleFromDeadline(d: StatusDeadline): ReminderRule {
  // Items already with the courier (or delivered) are followed up, never cancelled.
  const shipped = ["dispatched", "delivered"].includes(fulfilmentStage(d.status));
  return {
    status: d.status,
    days: d.days,
    title: `${d.status} — over ${daysLabel(d.days)}`,
    hint: shipped
      ? `Still "${d.status}" after ${daysLabel(d.days)}. Follow up with the courier.`
      : `Still "${d.status}" after ${daysLabel(d.days)}. Follow up now or cancel the item.`,
    cancelWhenOverdue: !shipped,
    urgentAfterHours: d.days * 24,
  };
}

/** The customer's deadlines, or the built-in reminders when none are set. */
export function getReminderRules(): ReminderRule[] {
  const cfg = getAppConfig();
  return cfg.statusDeadlines.length ? cfg.statusDeadlines.map(ruleFromDeadline) : LEGACY_RULES;
}

/**
 * When the item got its current status:
 *   1. the latest change-history line that touched "status";
 *   2. else when the row was created/imported (its first dated line);
 *   3. else the live date.
 */
export function statusSince(r: DatabaseRowType): Date | null {
  const lines = String(r.auditTrail ?? "").split("\n");
  let found: Date | null = null;
  for (let i = lines.length - 1; i >= 0 && !found; i--) {
    if (/\bstatus\b/i.test(lines[i])) found = lineDate(lines[i]);
  }
  if (!found) {
    for (const l of lines) { const d = lineDate(l); if (d) { found = d; break; } }
  }
  if (!found) found = parseDateRobust(r.dateOfLive);
  // Old items count from their real date too (ken, 2026-12-09): a For Pick Up
  // item waiting since November is overdue now, not 3 days after the
  // deadlines were switched on.
  return found;
}

export function hoursInStatus(r: DatabaseRowType, now = Date.now()): number {
  const d = statusSince(r);
  return d ? Math.max(0, Math.floor((now - d.getTime()) / 3_600_000)) : 0;
}

/**
 * A status name compared loosely: case, spacing, punctuation and word order
 * don't matter, and "Pick up" = "Pickup", "Pull out" = "Pullout". So
 * "For Shipment International" matches a deadline set on "For International Shipment".
 */
export function statusWords(status: string): string {
  return status.toLowerCase()
    .replace(/\bpick\s*-?\s*up\b/g, "pickup")
    .replace(/\bpull\s*-?\s*out\b/g, "pullout")
    .replace(/[^a-z0-9]+/g, " ")
    .trim().split(" ").filter(Boolean).sort().join(" ");
}

function matches(rule: ReminderRule, status: string): boolean {
  const s = statusWords(status);
  if (!s) return false;
  return s === statusWords(rule.status) || (rule.aliases ?? []).some((a) => statusWords(a) === s);
}

/** Boxes where items wait to go out: a deadline named after one covers the whole box. */
const WAITING_BOXES: OrderBox[] = ["outsource", "intl", "cod", "pickup", "reseller"];

/**
 * A deadline named after a box ("For Pick Up") also covers items sitting in that
 * box under a general status, e.g. "For Pullout" paid by pick-up, exactly as the
 * Dispatch work queue shows them.
 */
function matchesBox(rule: ReminderRule, r: DatabaseRowType): boolean {
  const ruleBox = boxFromStatus(rule.status);
  if (!ruleBox || !WAITING_BOXES.includes(ruleBox) || fulfilmentStage(rule.status) === "dispatched") return false;
  const status = String(r.status ?? "");
  if (!status.trim() || isStillWithAdmin(status)) return false;
  if (["excluded", "dispatched", "delivered"].includes(fulfilmentStage(status))) return false;
  return orderBox(r) === ruleBox;
}

/** The deadline that applies to an item: its status by name first, else the box it sits in. */
export function ruleFor(r: DatabaseRowType, rules: ReminderRule[]): ReminderRule | null {
  const status = String(r.status ?? "");
  return rules.find((x) => matches(x, status)) ?? rules.find((x) => matchesBox(x, r)) ?? null;
}

/**
 * A customer who buys again is still active, so her waiting items count from her
 * NEWEST purchase (they go out together). But an item never waits longer than
 * this many days from when it got its status (unless the rule itself is longer,
 * e.g. Reseller 3 weeks).
 */
export const MAX_HOLD_DAYS = 7;
const DAY = 86_400_000;

/**
 * Each customer's latest purchase (any item that isn't cancelled). A liver only
 * gets her own rows, so the server stamps each with the customer's newest
 * purchase across ALL livers (customerLastPurchaseAt); that wins when newer.
 */
export function lastPurchases(all: DatabaseRowType[]): Map<string, Date> {
  const m = newestPurchaseByCustomer(all);
  for (const r of all) {
    if (!r.customerLastPurchaseAt) continue;
    // The raw sheet value, read like her own rows (see newestPurchaseRawByCustomer).
    const d = parseDateRobust(r.customerLastPurchaseAt);
    if (!d) continue;
    const k = customerKey(r);
    const cur = m.get(k);
    if (!cur || d > cur) m.set(k, d);
  }
  return m;
}

export interface DueInfo {
  /** When the item got its current status. */
  since: Date;
  /** When it becomes overdue. */
  due: Date;
  /** Newer purchase that pushed the deadline, if any. */
  lastBuy?: Date;
  /** The deadline was pushed but hit the maximum hold. */
  capped: boolean;
}

export function dueInfo(r: DatabaseRowType, rule: ReminderRule, last?: Map<string, Date>): DueInfo | null {
  const since = statusSince(r);
  if (!since) return null;
  let base = since;
  const lb = last?.get(customerKey(r));
  const extended = !!lb && lb.getTime() > since.getTime();
  if (extended) base = lb!;
  let due = new Date(base.getTime() + rule.days * DAY);
  const cap = new Date(since.getTime() + Math.max(rule.days, MAX_HOLD_DAYS) * DAY);
  const capped = due > cap;
  if (capped) due = cap;
  return { since, due, lastBuy: extended ? lb : undefined, capped: extended && capped };
}

/**
 * The deadline of one item under the customer's rules (the first rule its
 * status matches), or null when no rule applies. For "Due Oct 03" on rows.
 */
export function dueFor(r: DatabaseRowType, rules: ReminderRule[], last?: Map<string, Date>): { due: Date; rule: ReminderRule } | null {
  const rule = ruleFor(r, rules);
  if (!rule) return null;
  const d = dueInfo(r, rule, last);
  return d ? { due: d.due, rule } : null;
}

export interface OverdueSection {
  rule: ReminderRule;
  items: DatabaseRowType[];
  /** Deadline details per item id. */
  info: Map<number, DueInfo>;
}

/**
 * Items past their deadline, one section per rule (most overdue first).
 * `all` = every record, so a customer's newer purchase is seen even when
 * `records` is only part of the list (e.g. one liver's items).
 */
// ── Snooze: Dispatch hides a reminder for a few days, with a note ──

export interface ReminderSnooze { until: string; status: string; note: string }

export function parseSnooze(v?: string): ReminderSnooze | null {
  const [until, status, ...note] = String(v ?? "").split("|");
  return /^\d{4}-\d{2}-\d{2}$/.test(until ?? "") ? { until, status: status ?? "", note: note.join("|") } : null;
}

export function snoozeValue(until: string, status: string, note: string): string {
  return [until, status.replace(/\|/g, "/"), note.replace(/[|\r\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 300)].join("|");
}

/** Snoozed through `until` (inclusive) while the item keeps the status it was snoozed in. */
export function isSnoozed(r: DatabaseRowType, today = businessDay(new Date().toISOString())): boolean {
  const s = parseSnooze(r.reminderSnooze);
  return !!s && s.until >= today && s.status.trim().toLowerCase() === String(r.status ?? "").trim().toLowerCase();
}

export function computeOverdue(records: DatabaseRowType[], rules = getReminderRules(), all: DatabaseRowType[] = records): OverdueSection[] {
  const now = Date.now();
  const last = lastPurchases(all);
  // Each item under one deadline only (by name first, else its box).
  const ruleOf = new Map<number, ReminderRule | null>(records.map((r) => [r.id, ruleFor(r, rules)]));
  return rules
    .map((rule) => {
      const info = new Map<number, DueInfo>();
      const items = records.filter((r) => {
        if (ruleOf.get(r.id) !== rule) return false;
        if (isSnoozed(r)) return false;
        const d = dueInfo(r, rule, last);
        if (!d || now < d.due.getTime()) return false;
        info.set(r.id, d);
        return true;
      }).sort((a, b) => info.get(a.id)!.due.getTime() - info.get(b.id)!.due.getTime());
      return { rule, items, info };
    })
    .filter((s) => s.items.length > 0);
}

/** Items that went past a configured deadline — for the "needs to be cancelled" list. */
export function computeToCancel(records: DatabaseRowType[], all: DatabaseRowType[] = records): OverdueSection[] {
  return computeOverdue(records, getReminderRules(), all).filter((s) => s.rule.cancelWhenOverdue);
}
