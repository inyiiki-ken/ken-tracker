/** Reads an amount typed by staff: "5,666", "5666", "AED 5,666.50", " 5 666 ". Null when it isn't a valid AED amount (up to 2 decimals). */
export function parsePaymentAmount(text: string): number | null {
  const clean = String(text || '').replace(/aed/gi, '').replace(/[,\s]/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
  const value = Number(clean);
  return value > 0 && value <= 100000000 ? value : null;
}

/** Why Save is off, in plain words; empty when the amount is fine. */
export function paymentAmountProblem(text: string): string {
  if (!String(text || '').trim()) return 'Enter the amount received.';
  return parsePaymentAmount(text) === null ? 'Enter the amount as a number, e.g. 5666 or 5,666.50.' : '';
}
