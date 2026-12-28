/**
 * Shared reading of the tables of a pathology study import (#258 slice D2):
 * the file as a table (CSV, TSV, semicolon-separated or .xlsx, through the
 * shared reader), its two hashes for the data fingerprint, and the hash shape
 * the radiology import (slice D1) uses, so the results engine can take either.
 *
 * Messages name the file by its role ("slide list"), never by its file name,
 * which can hold an accession number.
 */
import { fingerprintFile, type FileFingerprint, type FileRole } from '../../plan/fingerprint';
import { normalizeHeader, readTableFile, TableImportError, type Table } from '../../stats/table-import';

/** What a file is to a pathology study; `qc-reference` and `qc-output` are a slide-QC evaluation's flag files (#288 E7); `reader-output` a reader's scores (#288 E4). */
export type SlideFileRole = 'slide-manifest' | 'reference' | 'output' | 'exclusions' | 'qc-reference' | 'qc-output' | 'reader-output';

/**
 * The two hashes of one imported file, in the same shape as the radiology
 * import's `StudyFileHash` (slice D1).
 */
export interface StudyFileHash {
  /** A table's role, or (#288 E6) the scoring region or a positions file, or (#288 E5) a cell points file. */
  role: SlideFileRole | 'scoring-region' | 'reference-positions' | 'output-positions' | 'reference-cells' | 'output-cells';
  /** The product an output file belongs to; absent for the other roles. */
  product?: string;
  /** SHA-256 of the file's bytes, lower-case hex. */
  bytesSha256: string;
  /** SHA-256 of the file's content form (`plan/fingerprint.ts`), lower-case hex. */
  contentSha256: string;
}

/** A file picked by the user. The name is read for its extension only. */
export interface PickedTable {
  name: string;
  bytes: Uint8Array;
}

/** A pathology import problem. The message names no id and no file name. */
export class SlideImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SlideImportError';
  }
}

const ROLE_WORDS: Record<SlideFileRole, string> = {
  'slide-manifest': 'Slide list',
  reference: 'Reference file',
  output: 'Score file',
  exclusions: 'Exclusion list',
  'reader-output': 'Reader score file',
  'qc-reference': 'QC reference file',
  'qc-output': 'QC flag file',
};

/** How a role is named in messages. */
export function roleWords(role: SlideFileRole): string {
  return ROLE_WORDS[role];
}

/** Read a picked file as a table. Errors name the role, not the file. */
export async function readSlideTable(file: PickedTable, role: SlideFileRole): Promise<Table> {
  const ext = /\.[A-Za-z0-9]+$/.exec(file.name)?.[0] ?? '.csv';
  try {
    const t = await readTableFile(`${role}${ext}`, file.bytes);
    if (t.header.length === 0) throw new TableImportError('The file is empty.');
    return t;
  } catch (e) {
    const msg = (e as Error).message.split(`${role}${ext}`).join('this file');
    throw new SlideImportError(`${roleWords(role)}: ${msg}`);
  }
}

/** The content form used for a table's content hash; `bytes` where TAMIAS has none (.xlsx, semicolons). */
function formatOf(table: Table): 'csv' | 'tsv' | 'bytes' {
  if (table.format === 'xlsx') return 'bytes';
  if (table.delimiter === '\t') return 'tsv';
  if (table.delimiter === ',' || table.delimiter === undefined) return 'csv';
  return 'bytes';
}

/** Both hashes of a picked file, as the plan's data fingerprint takes them. */
export async function hashSlideTable(file: PickedTable, table: Table, role: SlideFileRole, productId: string | null): Promise<FileFingerprint> {
  const blob = new Blob([file.bytes as Uint8Array<ArrayBuffer>]);
  const r: FileRole = role;
  try {
    return await fingerprintFile({ role: r, productId, format: formatOf(table), file: blob });
  } catch {
    // A table the content form cannot read (a row longer than its header):
    // the content hash is the byte hash, so any byte change is a data change.
    return fingerprintFile({ role: r, productId, format: 'bytes', file: blob });
  }
}

/** The D1-shaped view of a file's hashes. */
export function studyFileHash(fp: FileFingerprint): StudyFileHash {
  return {
    role: fp.role as StudyFileHash['role'],
    ...(fp.productId !== null ? { product: fp.productId } : {}),
    bytesSha256: fp.bytesSha256,
    contentSha256: fp.contentSha256,
  };
}

/** Index of the first header matching an alias (ignoring case, spaces, `_`, `-`), or -1. */
export function findColumn(table: Table, aliases: readonly string[]): number {
  const norm = table.header.map(normalizeHeader);
  for (const a of aliases) {
    const i = norm.indexOf(normalizeHeader(a));
    if (i >= 0) return i;
  }
  return -1;
}

/** A required column's index, or an error naming the accepted headers. */
export function requireColumn(table: Table, role: SlideFileRole, label: string, aliases: readonly string[]): number {
  const i = findColumn(table, aliases);
  if (i < 0) throw new SlideImportError(`${roleWords(role)}: no ${label} column. Accepted names: ${aliases.join(', ')}.`);
  return i;
}

/** A cell, trimmed and NFC; empty and "NA"-style cells are null. */
export function cellText(row: readonly string[], i: number): string | null {
  if (i < 0) return null;
  const t = (row[i] ?? '').trim().normalize('NFC');
  return t === '' || /^(?:na|n\/a|nan|null|none|-|—)$/i.test(t) ? null : t;
}

/** "row 3", "rows 3, 7 and 9" (at most `max` listed). */
export function rowList(rows: readonly number[], max = 8): string {
  const shown = rows.slice(0, max);
  const more = rows.length - shown.length;
  const head = shown.length === 1 ? `row ${shown[0]}` : `rows ${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
  return more > 0 ? `${head.replace(' and ', ', ')} and ${more} more` : head;
}

/** Header names that read as a direct identifier: such a column is never read. */
const IDENTIFIER_HEADER = /accession|barcode|mrn|medicalrecord|name|dob|birth|filename|file|path|label|macro|ssn|nhs|address|phone|email/;

/** True when a header reads as a direct identifier. */
export function identifierHeader(header: string): boolean {
  return IDENTIFIER_HEADER.test(normalizeHeader(header));
}
