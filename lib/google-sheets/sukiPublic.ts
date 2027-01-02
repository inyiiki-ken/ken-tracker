"use server";

import { askPublicCardName } from "./sukiStore";

/**
 * The only thing a customer can do without signing in: ask for another name on
 * their own card. The secret code of their private link is the key.
 */
export async function askCardName(params: { shop: string; code: string; name: string }): Promise<{ waiting?: string; error?: string }> {
  try {
    return await askPublicCardName(String(params?.shop ?? ""), String(params?.code ?? ""), String(params?.name ?? "").slice(0, 200));
  } catch (err) {
    console.error("Suki card name:", err);
    return { error: "Not sent just now. Wait a minute and try again." };
  }
}
