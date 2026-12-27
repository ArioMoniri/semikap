/**
 * Case-level reads for Readers vs AI (UX spec §12 "Reader studies", issue
 * #98): a table with one row per case, one column per reader, a column for
 * the AI and, optionally, a reference column. Imported on this device only.
 *
 * What is kept, per profile in profile data (IndexedDB, `profileScope`, so
 * deleting the profile removes it): readers as "Reader 1, 2…" in column
 * order (a column header may be a person's name, so headers are not kept),
 * case ids as this profile's salted pseudonyms, the reads (normalised once,
 * `normalizeRead`), the AI's name ("AI", or a name the person types: a
 * column header is never kept, it may be a person's name) and the reference
 * column. Nothing leaves the device. Tests: tests/reads.test.ts.
 */

import { whenLabel } from './result-sets';
import { pseudonym } from './export-privacy';
import { csvCell } from './export';
import { profileDataKV, updateKey, type AsyncKV } from '../state/profile-data';
import { profileScope } from '../workspace/profiles';
import { TableImportError, type Table } from '../stats/table-import';
import { readerLabels } from '../agreement/reader-names';
import type { ReadersVsAi } from '../agreement/reader-band';
import { readersVerdict, READERS_MRMC_LINE } from './readers-verdict';
import { count } from '../ui/format';
import { mulberry32 } from '../stats/paired-tests';

export interface ReadsTable {
  schema: 'tamias.reads.v1';
  id: string;
  importedAt: string;
  /** Case ids as this profile's pseudonyms. */
  cases: string[];
  /** "Reader 1", "Reader 2", … in column order. */
  readers: string[];
  /** cases × readers; null: not read. */
  values: (string | null)[][];
  ai: { name: string; values: (string | null)[] };
  /** A reference read per case, when the table has a reference column. */
  reference: (string | null)[] | null;
  /** The made-up example that comes with the app (`exampleReads`). */
  example?: boolean;
}

/** Which header columns (by index, the case column is 0) are the AI and the reference; the AI's name, if typed. */
export interface ReadsColumns {
  /** null: not chosen yet (no header looks like an AI's). */
  ai: number | null;
  reference: number | null;
  name?: string;
}

const AI_HEADER = /\b(ai|model|algorithm|cad)\b/i;
const REF_HEADER = /^(reference|ref|truth|ground[ _-]?truth|gt|consensus)$/i;

/**
 * The AI column (a header that says AI, model or algorithm) and a reference
 * column by name. With no AI-like header there is no guess: the person picks
 * the column, so a reader's column is never taken for the AI's.
 */
export function guessColumns(header: readonly string[]): ReadsColumns {
  const ref = header.findIndex((h, i) => i > 0 && REF_HEADER.test(h.trim()));
  const ai = header.findIndex((h, i) => i > 0 && i !== ref && AI_HEADER.test(h));
  return { ai: ai < 0 ? null : ai, reference: ref < 0 ? null : ref };
}

/**
 * A read as kept and compared, worked out once here: spaces trimmed, case
 * ignored, a number written one way ("1", "1.0" and "01" are "1"); blank and
 * NA are no read. Scoring and the agreement statistics read these.
 */
export function normalizeRead(cell: string | null | undefined): string | null {
  const t = (cell ?? '').trim();
  if (t === '' || /^(na|n\/a|nan)$/i.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) && /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(t) ? String(n) : t.toLowerCase();
}
const read = normalizeRead;

