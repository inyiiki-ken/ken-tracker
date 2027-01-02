import "server-only";
import type { GoogleSpreadsheet, GoogleSpreadsheetRow, GoogleSpreadsheetWorksheet } from "google-spreadsheet";
import { getAppTab } from "./appTabs";
import { getSpreadsheetById } from "./client";
import { setAndSaveCells, withSheetWriteLock } from "./recordStore";
import { LEGACY_CONFIG_TITLES, SHEET_TABS, UPLOADS_HEADERS } from "./sheet-config";
import { getActiveDoc } from "./tenant-context";
import { getActiveSheetId, getTenantById, getTenants, isMultiTenant } from "./tenancy-core";
import { SHEET_ID } from "./sheet-config";
import { PUBLIC_SITE_URL } from "@/config/site";
import { cleanNick, MAX_NICK, mergeCards, parseSukiConfig, type SukiCard, type SukiConfig } from "@/lib/suki";

/**
 * The "Suki Cards" tab: one row per customer in the tenant's own sheet.
 * "Data" holds what the orders can't say. "Stamps" is a copy of the count the
 * staff screens worked out (prices need the browser's rates, so the server
 * can't count by itself): livers and the customer's card page read it.
 */
const TAB = "Suki Cards";
export const SUKI_CONFIG = "__SUKI_CONFIG__";
const H = { key: "Customer Key", name: "Customer", phone: "Mobile", stamps: "Stamps", id: "Reseller ID", data: "Data", updatedBy: "Updated By", updatedAt: "Updated At" } as const;

const str = (v: unknown) => (v === undefined || v === null ? "" : String(v).trim());
const count = (v: unknown) => Math.max(0, Math.min(10, Math.trunc(Number(v)) || 0));

export const blankCard = (key: string, name: string): SukiCard => ({ key, name, phone: "", createdAt: "", createdBy: "", fixes: [], given: [], removed: [], log: [], stored: 0 });

function toCard(r: GoogleSpreadsheetRow): SukiCard | null {
  const key = str(r.get(H.key));
  if (!key) return null;
  const base = { ...blankCard(key, str(r.get(H.name))), phone: str(r.get(H.phone)) };
  const data = str(r.get(H.data));
  // A damaged cell must stop here: treating it as an empty card would save over it.
  if (data) try { Object.assign(base, JSON.parse(data)); } catch { throw new Error(`The suki card of ${base.name || key} can't be read. Check its row in the "${TAB}" tab.`); }
  return { ...base, key, stored: count(r.get(H.stamps)) };
}

/** One card per customer, also if two PCs added the same one at the same moment. */
function toCards(rows: GoogleSpreadsheetRow[], skipDamaged = false): SukiCard[] {
  const out = new Map<string, SukiCard>();
  for (const r of rows) {
    let c: SukiCard | null = null;
    try { c = toCard(r); } catch (e) { if (!skipDamaged) throw e; }
    if (c) out.set(c.key, out.has(c.key) ? mergeCards(out.get(c.key)!, c) : c);
  }
  return [...out.values()];
}

const cells = (c: SukiCard, by: string) => {
  const { stored, ...data } = c;
  return { [H.key]: c.key, [H.name]: c.name, [H.phone]: c.phone, [H.stamps]: stored ?? 0, [H.id]: c.unlock?.id ?? "", [H.data]: JSON.stringify(data), [H.updatedBy]: by, [H.updatedAt]: new Date().toISOString() };
};

const getTab = () => getAppTab(TAB, Object.values(H));

export async function readSukiCards(): Promise<SukiCard[]> {
  return toCards(await (await getTab()).getRows());
}

/** Read the row fresh, change it, save it. `edit` gets every card (for the next free ID). */
export async function editSukiCard(key: string, name: string, by: string, edit: (card: SukiCard, all: SukiCard[]) => void): Promise<SukiCard> {
  return withSheetWriteLock(async () => {
    const ws = await getTab();
    const rows = await ws.getRows();
    const all = toCards(rows);
    const card = all.find((c) => c.key === key) ?? blankCard(key, name);
    edit(card, all);
    await writeCard(ws, rows, card, by);
    return card;
  });
}

