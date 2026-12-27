/**
 * Import per-case classification labels and model scores from CSV or JSON.
 *
 * Browser-safe and pure: no DOM, network, or filesystem access. Column-name
 * matching is case-insensitive and a small set of synonyms is accepted.
 *
 * Every row needs a score. A file whose score column is not named like one
 * (scoreA / scoreB / prob_malignant) is refused with a {@link ScoreColumnError}
 * that lists the numeric columns, so the person importing it can choose; the
 * label is never used in place of a score.
 */

import { CASE_ID_ALIASES, PATIENT_ID_ALIASES, coerceBinaryLabel } from '../stats/results-import';
import {
  asTable,
  normalizeHeader,
  notANumber,
  parseNumberCell,
  readTableFile,
  resolveColumns,
  TableImportError,
  type ColumnSpec,
  type Table,
} from '../stats/table-import';

/**
 * A single per-case label row: caseId, binary label (0/1), the model's score
 * and an optional pseudonymous patient id (several cases of one patient are
 * resampled together by the patient-level bootstrap).
 */
export interface CaseLabel {
  caseId: string;
  label: number;
  score: number;
  patientId?: string;
}

/** Which column (or JSON key) holds the model's score, when it is not named `score`. */
export interface LabelReadOptions {
  scoreColumn?: string;
}

const SCORE_ALIASES = ['score', 'prob', 'probability', 'p', 'pred', 'prediction'];

/**
 * The file has no column named like a score. `candidates` are its numeric
 * columns (or JSON keys) other than the case, label and patient IDs; when there
 * are any, the caller lets the user choose one and reads the file again with
 * `scoreColumn`.
 */
export class ScoreColumnError extends TableImportError {
  constructor(
    message: string,
    readonly candidates: string[],
  ) {
    super(message, 1);
    this.name = 'ScoreColumnError';
  }
}

function noScoreColumn(candidates: string[], columns: string[]): ScoreColumnError {
  const have = columns.filter((c) => c !== '').join(', ') || '(none)';
  return new ScoreColumnError(
    candidates.length > 0
      ? `No column is named score. Choose the score column: ${candidates.join(', ')}.`
      : `No score column. Accepted names: ${SCORE_ALIASES.join(', ')}. Columns in this file: ${have}.`,
    candidates,
  );
}

const LABEL_COLUMNS: readonly ColumnSpec[] = [
  { key: 'caseId', label: 'case ID', aliases: CASE_ID_ALIASES, required: true },
  { key: 'label', label: 'label', aliases: ['label', 'class', 'truth', 'y', 'gt', 'ground_truth', 'outcome'], required: true },
  { key: 'score', label: 'score', aliases: SCORE_ALIASES, required: false },
  { key: 'patientId', label: 'patient ID', aliases: PATIENT_ID_ALIASES, required: false },
];

/**
 * Coerce a raw cell value to a binary label (0 or 1), or throw if unparseable.
 * @param raw the raw string cell for the label column
 * @returns 0 or 1
 */
function coerceLabel(raw: string, where = ''): number {
  const v = coerceBinaryLabel(raw);
  if (v === undefined) {
    throw new TableImportError(
      `${where}label "${raw.trim()}" is not a binary outcome. Use 1/0, positive/negative, true/false or yes/no.`,
    );
  }
  return v;
}

/**
 * Columns of a label table that could hold a model's score: every non-empty
 * cell is a finite number, at least one cell is filled, and the column is not
 * the case ID, label or patient ID. In header order.
 */
export function scoreColumnCandidates(table: Table): string[] {
  const cols = resolveColumns(
    table,
    LABEL_COLUMNS.map((c) => ({ ...c, required: false })),
  );
  const taken = new Set([cols.caseId, cols.label, cols.patientId].filter((i): i is number => i !== undefined));
  const out: string[] = [];
  table.header.forEach((name, idx) => {
    if (taken.has(idx) || name === '') return;
    let filled = 0;
    for (const cells of table.rows) {
      const v = parseNumberCell(cells[idx], table.decimalComma);
      if (v === undefined) continue;
      if (!Number.isFinite(v)) return;
      filled++;
    }
    if (filled > 0) out.push(name);
  });
  return out;
}

