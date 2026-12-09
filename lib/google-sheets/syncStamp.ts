import "server-only";
import type { GoogleSpreadsheet } from "google-spreadsheet";

/**
 * "Something changed" stamps, so every PC and phone can tell cheaply when to
 * reload.
 *
 * Each tenant's sheet gets a tiny "Ken_Sync" tab:
 *   A1 Data changed         B1 <stamp>   (orders, payments, customers, live…)
 *   A2 Settings changed     B2 <stamp>   (rates, pricing, roles, tabs…)
 *   A3 Newest app version   B3 <highest version any device has run>
 *
 * Every write the app makes to a sheet (any tab, any screen) goes through
 * google-spreadsheet's axios client. A response interceptor on that client
 * spots the write and rewrites B1 or B2 (see trackSheetWrites). Devices read
 * A1:B3 every ~30 s: ONE small Google read, and only when a stamp moved do
 * they download the data again.
 */

export const SYNC_TAB = "Ken_Sync";
const READ_RANGE = `'${SYNC_TAB}'!A1:B3`;
const RANGES = {
  data: { range: `'${SYNC_TAB}'!A1:B1`, label: "Data changed" },
  settings: { range: `'${SYNC_TAB}'!A2:B2`, label: "Settings changed" },
  version: { range: `'${SYNC_TAB}'!A3:B3`, label: "Newest app version" },
} as const;
type Kind = "data" | "settings";

// Writes to these tabs change settings (everything else is data).
const SETTINGS_TABS = ["Ken_Config", "MYK_Config", "Uploads", "Roles"];

type Doc = GoogleSpreadsheet & { sheetsApi: any };

export type SyncStamp = { dataStamp: string; settingsStamp: string; newestVersion: string };

type ReqConfig = { method?: string; url?: string; data?: unknown };

function requestText(config: ReqConfig): string {
  let url = String(config.url ?? "");
  try { url = decodeURIComponent(url); } catch { /* keep raw */ }
  const data = typeof config.data === "string" ? config.data : "";
  return `${url}\n${data}`;
}

/** A write to Google (not a read). loadCells reads through a POST too. */
function isWrite(config: ReqConfig): boolean {
  const method = String(config.method ?? "get").toLowerCase();
  if (method === "get") return false;
  return !/getByDataFilter|values:batchGet/i.test(String(config.url ?? ""));
}

/** Our own stamp writes (and creating the stamp tab) must not count as changes. */
function isSyncRequest(text: string): boolean {
  return text.includes(`'${SYNC_TAB}'`) || text.includes(`"${SYNC_TAB}"`);
}

function kindOf(text: string): Kind {
  return SETTINGS_TABS.some((t) => text.includes(`'${t}'`) || text.includes(`"${t}"`) || text.includes(`/values/${t}!`))
    ? "settings"
    : "data";
}

async function ensureSyncTab(doc: Doc): Promise<void> {
  try {
    await doc.addSheet({ title: SYNC_TAB, gridProperties: { rowCount: 10, columnCount: 3 } } as any);
  } catch (err) {
    // Another request (or PC) made it first: fine.
    if (!/already exists/i.test(String((err as Error)?.message ?? err))) throw err;
  }
}

async function putRow(doc: Doc, which: keyof typeof RANGES, value: string): Promise<void> {
  const { range, label } = RANGES[which];
  const put = () => doc.sheetsApi.request({
    method: "put",
    url: `/values/${encodeURIComponent(range)}`,
    params: { valueInputOption: "RAW" },
    data: { range, majorDimension: "ROWS", values: [[label, value]] },
  });
  try {
    await put();
  } catch (err) {
    if (!/Unable to parse range/i.test(String((err as Error)?.message ?? err))) throw err;
    await ensureSyncTab(doc);
    await put();
  }
}

function newStamp(): string {
  return `${new Date().toISOString()} ${Math.random().toString(36).slice(2, 8)}`;
}

// One stamp write at a time per sheet and kind. Writes that land while one is
// going out ask for one more stamp afterwards, so the final stamp is always
// newer than the final write.
const bumps = new Map<string, { inflight: Promise<void> | null; again: boolean }>();

function bump(doc: Doc, kind: Kind): Promise<void> {
  const key = `${doc.spreadsheetId}:${kind}`;
  let s = bumps.get(key);
  if (!s) { s = { inflight: null, again: false }; bumps.set(key, s); }
  const state = s;
  if (state.inflight) { state.again = true; return state.inflight; }
  state.inflight = (async () => {
    do {
      state.again = false;
      try { await putRow(doc, kind, newStamp()); } catch (err) { console.warn("[sync] couldn't mark the change", err); }
    } while (state.again);
  })().finally(() => { state.inflight = null; });
  return state.inflight;
}

const tracked = new WeakSet<object>();

/**
 * Call once per GoogleSpreadsheet instance. After every successful write the
 * stamp is updated before the write's response is handed back, so the action
 * that wrote only finishes once other devices can see the change. A failed
 * stamp never fails the user's save.
 */
export function trackSheetWrites(doc: GoogleSpreadsheet): void {
  const d = doc as Doc;
  if (tracked.has(d) || !d.sheetsApi?.interceptors) return;
  tracked.add(d);
  d.sheetsApi.interceptors.response.use(async (res: any) => {
    const cfg: ReqConfig = res?.config ?? {};
    if (isWrite(cfg)) {
      const text = requestText(cfg);
      if (!isSyncRequest(text)) await bump(d, kindOf(text));
    }
    return res;
  });
}

/** Reads the stamp (one small request). Empty stamp: nothing was written since this was added. */
export async function readSyncStamp(doc: GoogleSpreadsheet): Promise<SyncStamp> {
  const d = doc as Doc;
  try {
    const res = await d.sheetsApi.get(`/values/${encodeURIComponent(READ_RANGE)}`);
    const rows: string[][] = res?.data?.values ?? [];
    return {
      dataStamp: String(rows[0]?.[1] ?? ""),
      settingsStamp: String(rows[1]?.[1] ?? ""),
      newestVersion: String(rows[2]?.[1] ?? ""),
    };
  } catch (err) {
    if (/Unable to parse range/i.test(String((err as Error)?.message ?? err))) {
      return { dataStamp: "", settingsStamp: "", newestVersion: "" };
    }
    throw err;
  }
}

/** Records the newest app version seen on any device of this tenant. */
export async function writeNewestVersion(doc: GoogleSpreadsheet, version: string): Promise<void> {
  await putRow(doc as Doc, "version", version);
}