async function writeCard(ws: GoogleSpreadsheetWorksheet, rows: GoogleSpreadsheetRow[], card: SukiCard, by: string, gone: string[] = []) {
  const [first, ...extra] = rows.filter((r) => str(r.get(H.key)) === card.key || gone.includes(str(r.get(H.key))));
  // raw: a mobile like +971... or a name starting with "=" stays text.
  if (first) { first.assign(cells(card, by)); await first.save({ raw: true }); } else await ws.addRow(cells(card, by), { raw: true });
  for (const r of extra.sort((a, b) => b.rowNumber - a.rowNumber)) await r.delete();
}

/** Two customers were merged into one: their cards become one card too. */
export async function moveSukiCard(fromKey: string, toKey: string, name: string, by: string): Promise<void> {
  const doc = await getActiveDoc();
  if (!fromKey || !toKey || fromKey === toKey || !doc.sheetsByTitle[TAB]) return;
  await withSheetWriteLock(async () => {
    const ws = await getTab();
    const rows = await ws.getRows();
    const all = toCards(rows);
    const from = all.find((c) => c.key === fromKey);
    if (!from) return;
    const to = all.find((c) => c.key === toKey);
    const card = { ...(to ? mergeCards(to, from) : from), key: toKey, name };
    await writeCard(ws, rows, card, by, [fromKey]);
  });
}

/** Save the counts the staff screens worked out. Only cells that differ are written. */
export async function saveSukiCounts(list: { key: string; name: string; count: number }[], by: string): Promise<SukiCard[]> {
  return withSheetWriteLock(async () => {
    const ws = await getTab();
    const rows = await ws.getRows();
    const rowsOf = new Map<string, GoogleSpreadsheetRow[]>();
    for (const r of rows) { const k = str(r.get(H.key)); rowsOf.set(k, [...(rowsOf.get(k) ?? []), r]); }
    const add: ReturnType<typeof cells>[] = [];
    const change: { row: GoogleSpreadsheetRow; n: number }[] = [];
    for (const x of list) {
      const n = count(x.count);
      const have = rowsOf.get(x.key);
      if (have) change.push(...have.filter((r) => count(r.get(H.stamps)) !== n).map((row) => ({ row, n })));
      else if (n) add.push(cells({ ...blankCard(x.key, x.name), stored: n }, by));
    }
    if (change.length) {
      const col = ws.headerValues.indexOf(H.stamps);
      const at = change.map((c) => c.row.rowNumber - 1);
      await ws.loadCells({ startRowIndex: Math.min(...at), endRowIndex: Math.max(...at) + 1, startColumnIndex: col, endColumnIndex: col + 1 });
      await setAndSaveCells(ws, change.map((c, i) => [ws.getCell(at[i], col), c.n]));
    }
    if (add.length) await ws.addRows(add, { raw: true });
    return toCards(await ws.getRows()).filter((c) => list.some((x) => x.key === c.key));
  });
}

/** Customer key -> stamps, for a liver's own customers. Empty when the tab isn't there. */
export async function readSukiCounts(): Promise<Map<string, number>> {
  try {
    const ws = (await getActiveDoc()).sheetsByTitle[TAB];
    return new Map(ws ? toCards(await ws.getRows(), true).map((c) => [c.key, c.stored ?? 0]) : []);
  } catch { return new Map(); }
}

// ── The customer's private card page (no sign in) ───────────────────────────

/** Start of every card link of the active tenant; the card's own code follows. */
export async function sukiLinkBase(): Promise<string> {
  if (!isMultiTenant()) return `${PUBLIC_SITE_URL}/card/shop/`;
  const sheetId = await getActiveSheetId();
  const tenant = (await getTenants()).find((t) => t.sheetId === sheetId);
  return tenant ? `${PUBLIC_SITE_URL}/card/${encodeURIComponent(tenant.tenantId)}/` : "";
}

export interface PublicSukiCard { card: SukiCard; cfg: SukiConfig; brand: string; logo: string }
interface Shop { cards: SukiCard[]; cfg: SukiConfig; brand: string; logo: string; on: boolean }

// Someone refreshing the page again and again must not use up the Google quota.
// On globalThis: Next bundles the page and the rename action separately, and a
// new name must clear the page's copy too.
const kept = globalThis as typeof globalThis & { __sukiShops?: Map<string, { at: number; shop: Promise<Shop> }> };
const shops: NonNullable<typeof kept.__sukiShops> = (kept.__sukiShops ??= new Map());
const SHOP_TTL_MS = 15_000;