/** The table as kept: readers renamed, case ids pseudonymised. */
export async function readsFromTable(table: Table, cols: ReadsColumns, salt: string, now: string): Promise<ReadsTable> {
  const width = table.header.length;
  const aiCol = cols.ai;
  if (aiCol === null || aiCol < 1 || aiCol >= width) throw new TableImportError('Choose the column with the AI’s reads.');
  if (cols.reference !== null && (cols.reference < 1 || cols.reference >= width || cols.reference === aiCol)) {
    throw new TableImportError('The reference column must be another column than the AI’s.');
  }
  const readerCols = table.header.map((_, i) => i).filter((i) => i > 0 && i !== aiCol && i !== cols.reference);
  if (readerCols.length < 2) throw new TableImportError('The table needs at least two reader columns besides the AI and the reference.');
  if (table.rows.length === 0) throw new TableImportError('The file has no rows of reads.');
  const seen = new Set<string>();
  const cases: string[] = [];
  for (const [r, row] of table.rows.entries()) {
    const id = (row[0] ?? '').trim();
    if (!id) throw new TableImportError(`Row ${table.rowNumbers[r] ?? r + 2} has no case id.`);
    if (seen.has(id)) throw new TableImportError(`Case ${r + 1} appears twice. Give each case one row.`);
    seen.add(id);
    cases.push(await pseudonym(salt, 'case', id));
  }
  const name = (cols.name ?? '').trim().slice(0, 60) || 'AI';
  return {
    schema: 'tamias.reads.v1',
    id: `reads-${crypto.randomUUID()}`,
    importedAt: now,
    cases,
    readers: readerLabels(readerCols.map(() => '')),
    values: table.rows.map((row) => readerCols.map((i) => read(row[i]))),
    ai: { name, values: table.rows.map((row) => read(row[aiCol])) },
    reference: cols.reference === null ? null : table.rows.map((row) => read(row[cols.reference!])),
  };
}

const KEY = 'tamias.data.reads.v1';
const keyFor = (profileId: string) => profileScope(profileId).key(KEY);
const kv = (store?: AsyncKV) => store ?? profileDataKV();

function isReads(v: unknown): v is ReadsTable {
  const t = v as Partial<ReadsTable> | null;
  return (
    !!t &&
    t.schema === 'tamias.reads.v1' &&
    typeof t.id === 'string' &&
    Array.isArray(t.cases) &&
    Array.isArray(t.readers) &&
    Array.isArray(t.values) &&
    !!t.ai &&
    Array.isArray(t.ai.values)
  );
}

/** A kept table with its reads normalised (tables kept before `normalizeRead` included). */
const normalised = (t: ReadsTable): ReadsTable => ({
  ...t,
  values: t.values.map((row) => row.map(read)),
  ai: { ...t.ai, values: t.ai.values.map(read) },
  reference: t.reference ? t.reference.map(read) : null,
});

/** The profile's imported reads, oldest first. */
export async function listReads(profileId: string, store?: AsyncKV): Promise<ReadsTable[]> {
  const v = await kv(store).get(keyFor(profileId));
  return Array.isArray(v) ? v.filter(isReads).map(normalised) : [];
}

const sameList = <T>(a: readonly T[] | null, b: readonly T[] | null, same: (x: T, y: T) => boolean = Object.is): boolean =>
  a === b || (!!a && !!b && a.length === b.length && a.every((x, i) => same(x, b[i] as T)));

/** The same table of reads, value for value. */
function sameReads(a: ReadsTable, b: ReadsTable): boolean {
  return (
    a.id === b.id &&
    a.importedAt === b.importedAt &&
    !!a.example === !!b.example &&
    a.ai.name === b.ai.name &&
    sameList(a.cases, b.cases) &&
    sameList(a.readers, b.readers) &&
    sameList(a.ai.values, b.ai.values) &&
    sameList(a.reference, b.reference) &&
    sameList(a.values, b.values, (x, y) => sameList(x, y))
  );
}

/**
 * `next`, a fresh read of the list, with each table that did not change since
 * `prev` kept as the same object. A list is read again after any save; a
 * comparison open on an unchanged table then keeps its interval, worked out,
 * running or cancelled, instead of starting it again (issue #293).
 */
export function keepUnchanged(prev: readonly ReadsTable[] | null, next: ReadsTable[]): ReadsTable[] {
  if (!prev) return next;
  return next.map((t) => {
    const old = prev.find((p) => p.id === t.id);
    return old && sameReads(old, t) ? old : t;
  });
}

function announce(profileId: string) {
  const g = globalThis as { dispatchEvent?: (e: Event) => boolean };
  if (typeof g.dispatchEvent === 'function' && typeof CustomEvent === 'function') g.dispatchEvent(new CustomEvent(READS_EVENT, { detail: profileId }));
}

/** Delete a table of reads (comparisons made from it then say its reads are no longer kept). */
export async function deleteReads(profileId: string, id: string, store?: AsyncKV): Promise<void> {
  await updateKey(kv(store), keyFor(profileId), (v) => (Array.isArray(v) ? v.filter(isReads) : []).filter((x) => x.id !== id));
  announce(profileId);
}

