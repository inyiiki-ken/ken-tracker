"use server";

import { getActiveSheetId } from "./tenancy-core";
import { getSpreadsheetForSync, markSheetInfoStale } from "./client";
import { readSyncStamp, writeNewestVersion } from "./syncStamp";
import { invalidateActiveRows } from "./tenant-context";
import { APP_VERSION, compareVersions } from "@/lib/appVersion";

export type SyncStatus = {
  /** Changes whenever anyone saves orders, payments, customers… to this workspace's sheet. */
  dataStamp: string;
  /** Changes whenever anyone saves settings (rates, pricing, roles, tabs…). */
  settingsStamp: string;
  /** Newest app version any device of this workspace has run. */
  newestVersion: string;
  /** The version of the server answering (on the web: what's deployed now). */
  serverVersion: string;
};

// What this server process last saw per sheet, so a change made elsewhere
// also clears this process's short caches (tab sizes, settings rows).
const lastSeen = new Map<string, string>();
// Several tabs / devices hitting the same server within a few seconds share one read.
const recent = new Map<string, { at: number; value: Promise<SyncStatus> }>();
const SHARE_MS = 4_000;

/**
 * The cheap "did anything change?" check every device runs every ~30 s.
 * One small Google read; the records are only downloaded again when the
 * stamp moved.
 */
export async function getSyncStatus(params?: { clientVersion?: string }): Promise<SyncStatus | null> {
  // Throws when not signed in (multi-tenant); the client just tries again later.
  const sheetId = await getActiveSheetId();

  let entry = recent.get(sheetId);
  if (!entry || Date.now() - entry.at > SHARE_MS) {
    const value = (async (): Promise<SyncStatus> => {
      const doc = await getSpreadsheetForSync(sheetId);
      const s = await readSyncStamp(doc);
      const now = `${s.dataStamp}|${s.settingsStamp}`;
      const prev = lastSeen.get(sheetId);
      if (prev !== undefined && prev !== now) {
        markSheetInfoStale(sheetId);
        invalidateActiveRows();
      }
      lastSeen.set(sheetId, now);
      return { ...s, serverVersion: APP_VERSION };
    })();
    entry = { at: Date.now(), value };
    recent.set(sheetId, entry);
    value.catch(() => recent.delete(sheetId));
  }
  const status = await entry.value;

  // Remember the newest version any device runs, so older ones can be told.
  const mine = [params?.clientVersion, APP_VERSION]
    .filter((v): v is string => !!v && /^\d+(\.\d+)*$/.test(v))
    .sort((a, b) => compareVersions(b, a))[0];
  if (mine && compareVersions(mine, status.newestVersion) > 0) {
    try {
      await writeNewestVersion(await getSpreadsheetForSync(sheetId), mine);
      return { ...status, newestVersion: mine };
    } catch { /* not important */ }
  }
  return status;
}
