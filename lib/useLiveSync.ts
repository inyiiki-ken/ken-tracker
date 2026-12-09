"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSyncStatus } from "@/lib/api";
import { APP_VERSION, compareVersions } from "@/lib/appVersion";

/**
 * Keeps this device up to date with changes made on other PCs and phones.
 *
 * Every ~30 s (and when the app comes back on screen) it asks the server for
 * the workspace's "last change" stamps: one tiny Google read. When a stamp
 * moved it reloads the data quietly. It waits while someone is busy (a
 * dialog is open, a field is being typed in, a save is still going out), so
 * a form is never wiped from under them.
 *
 * Screens that load their own data (customers list, pullouts…) can listen
 * for DATA_CHANGED_EVENT to reload too.
 */

export const DATA_CHANGED_EVENT = "kt:data-changed";

const POLL_MS = 30_000;
const MIN_GAP_MS = 5_000;
const RETRY_MS = 3_000;
// A field left focused (not in a dialog) only holds an update back this long.
const MAX_FIELD_WAIT_MS = 90_000;

export type LiveSyncState = {
  /** Changes from another device are waiting (held back while the user is busy). */
  pending: boolean;
  /** When this device last pulled in changes (ms), or null. */
  lastSyncedAt: number | null;
  /** Newer app version some other device of this workspace runs, or null. */
  newerVersion: string | null;
  /** The server has a newer build than this page (web): a reload fixes it. */
  reloadForUpdate: boolean;
  /** Pull changes in now, even if busy. */
  syncNow: () => void;
};

function dialogOpen(): boolean {
  return !!document.querySelector('[role="dialog"], [role="alertdialog"]');
}

function typingInField(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return false;
  if (el.isContentEditable) return true;
  if (/^(textarea|select)$/i.test(el.tagName)) return true;
  if (/^input$/i.test(el.tagName)) {
    const t = ((el as HTMLInputElement).type || "text").toLowerCase();
    // Search boxes and buttons-as-inputs don't hold unsaved work.
    if (t === "search" || t === "checkbox" || t === "radio" || t === "button" || t === "submit") return false;
    const hint = `${el.getAttribute("placeholder") ?? ""} ${el.getAttribute("aria-label") ?? ""}`;
    if (/search|find/i.test(hint)) return false;
    return true;
  }
  return false;
}

export function useLiveSync(opts: {
  enabled: boolean;
  /** Orders/payments/customers changed elsewhere. */
  reloadData: () => Promise<void>;
  /** Settings (rates, pricing, roles…) changed elsewhere. */
  reloadAll: () => Promise<void>;
  /** True while this device still has saves going out. */
  isSaving: () => boolean;
}): LiveSyncState {
  const { enabled } = opts;
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const seen = useRef<{ data: string; settings: string } | null>(null);
  const want = useRef<{ data: boolean; settings: boolean; since: number }>({ data: false, settings: false, since: 0 });
  const lastPoll = useRef(0);
  const applying = useRef(false);

  const [pending, setPending] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [newerVersion, setNewerVersion] = useState<string | null>(null);
  const [reloadForUpdate, setReloadForUpdate] = useState(false);

  const apply = useCallback(async (force: boolean) => {
    const w = want.current;
    if (!w.data && !w.settings) return;
    if (applying.current) return;
    if (!force) {
      if (optsRef.current.isSaving() || dialogOpen()) return;
      if (typingInField() && Date.now() - w.since < MAX_FIELD_WAIT_MS) return;
    }
    applying.current = true;
    const doSettings = w.settings;
    want.current = { data: false, settings: false, since: 0 };
    try {
      if (doSettings) await optsRef.current.reloadAll();
      else await optsRef.current.reloadData();
      setLastSyncedAt(Date.now());
      setPending(false);
      window.dispatchEvent(new CustomEvent(DATA_CHANGED_EVENT));
    } catch {
      // Try again on the next round.
      want.current = { data: true, settings: doSettings || want.current.settings, since: w.since || Date.now() };
    } finally {
      applying.current = false;
    }
  }, []);

  const poll = useCallback(async () => {
    if (document.hidden) return;
    if (Date.now() - lastPoll.current < MIN_GAP_MS) return;
    lastPoll.current = Date.now();
    let status;
    try {
      status = await getSyncStatus({ clientVersion: APP_VERSION });
    } catch (err) {
      // A web page left open across a new release can no longer call the
      // server (its actions were renamed): only a reload fixes that.
      if (/Server Action|failed-to-find-server-action/i.test(String((err as Error)?.message ?? err))) setReloadForUpdate(true);
      return;
    }
    if (!status) return;
    if (status.newestVersion && compareVersions(APP_VERSION, status.newestVersion) < 0) setNewerVersion(status.newestVersion);
    else setNewerVersion(null);
    setReloadForUpdate(compareVersions(status.serverVersion, APP_VERSION) > 0);

    const prev = seen.current;
    seen.current = { data: status.dataStamp, settings: status.settingsStamp };
    if (!prev) return; // first look: the data was just loaded
    const dataMoved = prev.data !== status.dataStamp;
    const settingsMoved = prev.settings !== status.settingsStamp;
    if (!dataMoved && !settingsMoved) return;
    const w = want.current;
    want.current = {
      data: w.data || dataMoved,
      settings: w.settings || settingsMoved,
      since: w.since || Date.now(),
    };
    setPending(true);
    await apply(false);
  }, [apply]);

  useEffect(() => {
    if (!enabled) return;
    void poll();
    const t = setInterval(() => { void poll(); }, POLL_MS);
    // Held-back changes go in as soon as the user is done.
    const r = setInterval(() => { if (want.current.data || want.current.settings) void apply(false); }, RETRY_MS);
    const onShow = () => { if (!document.hidden) void poll(); };
    document.addEventListener("visibilitychange", onShow);
    window.addEventListener("focus", onShow);
    window.addEventListener("online", onShow);
    return () => {
      clearInterval(t);
      clearInterval(r);
      document.removeEventListener("visibilitychange", onShow);
      window.removeEventListener("focus", onShow);
      window.removeEventListener("online", onShow);
    };
  }, [enabled, poll, apply]);

  const syncNow = useCallback(() => {
    if (!want.current.data && !want.current.settings) want.current = { data: true, settings: false, since: Date.now() };
    void apply(true);
  }, [apply]);

  return { pending, lastSyncedAt, newerVersion, reloadForUpdate, syncNow };
}