/** Index of the score column: the one the user picked, else one named like a score. */
function scoreIndex(table: Table, aliasIdx: number | undefined, opts: LabelReadOptions): number {
  if (opts.scoreColumn !== undefined) {
    const want = normalizeHeader(opts.scoreColumn);
    const idx = table.header.findIndex((h) => normalizeHeader(h) === want);
    if (idx < 0) {
      const have = table.header.filter((h) => h !== '').join(', ') || '(none)';
      throw new TableImportError(`Column "${opts.scoreColumn}" not found. Columns in this file: ${have}.`, 1);
    }
    return idx;
  }
  if (aliasIdx !== undefined) return aliasIdx;
  throw noScoreColumn(scoreColumnCandidates(table), table.header);
}

/**
 * Parse a label table (CSV, semicolon or TAB text, or a sheet from .xlsx) into
 * CaseLabel rows. Headers are matched by alias, ignoring case, spaces and `_`
 * (caseId / case_id / CaseID / case, label / truth / class, score / prob,
 * patientId / patient_id / PatientID). Decimal commas are accepted with ; or TAB.
 * The score comes from `opts.scoreColumn`, or from a column named like a score;
 * without either it throws a {@link ScoreColumnError}. An empty score cell is an error.
 * @returns parsed rows in file order; throws a user-facing TableImportError
 */
export function parseLabelCsv(input: string | Table, opts: LabelReadOptions = {}): CaseLabel[] {
  const table = asTable(input);
  const cols = resolveColumns(table, LABEL_COLUMNS);
  const scoreIdx = scoreIndex(table, cols.score, opts);
  const header = table.header[scoreIdx] ?? '';
  const scoreName = header === '' || normalizeHeader(header) === 'score' ? 'score' : `score (${header})`;
  return table.rows.map((cells, i) => {
    const rowNo = table.rowNumbers[i]!;
    const caseId = (cells[cols.caseId!] ?? '').trim();
    if (!caseId) throw new TableImportError(`Row ${rowNo}: the case ID is empty.`, rowNo);
    const label = coerceLabel(cells[cols.label!] ?? '', `Row ${rowNo}: `);
    const raw = cells[scoreIdx] ?? '';
    const score = parseNumberCell(raw, table.decimalComma);
    if (score === undefined) throw new TableImportError(`Row ${rowNo}: the ${scoreName} is empty.`, rowNo);
    if (!Number.isFinite(score)) throw notANumber(rowNo, scoreName, raw, table.decimalComma);
    const row: CaseLabel = { caseId, label, score };
    const pid = cols.patientId === undefined ? '' : (cells[cols.patientId] ?? '').trim();
    if (pid) row.patientId = pid;
    return row;
  });
}

/** Read a label file chosen by the user: .json, .csv / .tsv / .txt or .xlsx. */
export async function parseLabelFile(name: string, bytes: Uint8Array, opts: LabelReadOptions = {}): Promise<CaseLabel[]> {
  if (name.toLowerCase().endsWith('.json')) return parseLabelJson(new TextDecoder().decode(bytes), opts);
  return parseLabelCsv(await readTableFile(name, bytes), opts);
}

const JSON_ID_KEYS = new Set(['caseId', 'label', 'patientId', 'patient_id']);

/** Numeric keys of the JSON rows (score candidates) and every key seen, for the message. */
function jsonKeys(data: readonly unknown[]): { numeric: string[]; all: string[] } {
  const all = new Set<string>();
  const numeric = new Set<string>();
  for (const item of data) {
    if (typeof item !== 'object' || item === null) continue;
    for (const [k, v] of Object.entries(item as Record<string, unknown>)) {
      all.add(k);
      if (!JSON_ID_KEYS.has(k) && typeof v === 'number' && Number.isFinite(v)) numeric.add(k);
    }
  }
  return { numeric: [...numeric], all: [...all] };
}

/**
 * Parse a JSON array of {caseId,label,score} into CaseLabel rows with validation.
 * The score is read from `opts.scoreColumn` when given, else from `score`; a
 * file with neither throws a {@link ScoreColumnError} naming its numeric keys.
 * @param text JSON document containing an array of label objects
 * @returns parsed rows in array order; throws on non-array input or a bad row
 */
