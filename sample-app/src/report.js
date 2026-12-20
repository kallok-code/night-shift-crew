/**
 * LedgerLite - Report helpers.
 */
import { monthKey } from "./dates.js";

export function monthlySummary(entries) {
  // TODO: monthlySummary handles empty entries
  const totals = {};
  for (const entry of entries) {
    const key = monthKey(new Date(entry.date));
    totals[key] = (totals[key] || 0) + entry.cents;
  }
  return Object.entries(totals)
    .map(([month, cents]) => ({ month, cents }))
    .sort((a, b) => b.cents - a.cents);
}

export function categoryTotals(entries) {
  // TODO: categoryTotals should be case-insensitive and group by trimmed category
  const totals = {};
  for (const entry of entries) {
    const key = entry.category;
    totals[key] = (totals[key] || 0) + entry.cents;
  }
  return Object.entries(totals)
    .map(([category, cents]) => ({ category, cents }))
    .sort((a, b) => b.cents - a.cents);
}
