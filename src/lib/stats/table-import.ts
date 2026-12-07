/**
 * Reading result tables "from a spreadsheet": CSV, semicolon-separated or
 * TAB-separated text (decimal commas accepted with ; or TAB), and Excel .xlsx
 * (first worksheet, read on this device by ./xlsx).
 *
 * Every error is a {@link TableImportError} whose message is meant for the
 * person importing the file: it names the column or row and, for a missing
 * column, lists the names that are accepted. Pure apart from the optional
 * .xlsx decompression; no network.
 */

import { readXlsxFirstSheet, XLSX_UNSUPPORTED } from './xlsx';

/** A user-facing import problem. `row` is the 1-based row in the file (header = 1). */
export class TableImportError extends Error {
  constructor(
    message: string,
    readonly row?: number,
  ) {
    super(message);
    this.name = 'TableImportError';
  }
}

export type Delimiter = ',' | ';' | '\t';

export interface Table {
  /** Header cells as written in the file (trimmed). */
  header: string[];
  /** Data rows (blank rows removed). */
  rows: string[][];
  /** 1-based row number in the file of each data row, for messages. */
  rowNumbers: number[];
  /** Source format. */
  format: 'csv' | 'xlsx';
  delimiter?: Delimiter;
  /** True when numbers may use a decimal comma (delimiter ; or TAB). */
  decimalComma: boolean;
}

/** One logical column: a display label and the header names accepted for it. */
export interface ColumnSpec {
  key: string;
  /** How the column is named in messages ("case ID", "Dice"). */
  label: string;
  /** Accepted header names as shown to users; matched ignoring case, spaces, `_`, `-`, `.` and brackets. */
  aliases: readonly string[];
  required: boolean;
}

/** Header normalisation used for alias matching: "Case ID", "case_id" and "CaseID" are the same. */
export function normalizeHeader(cell: string): string {
  return cell
    .replace(/^\uFEFF/, '')
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .toLowerCase()
    .replace(/[\s_\-.()[\]]+/g, '');
}

/** Count delimiter candidates outside double quotes in one line. */
function countUnquoted(line: string, ch: string): number {
  let n = 0;
  let inQ = false;
  for (const c of line) {
    if (c === '"') inQ = !inQ;
    else if (!inQ && c === ch) n++;
  }
  return n;
}

/** Pick the delimiter that occurs most often in the header line (TAB, then ;, then , on ties). */
export function detectDelimiter(headerLine: string): Delimiter {
  const tab = countUnquoted(headerLine, '\t');
  const semi = countUnquoted(headerLine, ';');
  const comma = countUnquoted(headerLine, ',');
  if (tab > 0 && tab >= semi && tab >= comma) return '\t';
  if (semi > 0 && semi >= comma) return ';';
  return ',';
}

/** Split text into records (RFC 4180 quoting, newlines inside quotes kept), with 1-based start lines. */
function splitRecords(text: string, delim: Delimiter): { cells: string[]; line: number }[] {
  const out: { cells: string[]; line: number }[] = [];
  let cells: string[] = [];
  let cur = '';
  let inQ = false;
  let line = 1;
  let start = 1;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i++;
        } else inQ = false;
      } else {
        if (c === '\n') line++;
        cur += c;
      }
      continue;
    }
    if (c === '"' && cur.trim() === '') {
      cur = '';
      inQ = true;
    } else if (c === delim) {
      cells.push(cur);
      cur = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      cells.push(cur);
      out.push({ cells, line: start });
      cells = [];
      cur = '';
      line++;
      start = line;
    } else cur += c;
  }
  if (cur !== '' || cells.length > 0) {
    cells.push(cur);
    out.push({ cells, line: start });
  }
  return out;
}

function isBlank(cells: readonly string[]): boolean {
  return cells.every((c) => c.trim() === '');
}

function toTable(records: { cells: string[]; line: number }[], format: 'csv' | 'xlsx', delimiter?: Delimiter): Table {
  const nonBlank = records.filter((r) => !isBlank(r.cells));
  if (nonBlank.length === 0) throw new TableImportError('The file is empty: no header row was found.');
  const [head, ...rest] = nonBlank;
  return {
    header: head!.cells.map((c) => c.replace(/^\uFEFF/, '').trim()),
    rows: rest.map((r) => r.cells),
    rowNumbers: rest.map((r) => r.line),
    format,
    ...(delimiter ? { delimiter } : {}),
    decimalComma: delimiter === ';' || delimiter === '\t',
  };
}

/** Parse delimited text (comma, semicolon or TAB, detected from the header row). */
export function parseDelimited(text: string): Table {
  const body = text.replace(/^\uFEFF/, '');
  const firstLine = body.split(/\r\n|\r|\n/).find((l) => l.trim() !== '') ?? '';
  const delim = detectDelimiter(firstLine);
  return toTable(splitRecords(body, delim), 'csv', delim);
}