export function parseLabelJson(text: string, opts: LabelReadOptions = {}): CaseLabel[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Expected a JSON array of label rows');
  const scoreKey = opts.scoreColumn ?? 'score';
  const hasScoreKey = data.some((item) => typeof item === 'object' && item !== null && scoreKey in (item as object));
  if (!hasScoreKey && data.length > 0) {
    const keys = jsonKeys(data);
    if (opts.scoreColumn !== undefined) {
      throw new TableImportError(`Key "${opts.scoreColumn}" not found. Keys in this file: ${keys.all.join(', ')}.`, 1);
    }
    throw noScoreColumn(keys.numeric, keys.all);
  }
  const rows: CaseLabel[] = [];
  for (let i = 0; i < data.length; i++) {
    const item = data[i] as unknown;
    if (typeof item !== 'object' || item === null) {
      throw new Error(`Row ${i} is not an object`);
    }
    const rec = item as Record<string, unknown>;
    const caseIdRaw = rec['caseId'];
    if (typeof caseIdRaw !== 'string') {
      throw new Error(`Row ${i} has missing or non-string caseId`);
    }
    const labelRaw = rec['label'];
    let label: number;
    if (typeof labelRaw === 'number') {
      label = coerceLabel(String(labelRaw));
    } else if (typeof labelRaw === 'boolean') {
      label = labelRaw ? 1 : 0;
    } else if (typeof labelRaw === 'string') {
      label = coerceLabel(labelRaw);
    } else {
      throw new Error(`Row ${i} has missing or invalid label`);
    }
    const scoreRaw = rec[scoreKey];
    if (scoreRaw === undefined || scoreRaw === null) throw new Error(`Row ${i} (${caseIdRaw}) has no ${scoreKey}`);
    if (typeof scoreRaw !== 'number' || !Number.isFinite(scoreRaw)) {
      throw new Error(`Row ${i} has invalid ${scoreKey}`);
    }
    const row: CaseLabel = { caseId: caseIdRaw, label, score: scoreRaw };
    const pid = rec['patientId'] ?? rec['patient_id'];
    if (typeof pid === 'string' && pid.trim() !== '') row.patientId = pid.trim();
    rows.push(row);
  }
  return rows;
}

/** Two models' scores paired by case ID, for DeLong and McNemar. */
export interface PairedScores {
  caseIds: string[];
  labels: number[];
  scoresA: number[];
  scoresB: number[];
  /** Cases only model A (or only model B) scored; left out of the pairing. */
  onlyA: string[];
  onlyB: string[];
}

/**
 * Pair model A's and model B's rows by case ID, in A's order. A case whose
 * label differs between the two is refused: the two files disagree on the truth.
 * A case ID repeated within one file is refused too.
 */
export function pairScoresByCase(a: readonly CaseLabel[], b: readonly CaseLabel[]): PairedScores {
  // A repeated case ID would pair the wrong scores; refuse it. Name the count, not the IDs.
  for (const [rows, who] of [[a, 'A'], [b, 'B']] as const) {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const r of rows) (seen.has(r.caseId) ? repeated : seen).add(r.caseId);
    if (repeated.size > 0) {
      throw new Error(
        `${repeated.size} case ID${repeated.size === 1 ? ' appears' : 's appear'} more than once in model ${who}'s file. Each case needs one row.`,
      );
    }
  }
  const bByCase = new Map(b.map((r) => [r.caseId, r]));
  const out: PairedScores = { caseIds: [], labels: [], scoresA: [], scoresB: [], onlyA: [], onlyB: [] };
  for (const ra of a) {
    const rb = bByCase.get(ra.caseId);
    if (!rb) {
      out.onlyA.push(ra.caseId);
      continue;
    }
    if (ra.label !== rb.label) {
      throw new Error(`Case ${ra.caseId} has label ${ra.label} for model A but ${rb.label} for model B.`);
    }
    out.caseIds.push(ra.caseId);
    out.labels.push(ra.label);
    out.scoresA.push(ra.score);
    out.scoresB.push(rb.score);
  }
  const inA = new Set(a.map((r) => r.caseId));
  for (const rb of b) if (!inA.has(rb.caseId)) out.onlyB.push(rb.caseId);
  return out;
}

/**
 * Split rows into parallel labels and scores arrays. The label is never used
 * as a score: a row without a finite score throws.
 * @param rows parsed CaseLabel rows
 * @returns { labels, scores } preserving input order
 */
export function toLabelsAndScores(rows: readonly CaseLabel[]): { labels: number[]; scores: number[] } {
  const labels: number[] = [];
  const scores: number[] = [];
  for (const row of rows) {
    if (typeof row.score !== 'number' || !Number.isFinite(row.score)) {
      throw new Error(`Case ${row.caseId} has no score; a score is never taken from the label.`);
    }
    labels.push(row.label);
    scores.push(row.score);
  }
  return { labels, scores };
}
