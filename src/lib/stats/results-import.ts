/**
 * Import ALREADY-COMPUTED per-case results for two models from a CSV/TSV so the
 * existing statistical tests run with NO inference on the client (the "Excel
 * path": a user exports a CSV from Excel and drops it in).
 *
 * Two shapes are supported:
 *  - Segmentation: one row per (case, model) with metric columns (dice, iou, …).
 *  - Classification: one row per case with a truth label and two model scores
 *    (for DeLong / McNemar).
 *
 * Input may be comma, semicolon or TAB separated text, or an .xlsx sheet read
 * by `readTableFile` (./table-import). Errors are user-facing
 * `TableImportError`s. No network.
 */

import {
  asTable,
  notANumber,
  parseNumberCell,
  readTableFile,
  resolveColumns,
  TableImportError,
  type ColumnSpec,
  type Table,
} from './table-import';
import { count } from '../ui/format';
import { maxOf } from './extent';

/** A single already-computed segmentation result for one case and one model. */
export interface SegResultRow {
  /** Case identifier (accession / study id). */
  caseId: string;
  /** Model / algorithm name this row belongs to. */
  model: string;
  /** Dice similarity coefficient. The column is required; a cell may be missing ("NaN", "NA", empty). */
  dice?: number;
  /** Intersection-over-union / Jaccard (optional). */
  iou?: number;
  /** 95th-percentile Hausdorff distance in millimetres (optional). */
  hd95Mm?: number;
  /** Average symmetric surface distance (optional). */
  assd?: number;
  /** Pseudonymous patient id (optional; groups several cases of one patient). */
  patientId?: string;
}

/** A single already-computed classification result for one case (two models). */
export interface ClsResultRow {
  /** Case identifier (accession / study id). */
  caseId: string;
  /** Ground-truth label coerced to 0 or 1. */
  label: number;
  /** Model A score / probability. */
  scoreA: number;
  /** Model B score / probability. */
  scoreB: number;
  /** Pseudonymous patient id (optional). */
  patientId?: string;
}

/** Accepted header names for a pseudonymous patient id (matched ignoring case, spaces and `_`). */
export const PATIENT_ID_ALIASES = ['patientId', 'patient_id', 'PatientID', 'patient', 'subject', 'subject_id', 'subjectId'];
/** Accepted header names for the case id. */
export const CASE_ID_ALIASES = ['caseId', 'case_id', 'CaseID', 'case', 'id', 'accession'];

const SEG_COLUMNS: readonly ColumnSpec[] = [
  { key: 'caseId', label: 'case ID', aliases: CASE_ID_ALIASES, required: true },
  { key: 'model', label: 'model', aliases: ['model', 'model_name', 'algorithm', 'method', 'system'], required: true },
  { key: 'dice', label: 'Dice', aliases: ['dice', 'DSC', 'dice_score'], required: true },
  { key: 'iou', label: 'IoU', aliases: ['iou', 'jaccard'], required: false },
  { key: 'hd95Mm', label: 'HD95 (mm)', aliases: ['hd95', 'hd95_mm', 'HD95 (mm)', 'hausdorff95'], required: false },
  { key: 'assd', label: 'ASSD (mm)', aliases: ['assd', 'assd_mm', 'asd', 'msd'], required: false },
  { key: 'patientId', label: 'patient ID', aliases: PATIENT_ID_ALIASES, required: false },
];

const CLS_COLUMNS: readonly ColumnSpec[] = [
  { key: 'caseId', label: 'case ID', aliases: CASE_ID_ALIASES, required: true },
  { key: 'label', label: 'label', aliases: ['label', 'truth', 'y', 'gt', 'ground_truth', 'class', 'outcome'], required: true },
  { key: 'scoreA', label: 'model A score', aliases: ['scoreA', 'score_a', 'a', 'modelA', 'model_a', 'probA', 'prob_a'], required: true },
  { key: 'scoreB', label: 'model B score', aliases: ['scoreB', 'score_b', 'b', 'modelB', 'model_b', 'probB', 'prob_b'], required: true },
  { key: 'patientId', label: 'patient ID', aliases: PATIENT_ID_ALIASES, required: false },
];