async function readShop(doc: GoogleSpreadsheet): Promise<Shop> {
  const marks = new Map<string, string>();
  const config = [SHEET_TABS.config.title, ...LEGACY_CONFIG_TITLES].map((t) => doc.sheetsByTitle[t]).find(Boolean);
  // Older settings live in Uploads; the config tab wins.
  for (const ws of [doc.sheetsById[SHEET_TABS.uploads.gid] ?? doc.sheetsByTitle[SHEET_TABS.uploads.title], config]) {
    for (const r of ws ? await ws.getRows() : []) {
      const k = str(r.get(UPLOADS_HEADERS.status)), v = str(r.get(UPLOADS_HEADERS.masterlistFile));
      if (/^__(SUKI|BRAND|TAB)_/.test(k) && v) marks.set(k, v);
    }
  }
  const ws = doc.sheetsByTitle[TAB];
  let on = false;
  try { on = JSON.parse(marks.get("__TAB_CONFIG__") ?? "{}").overrides?.suki?.visible === true; } catch { /* off */ }
  return {
    on, cards: ws ? toCards(await ws.getRows(), true) : [], cfg: parseSukiConfig(marks.get(SUKI_CONFIG) ?? ""),
    brand: marks.get("__BRAND_SETTINGS__") ?? "", logo: marks.get("__BRAND_LOGO_INVOICE__") || marks.get("__BRAND_LOGO_HEADER__") || "",
  };
}

async function shopSheetId(tenantId: string): Promise<string | null> {
  if (!isMultiTenant()) return process.env.GOOGLE_SHEET_ID || SHEET_ID;
  const tenant = await getTenantById(tenantId);
  return tenant?.active ? tenant.sheetId : null;
}

/** The card behind a private link, or null. Reads only; never creates or changes anything. */
export async function readPublicCard(tenantId: string, code: string): Promise<PublicSukiCard | null> {
  if (!/^[\w-]{16,40}$/.test(code)) return null;
  const sheetId = await shopSheetId(tenantId);
  if (!sheetId) return null;
  let hit = shops.get(sheetId);
  if (!hit || Date.now() - hit.at > SHOP_TTL_MS) {
    hit = { at: Date.now(), shop: getSpreadsheetById(sheetId).then(readShop) };
    shops.set(sheetId, hit);
    hit.shop.catch(() => shops.delete(sheetId));
  }
  const { on, cards, ...rest } = await hit.shop;
  const card = on ? cards.find((c) => c.links?.includes(code)) : undefined;
  return card ? { card, ...rest } : null;
}

const ASKS_A_DAY = 5;
const BAD_LINK = "This card link does not work. Ask the shop to send you a new one.";

/**
 * The customer behind a private link asks for another name on their card. The
 * card keeps its name until an admin approves it in the app (op "askedName").
 * Nothing else can be changed without signing in. `waiting` is the name now
 * waiting for the shop, '' when none is.
 */
export async function askPublicCardName(tenantId: string, code: string, typed: string): Promise<{ waiting?: string; error?: string }> {
  const name = cleanNick(typed);
  if (!name) return { error: `Use letters and numbers only, up to ${MAX_NICK}.` };
  if (!(await readPublicCard(tenantId, code))) return { error: BAD_LINK };
  const sheetId = (await shopSheetId(tenantId))!;
  return withSheetWriteLock(async () => {
    const ws = (await getSpreadsheetById(sheetId)).sheetsByTitle[TAB];
    const rows = await ws.getRows();
    const card = toCards(rows, true).find((c) => c.links?.includes(code));
    if (!card) return { error: BAD_LINK };
    if (card.ask?.name === name) return { waiting: name };
    if ((card.nick || card.name) === name) {
      // Back to the name already on the card: nothing left to approve.
      if (!card.ask) return { waiting: "" };
      delete card.ask;
    } else {
      const dayAgo = new Date(Date.now() - 864e5).toISOString();
      const recent = (card.nickAt ?? []).filter((t) => t > dayAgo);
      if (recent.length >= ASKS_A_DAY) return { error: "You changed the name many times today. Try again tomorrow." };
      const at = new Date().toISOString();
      // Another name while one waits keeps its place in the shop's list.
      card.ask = { name, at: card.ask?.at ?? at };
      card.nickAt = [...recent, at];
    }
    delete card.askNo;
    await writeCard(ws, rows, card, "customer");
    shops.delete(sheetId);
    return { waiting: card.ask?.name ?? "" };
  });
}
