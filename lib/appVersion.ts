/**
 * The version this copy of the app was built from (package.json, baked in at
 * build time by next.config.js). Plain module: client and server both use it.
 */
export const APP_VERSION: string = process.env.NEXT_PUBLIC_APP_VERSION || "0.0.0";

/** -1 / 0 / 1 for "0.3.9" vs "0.3.10" (numeric, part by part). Unknown sorts lowest. */
export function compareVersions(a: string, b: string): number {
  const pa = String(a || "").split(".").map((x) => parseInt(x, 10) || 0);
  const pb = String(b || "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}