const XLSX_MAGIC = [0x50, 0x4b, 0x03, 0x04];

function looksLikeZip(bytes: Uint8Array): boolean {
  return XLSX_MAGIC.every((b, i) => bytes[i] === b);
}

/**
 * Read a results file chosen by the user: .csv / .tsv / .txt (any of the three
 * delimiters) or .xlsx (first worksheet). Legacy .xls, .ods and .numbers are
 * declined with a message to save as CSV.
 */
export async function readTableFile(name: string, bytes: Uint8Array): Promise<Table> {
  const lower = name.toLowerCase();
  if (/\.(xls|ods|numbers)$/.test(lower)) {
    throw new TableImportError(
      `${name}: this spreadsheet format cannot be read here. Save it as .xlsx or as CSV (File → Save As → CSV UTF-8) and import that.`,
    );
  }
  if (/\.(xlsx|xlsm)$/.test(lower) || looksLikeZip(bytes)) {
    let sheet: string[][];
    try {
      sheet = await readXlsxFirstSheet(bytes);
    } catch (e) {
      const msg = (e as Error).message;
      throw new TableImportError(
        msg === XLSX_UNSUPPORTED
          ? `${name}: this browser cannot unpack .xlsx files. Save the sheet as CSV (File → Save As → CSV UTF-8) and import that.`
          : `${name}: could not read this Excel file (${msg}). Save the sheet as CSV and import that instead.`,
      );
    }
    return toTable(
      sheet.map((cells, i) => ({ cells, line: i + 1 })),
      'xlsx',
    );
  }
  return parseDelimited(new TextDecoder('utf-8').decode(bytes));
}

/** Accept a table or raw delimited text. */
export function asTable(input: string | Table): Table {
  return typeof input === 'string' ? parseDelimited(input) : input;
}

/**
 * Map each column spec to its index in the header. A missing required column
 * throws one message naming every missing column, the accepted names, and the
 * columns the file does have.
 */
export function resolveColumns(table: Table, specs: readonly ColumnSpec[]): Record<string, number | undefined> {
  const norm = table.header.map(normalizeHeader);
  const out: Record<string, number | undefined> = {};
  const missing: ColumnSpec[] = [];
  for (const spec of specs) {
    // Earlier aliases win, so "caseId" is preferred over a generic "id" column.
    let idx = -1;
    for (const alias of spec.aliases) {
      idx = norm.indexOf(normalizeHeader(alias));
      if (idx >= 0) break;
    }
    out[spec.key] = idx >= 0 ? idx : undefined;
    if (idx < 0 && spec.required) missing.push(spec);
  }
  if (missing.length > 0) {
    const have = table.header.filter((h) => h !== '').join(', ') || '(none)';
    const lines = missing.map((s) => `Column "${s.label}" not found. Accepted names: ${s.aliases.join(', ')}.`);
    throw new TableImportError(`${lines.join(' ')} Columns in this file: ${have}.`, 1);
  }
  return out;
}

const MISSING_TOKENS = new Set(['', 'na', 'n/a', 'nan', 'null', 'none', '-', '—']);
const NUMBER_RE = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const DECIMAL_COMMA_RE = /^[+-]?\d*,\d+([eE][+-]?\d+)?$/;

/**
 * Parse a numeric cell. Returns undefined for an empty or "NA"-style cell and
 * NaN for text that is not a number. A decimal comma ("0,91") is accepted when
 * the table allows it (semicolon or TAB delimiter). "inf" / "Infinity" give ±∞
 * (a surface distance for a missed structure).
 */
export function parseNumberCell(cell: string | undefined, decimalComma: boolean): number | undefined {
  if (cell === undefined) return undefined;
  const t = cell.trim().replace(/−/g, '-');
  if (MISSING_TOKENS.has(t.toLowerCase())) return undefined;
  if (NUMBER_RE.test(t)) return Number(t);
  if (decimalComma && DECIMAL_COMMA_RE.test(t)) return Number(t.replace(',', '.'));
  const inf = /^([+-]?)(inf|infinity)$/i.exec(t);
  if (inf) return inf[1] === '-' ? -Infinity : Infinity;
  return NaN;
}

/** The message for a cell that should be a number but is not. */
export function notANumber(row: number, label: string, cell: string, decimalComma: boolean): TableImportError {
  const hint =
    !decimalComma && /^\s*[+-]?\d*,\d+\s*$/.test(cell)
      ? ' A decimal comma is only accepted when the file is separated by semicolons or TABs; in a comma-separated file use a decimal point.'
      : '';
  return new TableImportError(`Row ${row}: ${label} value "${cell.trim()}" is not a number.${hint}`, row);
}
