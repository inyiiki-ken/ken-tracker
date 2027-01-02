"use server";

import { getSessionAccess, requireRole } from "./authz";
import { readConfigStrict, writeConfig } from "./config-store";
import { editSukiCard, readSukiCards, saveSukiCounts, sukiLinkBase, SUKI_CONFIG } from "./sukiStore";
import { todayLocalISO } from "@/lib/businessConfig";
import { nextSukiId, restartedOn, type MsgKey, type SukiCard } from "@/lib/suki";

/** Suki cards of the ACTIVE tenant (storage: ./sukiStore, rules: lib/suki). */

const STAFF = ["super_admin", "admin", "dispatch", "accounts"];
const who = (email: string | null | undefined) => String(email ?? "").split("@")[0] || "unknown";

/** Staff only: it holds mobile numbers and making charges. Everyone else gets nothing (livers get counts with their items). */
export async function getSuki(): Promise<{ config: string; cards: SukiCard[]; linkBase: string } | null> {
  const access = await getSessionAccess();
  if (!access.all && !access.roles.some((r) => STAFF.includes(r))) return null;
  const [config, cards, linkBase] = await Promise.all([readConfigStrict(SUKI_CONFIG), readSukiCards(), sukiLinkBase()]);
  return { config, cards, linkBase };
}

export async function saveSukiConfig(params: { config: string }): Promise<{ success: boolean }> {
  await requireRole(["super_admin"]);
  JSON.parse(params.config);
  await writeConfig(SUKI_CONFIG, params.config);
  return { success: true };
}

/** Counts worked out by a staff screen, for livers and the customers' card pages. */
export async function syncSukiCounts(params: { counts: { key: string; name: string; count: number }[] }): Promise<{ cards: SukiCard[] }> {
  const by = who(await requireRole(STAFF));
  return { cards: await saveSukiCounts(params.counts.filter((c) => c.key).slice(0, 2000), by) };
}

export type SukiOp =
  | { op: "create"; name: string; phone: string; waOk: boolean }
  | { op: "ownName" }
  | { op: "askedName"; name: string; ok: boolean }
  | { op: "give"; n: number; text: string }
  | { op: "unlock"; prefix: string }
  | { op: "keep" }
  | { op: "remove"; why: string }
  | { op: "fix"; n: number; why: string }
  | { op: "log"; k: MsgKey; c: number };

const ROLES_FOR: Partial<Record<SukiOp["op"], string[]>> = {
  unlock: ["super_admin", "admin"],
  keep: ["super_admin", "admin"],
  fix: ["super_admin", "admin"],
  remove: ["super_admin"],
  askedName: ["super_admin", "admin"],
};

/** Code of a private card link: 96 random bits, so it can't be guessed. */
const newCode = () => Buffer.from(globalThis.crypto.getRandomValues(new Uint8Array(12))).toString("base64url");

/**
 * One change on one customer's card. The row is read fresh, so two PCs never
 * undo each other. Refusals come back as `error` (production hides thrown text).
 */
export async function updateSukiCard(params: { key: string; name: string; change: SukiOp }): Promise<{ card?: SukiCard; error?: string }> {
  const { change } = params;
  const by = who(await requireRole(ROLES_FOR[change.op] ?? STAFF));
  if (!params.key) return { error: "This customer has no name yet." };
  if ("why" in change && !change.why.trim()) return { error: "Type the reason first." };
  const at = new Date().toISOString();
  const day = todayLocalISO();
  let error = "";
  const card = await editSukiCard(params.key, params.name, by, (card, all) => {
    switch (change.op) {
      case "create":
        card.name = change.name.trim() || params.name;
        card.phone = change.phone.trim();
        card.waOk = change.waOk;
        if (!card.createdAt) { card.createdAt = at; card.createdBy = by; }
        if (!card.links?.length) card.links = [newCode()];
        break;
      case "ownName":
        delete card.nick;
        break;
      case "askedName":
        // Another PC answered first, or the customer asked for another name meanwhile.
        if (!card.ask) throw new Error("This name was already answered.");
        if (card.ask.name !== change.name) throw new Error(`The customer now asks for "${card.ask.name}". Look again.`);
        if (change.ok) { if (card.ask.name === card.name) delete card.nick; else card.nick = card.ask.name; delete card.askNo; }
        else card.askNo = card.ask.name;
        delete card.ask;
        break;
      case "give": {
        const since = restartedOn(card);
        // Two PCs tapped it: the gift is given once.
        if (!card.given.some((g) => g.n === change.n && (!since || g.day > since))) card.given.push({ n: change.n, text: change.text, day, by });
        break;
      }
      case "unlock":
        if (!card.unlock) card.unlock = { id: nextSukiId(all, change.prefix), day, by };
        break;
      case "keep":
        card.keptOn = day;
        break;
      case "remove":
        if (card.unlock) { card.removed.push({ id: card.unlock.id, at, day, by, why: change.why.trim() }); card.unlock = null; }
        break;
      case "fix":
        card.fixes.push({ at, day, by, n: Math.max(-10, Math.min(10, Math.trunc(change.n) || 0)), why: change.why.trim() });
        break;
      case "log":
        card.log = [...card.log, { k: change.k, at, by, c: change.c }].slice(-50);
        break;
    }
  }).catch((e: unknown) => { error = e instanceof Error ? e.message : "Not saved. Try again."; return undefined; });
  return card ? { card } : { error };
}