/** Metric columns that are fractions between 0 and 1. */
export type FractionMetric = 'dice' | 'iou';
const FRACTIONS: readonly FractionMetric[] = ['dice', 'iou'];
/** Metric columns that are distances (at least 0, may be infinite). */
const DISTANCES = ['hd95Mm', 'assd'] as const;
/** Rows listed by name in a range error before the rest are counted. */
const MAX_LISTED = 5;

/**
 * Metric values outside their range: Dice or IoU outside 0 to 1, or a
 * negative HD95 or ASSD. Nothing is imported. `percentColumns` lists the
 * fraction columns whose values all look like percentages ({@link looksLikePercent})
 * and which are the only problem; the caller can
 * offer to read the file again with `fromPercent` set to them.
 */
export class MetricRangeError extends TableImportError {
  constructor(
    message: string,
    readonly percentColumns: FractionMetric[],
    row?: number,
  ) {
    super(message, row);
    this.name = 'MetricRangeError';
  }
}

export interface SegParseOptions {
  /** Fraction columns given in percent: their values are divided by 100. */
  fromPercent?: readonly FractionMetric[];
}

/** `v` percent as a fraction, without float noise (87.6 → 0.876, not 0.8759999999999999). */
const percentToFraction = (v: number) => Number((v / 100).toPrecision(15));

/**
 * A fraction column given in percent: every value is 0 or above 1 and at most
 * 100, at least two values are non-zero, and the largest is above 1.5 (a
 * single stray value, or values just above 1, are more likely errors).
 */
function looksLikePercent(values: number[]): boolean {
  const nonZero = values.filter((v) => v !== 0);
  return nonZero.length >= 2 && maxOf(nonZero) > 1.5 && values.every((v) => v === 0 || (v > 1 && v <= 100));
}

function checkRanges(rows: SegResultRow[], rowNumbers: number[], label: (k: string) => string): void {
  const problems: Array<{ row: number; text: string }> = [];
  const badColumns = new Set<string>();
  rows.forEach((r, i) => {
    const rowNo = rowNumbers[i]!;
    for (const k of FRACTIONS) {
      const v = r[k];
      if (v !== undefined && !(v >= 0 && v <= 1)) {
        problems.push({ row: rowNo, text: `Row ${rowNo}: ${label(k)} ${v} is outside 0 to 1.` });
        badColumns.add(k);
      }
    }
    for (const k of DISTANCES) {
      const v = r[k];
      if (v !== undefined && v < 0) {
        problems.push({ row: rowNo, text: `Row ${rowNo}: ${label(k)} ${v} is negative.` });
        badColumns.add(k);
      }
    }
  });
  if (problems.length === 0) return;
  const percentColumns = FRACTIONS.filter(
    (k) => badColumns.has(k) && looksLikePercent(rows.flatMap((r) => (r[k] === undefined ? [] : [r[k]!]))),
  );
  const onlyPercent = percentColumns.length > 0 && [...badColumns].every((k) => (percentColumns as string[]).includes(k));
  const listed = problems.slice(0, MAX_LISTED).map((p) => p.text);
  const rest = new Set(problems.slice(MAX_LISTED).map((p) => p.row));
  rest.forEach((r) => listed.some((t) => t.startsWith(`Row ${r}:`)) && rest.delete(r));
  if (rest.size) listed.push(`… and ${rest.size} more ${rest.size === 1 ? 'row' : 'rows'}.`);
  const hint = onlyPercent
    ? ` The ${percentColumns.map(label).join(' and ')} values look like percentages; divide them by 100.`
    : ' Dice and IoU must be between 0 and 1; HD95 and ASSD cannot be negative.';
  throw new MetricRangeError(
    `${listed.join(' ')}${hint} Nothing was imported.`,
    onlyPercent ? percentColumns : [],
    problems[0]!.row,
  );
}

