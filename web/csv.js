// CSV export with spreadsheet formula-injection protection (design doc R11).
// Cells beginning = + - @ are prefixed with ' so Excel/Sheets treat them as text.
// Pure ESM: imported by app.js in the browser and by csv_test.ts under Deno.

export function csvEscape(cell) {
  let s = cell === null || cell === undefined ? "" : String(cell);
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) {
    s = '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

export function toCsv(rows, cols) {
  const header = cols.map(csvEscape).join(",");
  const lines = rows.map((r) => cols.map((c) => csvEscape(r[c])).join(","));
  return [header, ...lines].join("\r\n");
}
