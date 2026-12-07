/**
 * Import per-case classification/detection labels from CSV or JSON sources.
 *
 * Browser-safe and pure: no DOM, network, or filesystem access. Column-name
 * matching is case-insensitive and a small set of synonyms is accepted.
 */

import { CASE_ID_ALIASES, PATIENT_ID_ALIASES, coerceBinaryLabel } from '../stats/results-import';
import {
  asTable,
  notANumber,
  parseNumberCell,
  readTableFile,
  resolveColumns,
  TableImportError,
  type ColumnSpec,
  type Table,
} from '../stats/table-import';

/**
 * A single per-case label row: caseId, binary label (0/1), optional score in [0,1]
 * and optional pseudonymous patient id (several cases of one patient are resampled
 * together by the patient-level bootstrap).
 */
export interface CaseLabel {
  caseId: string;
  label: number;
  score?: number;
  patientId?: string;
}

const LABEL_COLUMNS: readonly ColumnSpec[] = [
  { key: 'caseId', label: 'case ID', aliases: CASE_ID_ALIASES, required: true },
  { key: 'label', label: 'label', aliases: ['label', 'class', 'truth', 'y', 'gt', 'ground_truth', 'outcome'], required: true },
  { key: 'score', label: 'score', aliases: ['score', 'prob', 'probability', 'p', 'pred', 'prediction'], required: false },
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
 * Parse a label table (CSV, semicolon or TAB text, or a sheet from .xlsx) into
 * CaseLabel rows. Headers are matched by alias, ignoring case, spaces and `_`
 * (caseId / case_id / CaseID / case, label / truth / class, score / prob,
 * patientId / patient_id / PatientID). Decimal commas are accepted with ; or TAB.
 * @returns parsed rows in file order; throws a user-facing TableImportError
 */
export function parseLabelCsv(input: string | Table): CaseLabel[] {
  const table = asTable(input);
  const cols = resolveColumns(table, LABEL_COLUMNS);
  return table.rows.map((cells, i) => {
    const rowNo = table.rowNumbers[i]!;
    const caseId = (cells[cols.caseId!] ?? '').trim();
    if (!caseId) throw new TableImportError(`Row ${rowNo}: the case ID is empty.`, rowNo);
    const row: CaseLabel = { caseId, label: coerceLabel(cells[cols.label!] ?? '', `Row ${rowNo}: `) };
    if (cols.score !== undefined) {
      const raw = cells[cols.score] ?? '';
      const score = parseNumberCell(raw, table.decimalComma);
      if (score !== undefined) {
        if (!Number.isFinite(score)) throw notANumber(rowNo, 'score', raw, table.decimalComma);
        row.score = score;
      }
    }
    const pid = cols.patientId === undefined ? '' : (cells[cols.patientId] ?? '').trim();
    if (pid) row.patientId = pid;
    return row;
  });
}

/** Read a label file chosen by the user: .json, .csv / .tsv / .txt or .xlsx. */
export async function parseLabelFile(name: string, bytes: Uint8Array): Promise<CaseLabel[]> {
  if (name.toLowerCase().endsWith('.json')) return parseLabelJson(new TextDecoder().decode(bytes));
  return parseLabelCsv(await readTableFile(name, bytes));
}

/**
 * Parse a JSON array of {caseId,label,score?} into CaseLabel rows with validation.
 * @param text JSON document containing an array of label objects
 * @returns parsed rows in array order; throws on non-array input or a bad row
 */
export function parseLabelJson(text: string): CaseLabel[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data)) throw new Error('Expected a JSON array of label rows');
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
    const row: CaseLabel = { caseId: caseIdRaw, label };
    const pid = rec['patientId'] ?? rec['patient_id'];
    if (typeof pid === 'string' && pid.trim() !== '') row.patientId = pid.trim();
    const scoreRaw = rec['score'];
    if (scoreRaw !== undefined && scoreRaw !== null) {
      if (typeof scoreRaw !== 'number' || !Number.isFinite(scoreRaw)) {
        throw new Error(`Row ${i} has invalid score`);
      }
      row.score = scoreRaw;
    }
    rows.push(row);
  }
  return rows;
}

/**
 * Split rows into parallel labels and scores arrays; score falls back to label.
 * @param rows parsed CaseLabel rows
 * @returns { labels, scores } preserving input order; scores use row.score ?? row.label
 */
export function toLabelsAndScores(rows: CaseLabel[]): { labels: number[]; scores: number[] } {
  const labels: number[] = [];
  const scores: number[] = [];
  for (const row of rows) {
    labels.push(row.label);
    scores.push(row.score ?? row.label);
  }
  return { labels, scores };
}