function cellOf(row: readonly string[], idx: number | undefined): string {
  return idx === undefined ? '' : (row[idx] ?? '').trim();
}

/** Metric columns whose cells may be missing. */
export type SegMetricKey = 'dice' | 'iou' | 'hd95Mm' | 'assd';
const METRIC_KEYS: readonly SegMetricKey[] = ['dice', 'iou', 'hd95Mm', 'assd'];

/** A results file read: its rows, and the file rows whose metric cell was missing, per column present. */
export interface SegResultsRead {
  rows: SegResultRow[];
  /** File row numbers with an empty or "NaN" / "NA"-style cell, for each metric column the file has. */
  missing: Partial<Record<SegMetricKey, number[]>>;
}

/** "rows 9 and 18", "row 4", "rows 2, 5, 9 and 3 more". */
function rowList(rows: readonly number[]): string {
  if (rows.length === 1) return `row ${rows[0]}`;
  if (rows.length <= 3) return `rows ${rows.slice(0, -1).join(', ')} and ${rows[rows.length - 1]}`;
  return `rows ${rows.slice(0, 3).join(', ')} and ${rows.length - 3} more`;
}

const METRIC_NAME: Record<SegMetricKey, string> = { dice: 'Dice', iou: 'IoU', hd95Mm: 'HD95', assd: 'ASSD' };

/**
 * Missing cells in plain words, or null when there are none: "2 rows have no
 * Dice value (rows 9 and 18). 1 row has no HD95 value (row 7). Those cases are
 * left out of that measure only."
 */
export function missingCellsNote(missing: SegResultsRead['missing']): string | null {
  const parts = METRIC_KEYS.flatMap((k) => {
    const rows = missing[k] ?? [];
    if (rows.length === 0) return [];
    const n = rows.length === 1 ? '1 row has' : `${rows.length} rows have`;
    return [`${n} no ${METRIC_NAME[k]} value (${rowList(rows)}).`];
  });
  if (parts.length === 0) return null;
  return `${parts.join(' ')} Those cases are left out of that measure only.`;
}

/**
 * Parse a segmentation results table (one row per case and model) into typed rows.
 *
 * Accepts comma, semicolon or TAB separated text (decimal commas allowed with ;
 * or TAB) or a {@link Table} read from .xlsx by {@link readTableFile}. Headers
 * are matched by alias, ignoring case, spaces and underscores. `caseId`,
 * `model` and `dice` are required; `iou`, `hd95`, `assd` and `patientId` are
 * optional.
 *
 * Dice and IoU must be between 0 and 1 and HD95 and ASSD at least 0; values
 * outside are refused with a {@link MetricRangeError} rather than ranked. A
 * Dice or IoU column in percent is read when `opts.fromPercent` names it.
 *
 * @throws TableImportError with a message for the user: the missing column and
 *   its accepted names, or the row and value that could not be read.
 * @throws MetricRangeError when a metric is out of range.
 */
export function parseSegResultsCsv(input: string | Table, opts: SegParseOptions = {}): SegResultRow[] {
  return readSegResults(input, opts).rows;
}

/**
 * {@link parseSegResultsCsv}, and which metric cells were missing. A missing
 * cell (empty, "NaN", "NA", "null", "-") is kept as missing: the row is still
 * imported and that case is left out of that measure only. The file is refused
 * when a required column has no value at all, or a cell holds text that is not
 * a number (each such cell is named by row and column, up to five).
 */
