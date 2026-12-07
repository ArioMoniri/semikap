/**
 * Minimal RFC 4180 CSV reader/writer for monitoring imports. Handles quoted
 * cells, embedded delimiters/newlines and doubled quotes. The delimiter is a
 * comma unless the header line has more TABs than commas. Pure.
 */

/** Detect comma vs TAB from the first line of the file. */
function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] ?? '';
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  return tabs > commas ? '\t' : ',';
}

/** One parsed CSV row and the 1-based file line it starts on. */
export interface CsvRow {
  line: number;
  cells: string[];
}

/**
 * Split CSV text into rows of cells, each tagged with the line it starts on.
 * Fully blank lines are dropped; cells are returned untrimmed (callers trim).
 */
export function parseCsvLines(text: string, delimiter = detectDelimiter(text)): CsvRow[] {
  const rows: CsvRow[] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let rowStart = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '\n') line++;
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push({ line: rowStart, cells: row });
      line++;
      rowStart = line;
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push({ line: rowStart, cells: row });
  }
  return rows.filter((r) => r.cells.some((c) => c.trim().length > 0));
}

/** Cells only, for callers that do not need line numbers. */
export function parseCsvRows(text: string): string[][] {
  return parseCsvLines(text).map((r) => r.cells);
}

/** Quote a cell when it contains a delimiter, quote or newline. */
export function csvCell(value: string): string {
  return /[",\n\r\t]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}
