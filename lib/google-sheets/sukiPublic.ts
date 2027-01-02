"use server";

import { renamePublicCard } from "./sukiStore";

/**
 * The only thing a customer can change without signing in: the name on their
 * own card. The secret code of their private link is the key.
 */
export async function renameMyCard(params: { shop: string; code: string; name: string }): Promise<{ name?: string; error?: string }> {
  try {
    return await renamePublicCard(String(params?.shop ?? ""), String(params?.code ?? ""), String(params?.name ?? "").slice(0, 200));
  } catch (err) {
    console.error("Suki card rename:", err);
    return { error: "Not saved just now. Wait a minute and try again." };
  }
}