export function readSegResults(input: string | Table, opts: SegParseOptions = {}): SegResultsRead {
  const table = asTable(input);
  const percent = new Set(opts.fromPercent ?? []);
  const cols = resolveColumns(table, SEG_COLUMNS);
  const label = (k: string) => SEG_COLUMNS.find((c) => c.key === k)!.label;
  const rows: SegResultRow[] = [];
  const missing: SegResultsRead['missing'] = {};
  for (const k of METRIC_KEYS) if (cols[k] !== undefined) missing[k] = [];
  const unreadable: TableImportError[] = [];
  table.rows.forEach((cells, i) => {
    const rowNo = table.rowNumbers[i]!;
    const caseId = cellOf(cells, cols.caseId);
    const model = cellOf(cells, cols.model);
    if (!caseId) throw new TableImportError(`Row ${rowNo}: the case ID is empty.`, rowNo);
    if (!model) throw new TableImportError(`Row ${rowNo}: the model name is empty.`, rowNo);
    const row: SegResultRow = { caseId, model };
    const pid = cellOf(cells, cols.patientId);
    if (pid) row.patientId = pid;
    for (const k of METRIC_KEYS) {
      const idx = cols[k];
      if (idx === undefined) continue;
      const raw = cells[idx] ?? '';
      const val = parseNumberCell(raw, table.decimalComma);
      if (val === undefined) {
        missing[k]!.push(rowNo);
        continue;
      }
      if (Number.isNaN(val)) {
        unreadable.push(notANumber(rowNo, label(k), raw, table.decimalComma));
        continue;
      }
      row[k] = percent.has(k as FractionMetric) ? percentToFraction(val) : val;
    }
    rows.push(row);
  });
  if (unreadable.length > 0) {
    const listed = unreadable.slice(0, MAX_LISTED).map((e) => e.message);
    const more = unreadable.length - listed.length;
    if (more > 0) listed.push(`… and ${count(more, 'more cell')}.`);
    throw new TableImportError(`${listed.join(' ')} Nothing was imported.`, unreadable[0]!.row);
  }
  // A required column with no value at all is not "missing on some cases": the file is not usable.
  const diceMissing = missing.dice ?? [];
  if (rows.length > 0 && diceMissing.length === rows.length) {
    throw new TableImportError(
      `The Dice column has no values (${rowList(diceMissing)}). Fill in Dice for each case and model; nothing was imported.`,
      diceMissing[0],
    );
  }
  checkRanges(rows, table.rowNumbers, label);
  return { rows, missing };
}

/** Read a segmentation results file (.csv, .tsv, .txt or .xlsx) and which metric cells were missing. */
export async function readSegResultsFile(name: string, bytes: Uint8Array, opts: SegParseOptions = {}): Promise<SegResultsRead> {
  const read = readSegResults(await readTableFile(name, bytes), opts);
  if (read.rows.length === 0) throw new TableImportError(`${name}: the header was read but there are no data rows.`);
  return read;
}

/** Read a segmentation results file (.csv, .tsv, .txt or .xlsx) chosen by the user. */
export async function parseSegResultsFile(name: string, bytes: Uint8Array, opts: SegParseOptions = {}): Promise<SegResultRow[]> {
  return (await readSegResultsFile(name, bytes, opts)).rows;
}

/**
 * Pair segmentation rows by case that appear for BOTH models and compute the
 * per-case difference (A − B) for the chosen metric.
 *
 * Cases missing the chosen metric for either model are skipped. Case order
 * follows first appearance of the case id in the input rows.
 *
 * @param rows - Rows from {@link parseSegResultsCsv} (or built by hand).
 * @param modelA - Model whose value is the minuend (A).
 * @param modelB - Model whose value is the subtrahend (B).
 * @param metric - Which metric column to pair on.
 * @returns Aligned `caseIds`, `a`, `b` values, and `diffs` = a − b.
 */