export async function saveReads(profileId: string, t: ReadsTable, store?: AsyncKV): Promise<void> {
  await updateKey(kv(store), keyFor(profileId), (v) => [...(Array.isArray(v) ? v.filter(isReads) : []).filter((x) => x.id !== t.id), t]);
  announce(profileId);
}

/** Fired on `globalThis` (detail: the profile id) after reads are saved. */
export const READS_EVENT = 'tamias:reads';

/** How a table of reads is offered: "24 cases, 4 readers, imported 13:20". */
/** How a saved Readers vs AI comparison names its reads ("Reads: Example: 40 cases, 4 readers, imported 18:54"). */
export function readsSourceLabel(t: ReadsTable, now: Date = new Date()): string {
  return `Reads: ${readsLabel(t, now)}`;
}

/** Whether a saved comparison's reads label is the example that comes with the app. */
export function isExampleReadsLabel(label: string): boolean {
  return label.startsWith('Reads: Example: ');
}

export function readsLabel(t: ReadsTable, now: Date = new Date()): string {
  // The same time format as a results file's label in step 2 ("12:04", "3 Dec, 12:04").
  const when = whenLabel(t.importedAt, now);
  const time = when ? `, imported ${when}` : '';
  return `${t.example ? 'Example: ' : ''}${count(t.cases.length, 'case')}, ${count(t.readers.length, 'reader')}${time}`;
}

/**
 * The example that comes with the app, to try the page: 40 made-up cases
 * (finding present or absent), 4 readers right about 80 to 90% of the time
 * and an AI right about 85%, drawn from a fixed seed so it is the same each
 * time. Built here, offline; marked `example` wherever it is offered.
 */
export async function exampleReads(salt: string, now: string): Promise<ReadsTable> {
  const rng = mulberry32(98);
  const accuracy = [0.9, 0.85, 0.8, 0.85, 0.85];
  const rows = Array.from({ length: 40 }, (_, i) => {
    const truth = rng() < 0.5 ? 'present' : 'absent';
    const reads = accuracy.map((p) => (rng() < p ? truth : truth === 'present' ? 'absent' : 'present'));
    return [`example-${String(i + 1).padStart(2, '0')}`, ...reads];
  });
  const header = ['case', 'Reader 1', 'Reader 2', 'Reader 3', 'Reader 4', 'AI'];
  const table = { header, rows, rowNumbers: rows.map((_, i) => i + 2), decimalComma: false } as unknown as Table;
  const t = await readsFromTable(table, { ai: 5, reference: null, name: 'Example AI' }, salt, now);
  return { ...t, example: true };
}

const pct = (x: number) => (Number.isFinite(x) ? (x * 100).toFixed(1) : '');

/** The result as CSV: one row per reader ("Reader N") and the AI, then the summary lines. No reader names, no case ids. */
export function readsExportCsv(t: ReadsTable, r: ReadersVsAi): string {
  const v = readersVerdict(r);
  const lines = [
    ['who', 'agreement_with_reference_percent', 'ai_on_the_same_cases_percent', 'cases'].join(','),
    ...r.readers.map((x) => [csvCell(x.reader), pct(x.agreement), pct(x.ai), x.cases].join(',')),
    [csvCell(t.ai.name), pct(r.ai.agreement), '', r.ai.cases].join(','),
    '',
    ['verdict', csvCell(v.label)].join(','),
    ['sentence', csvCell(v.sentence)].join(','),
    ['reference', csvCell(v.reference)].join(','),
    ['ai_point', csvCell(v.point)].join(','),
    ...(r.difference
      ? [
          ['ai_minus_readers_mean', r.difference.mean.toFixed(4)].join(','),
          ['ai_minus_readers_95ci', `${r.difference.low.toFixed(4)} to ${r.difference.high.toFixed(4)}`].join(','),
          ['interval', r.difference.method === 'bootstrap' ? 'BCa case bootstrap, 2000 resamples, fixed seed' : 't interval over cases'].join(','),
        ]
      : []),
    ...(t.example ? [['example', csvCell('Made-up reads that come with the app')].join(',')] : []),
    ['note', csvCell(READERS_MRMC_LINE)].join(','),
  ];
  return `${lines.join('\n')}\n`;
}
