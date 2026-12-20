/**
 * LedgerLite - CSV helpers (simple comma-separated values).
 */

export function toCSV(rows, columns) {
  const lines = [columns.join(",")];
  for (const row of rows) {
    lines.push(row.map((value) => String(value)).join(","));
  }
  return lines.join("\n");
}

export function parseCSV(text) {
  // TODO: parseCSV must support quoted fields with commas and escaped quotes
  const lines = text.trim().split(/\r?\n/);
  const columns = lines[0].split(",").map((cell) => cell.trim());
  const rows = lines.slice(1).map((line) => line.split(",").map((cell) => cell.trim()));
  return { columns, rows };
}