export function pairSegResults(
  rows: SegResultRow[],
  modelA: string,
  modelB: string,
  metric: 'dice' | 'iou' | 'hd95Mm' | 'assd',
): { caseIds: string[]; diffs: number[]; a: number[]; b: number[] } {
  const order: string[] = [];
  const byCase = new Map<string, { a?: number; b?: number }>();

  for (const r of rows) {
    let metricVal: number | undefined;
    if (metric === 'dice') metricVal = r.dice;
    else metricVal = r[metric];

    if (r.model === modelA || r.model === modelB) {
      if (!byCase.has(r.caseId)) {
        byCase.set(r.caseId, {});
        order.push(r.caseId);
      }
    }
    if (metricVal === undefined) continue;
    const slot = byCase.get(r.caseId);
    if (slot === undefined) continue;
    if (r.model === modelA) slot.a = metricVal;
    else if (r.model === modelB) slot.b = metricVal;
  }

  const caseIds: string[] = [];
  const a: number[] = [];
  const b: number[] = [];
  const diffs: number[] = [];

  for (const id of order) {
    const slot = byCase.get(id)!;
    if (slot.a === undefined || slot.b === undefined) continue;
    caseIds.push(id);
    a.push(slot.a);
    b.push(slot.b);
    diffs.push(slot.a - slot.b);
  }

  return { caseIds, diffs, a, b };
}

/** Coerce a raw label cell to 0 / 1; returns undefined when unrecognised. */
export function coerceBinaryLabel(cell: string | undefined): number | undefined {
  if (cell === undefined) return undefined;
  const t = cell.trim().toLowerCase();
  if (t.length === 0) return undefined;
  if (['1', '1.0', 'true', 'positive', 'present', 'pos', 'yes'].includes(t)) return 1;
  if (['0', '0.0', 'false', 'negative', 'absent', 'neg', 'no'].includes(t)) return 0;
  return undefined;
}

/**
 * Parse a classification results table (one row per case: label and two model
 * scores, for DeLong / McNemar / decision-aware scoring). Same input rules as
 * {@link parseSegResultsCsv}. The label is coerced to 0/1 (1/0, true/false,
 * positive/negative, present/absent, yes/no). `patientId` is optional.
 *
 * @throws TableImportError with a message for the user.
 */
export function parseClsResultsCsv(input: string | Table): ClsResultRow[] {
  const table = asTable(input);
  const cols = resolveColumns(table, CLS_COLUMNS);
  const rows: ClsResultRow[] = [];
  table.rows.forEach((cells, i) => {
    const rowNo = table.rowNumbers[i]!;
    const caseId = cellOf(cells, cols.caseId);
    if (!caseId) throw new TableImportError(`Row ${rowNo}: the case ID is empty.`, rowNo);
    const rawLabel = cells[cols.label!] ?? '';
    const label = coerceBinaryLabel(rawLabel);
    if (label === undefined) {
      throw new TableImportError(
        `Row ${rowNo}: label "${rawLabel.trim()}" is not a binary outcome. Use 1/0, positive/negative, true/false or yes/no.`,
        rowNo,
      );
    }
    const score = (key: 'scoreA' | 'scoreB', what: string): number => {
      const raw = cells[cols[key]!] ?? '';
      const v = parseNumberCell(raw, table.decimalComma);
      if (v === undefined) throw new TableImportError(`Row ${rowNo}: the ${what} is empty.`, rowNo);
      if (!Number.isFinite(v)) throw notANumber(rowNo, what, raw, table.decimalComma);
      return v;
    };
    const row: ClsResultRow = { caseId, label, scoreA: score('scoreA', 'model A score'), scoreB: score('scoreB', 'model B score') };
    const pid = cellOf(cells, cols.patientId);
    if (pid) row.patientId = pid;
    rows.push(row);
  });
  return rows;
}

/** Read a classification results file (.csv, .tsv, .txt or .xlsx) chosen by the user. */
export async function parseClsResultsFile(name: string, bytes: Uint8Array): Promise<ClsResultRow[]> {
  const rows = parseClsResultsCsv(await readTableFile(name, bytes));
  if (rows.length === 0) throw new TableImportError(`${name}: the header was read but there are no data rows.`);
  return rows;
}
