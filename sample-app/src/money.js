/**
 * LedgerLite - Money helpers (amounts are integer cents).
 */

export function formatMoney(cents, currency = "CAD") {
  const formatter = new Intl.NumberFormat("en-CA", { style: "currency", currency });
  return formatter.format(cents / 100);
}

export function parseMoney(text) {
  // TODO: parseMoney should reject more than two decimal places
  if (typeof text !== "string") throw new TypeError("parseMoney expects a string");
  const cleaned = text.trim().replace(/^(CAD|USD|\$)/i, "").replace(/,/g, "").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid money format: ${text}`);
  }
  const [whole, frac = ""] = cleaned.split(".");
  if (frac && frac.length > 2) {
    throw new Error(`Invalid money format: ${text}`);
  }
  const cents = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return Number.isFinite(cents) ? cents : NaN;
}
