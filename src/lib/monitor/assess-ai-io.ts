/**
 * Read and write monitoring records in the ACR Assess-AI layouts, as local
 * files only. Nothing here sends data anywhere.
 *
 * - AI Results CSV: the column list of the Ingest Specification v2.1,
 *   "Algorithm Results > CSV Submission > Schema", one row per result
 *   indicator, dates as YYYYMMDD.
 * - JSON: one object per record in the Appendix B "AI Results" shape, plus a
 *   "DICOM Index" object per exam with the series fields TAMIAS holds. The
 *   appendix's info, mapping and requirement wrappers are left out; each
 *   element carries its value, or null when unknown.
 *
 * Identifiers are never written raw: TAMIAS holds only local pseudonyms, and
 * an imported Assess-AI file must be pseudonymised first (the "Pseudonymise
 * IDs" option hashes the Patient Identifier, Accession Number and Physician ID
 * columns). The age in years is binned into the dashboard age groups on
 * import and never stored; Age is left empty on export. Report text is never
 * read or written.
 */

import { csvCell, parseCsvLines } from './csv';
import {
  DuplicateGuard,
  MONITOR_SCHEMA,
  MonitorParseError,
  ageBandFromYears,
  normaliseBinary,
  parseMonitorFile,
  parseMonitorRecord,
  type MonitorImportError,
  type MonitorImportResult,
  type MonitorRecord,
} from './schema';

/** AI Results CSV columns, in the order the ingest specification lists them. */
export const ASSESS_AI_RESULTS_COLUMNS = [
  'Patient Identifier',
  'Accession Number',
  'Study Date',
  'Result Indicator',
  'AI Result',
  'Manufacturer',
  'Model',
  'Software Version',
  'Platform',
  'Inference Date',
  'Age',
  'Sex',
  'Race',
  'Ethnicity',
  'Exam Name',
  'Modality',
  'Body Part Examined',
  'Contrast Indication',
] as const;

type ResultsColumn = (typeof ASSESS_AI_RESULTS_COLUMNS)[number];

/** Columns whose elements the data dictionary marks required. */
const REQUIRED: readonly ResultsColumn[] = [
  'Patient Identifier',
  'Accession Number',
  'Study Date',
  'Result Indicator',
  'AI Result',
  'Manufacturer',
  'Model',
  'Software Version',
  'Inference Date',
];

/** YYYYMMDD from an ISO date or date-time, using the date as written. */
function yyyymmdd(iso: string | undefined): string {
  return iso ? iso.slice(0, 10).replace(/-/g, '') : '';
}

function cells(r: MonitorRecord): Record<ResultsColumn, string> {
  const ai = r.aiResult;
  return {
    'Patient Identifier': r.acrId ?? '',
    'Accession Number': r.accessionNumber,
    'Study Date': yyyymmdd(r.examDate),
    'Result Indicator': ai.resultIndicator ?? '',
    'AI Result': ai.rawResult ?? ai.result,
    Manufacturer: ai.manufacturer ?? '',
    Model: ai.model,
    'Software Version': ai.swVersion,
    Platform: ai.platform ?? '',
    'Inference Date': yyyymmdd(ai.inferenceDate),
    Age: '',
    Sex: r.sex && r.sex !== 'U' ? r.sex : '',
    Race: r.race ?? '',
    Ethnicity: r.ethnicity ?? '',
    'Exam Name': r.examName ?? '',
    Modality: r.modalitiesInStudy ?? r.modality ?? '',
    'Body Part Examined': r.bodyPartExamined ?? '',
    'Contrast Indication': r.contrast ?? '',
  };
}

export interface AssessAiExport {
  text: string;
  rows: number;
  /** Required columns left empty, with how many rows lack them. */
  gaps: { column: ResultsColumn; missing: number }[];
}

/** Write records as an Assess-AI AI Results CSV. */
export function assessAiResultsCsv(records: readonly MonitorRecord[]): AssessAiExport {
  const lines = [ASSESS_AI_RESULTS_COLUMNS.join(',')];
  const missing = new Map<ResultsColumn, number>();
  for (const r of records) {
    const c = cells(r);
    for (const col of REQUIRED) if (c[col] === '') missing.set(col, (missing.get(col) ?? 0) + 1);
    lines.push(ASSESS_AI_RESULTS_COLUMNS.map((col) => csvCell(c[col])).join(','));
  }
  const gaps = REQUIRED.filter((col) => missing.has(col)).map((column) => ({ column, missing: missing.get(column)! }));
  return { text: lines.join('\n'), rows: records.length, gaps };
}

/** An Assess-AI data dictionary object (Appendix B shape, values only). */
export interface AssessAiObject {
  projectName: 'Assess AI Data Registry';
  projectElement: 'AI Result' | 'DICOM Index';
  organization: { facilityId: null; corporateID: null; connectNodeID: null };
  patient: Record<string, unknown>;
  exam: Record<string, unknown>;
  aiResult?: Record<string, unknown>;
  dicomSeriesIndex?: Record<string, unknown>[];
}

const orNull = <T>(v: T | undefined): T | null => (v === undefined ? null : v);

function header(r: MonitorRecord, element: AssessAiObject['projectElement']): AssessAiObject {
  return {
    projectName: 'Assess AI Data Registry',
    projectElement: element,
    organization: { facilityId: null, corporateID: null, connectNodeID: null },
    patient: {
      acrId: orNull(r.acrId),
      datavantId: [],
      age: null,
      sex: r.sex && r.sex !== 'U' ? r.sex : null,
      ethnicity: orNull(r.ethnicity),
      race: orNull(r.race),
    },
    exam: {
      accessionNumber: r.accessionNumber,
      name: orNull(r.examName),
      date: yyyymmdd(r.examDate),
      modalitiesInStudy: orNull(r.modalitiesInStudy ?? r.modality),
      bodyPartExamined: orNull(r.bodyPartExamined),
      contrast: orNull(r.contrast),
    },
  };
}

const SERIES_KEYS = ['modality', 'stationName', 'softwareVersion', 'manufacturer', 'modelName', 'sliceThickness', 'convolutionKernel'] as const;

/**
 * Records as Assess-AI objects: an "AI Result" object per record, then a
 * "DICOM Index" object per accession number that has scanner fields.
 */
export function assessAiJson(records: readonly MonitorRecord[]): AssessAiObject[] {
  const out: AssessAiObject[] = [];
  for (const r of records) {
    const ai = r.aiResult;
    out.push({
      ...header(r, 'AI Result'),
      aiResult: {
        result: ai.rawResult ?? ai.result,
        platform: orNull(ai.platform),
        manufacturer: orNull(ai.manufacturer),
        model: ai.model,
        swVersion: ai.swVersion,
        resultIndicator: orNull(ai.resultIndicator),
        inferenceDate: ai.inferenceDate ? yyyymmdd(ai.inferenceDate) : null,
      },
    });
  }
  const seen = new Set<string>();
  for (const r of records) {
    if (seen.has(r.accessionNumber) || !SERIES_KEYS.some((k) => r[k] !== undefined)) continue;
    seen.add(r.accessionNumber);
    const series: Record<string, unknown> = {};
    for (const k of SERIES_KEYS) series[k] = orNull(r[k]);
    out.push({ ...header(r, 'DICOM Index'), dicomSeriesIndex: [series] });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const norm = (s: string) => s.trim().toLowerCase();

/** True when the first row is an Assess-AI AI Results header. */
export function isAssessAiResultsCsv(text: string): boolean {
  const first = parseCsvLines(text)[0];
  if (!first) return false;
  const names = new Set(first.cells.map(norm));
  return ['patient identifier', 'accession number', 'result indicator'].every((c) => names.has(c));
}

/** Record path → the Assess-AI column it came from, for error messages. */
const PATH_COLUMN: readonly [string, ResultsColumn][] = [
  ['aiResult.resultIndicator', 'Result Indicator'],
  ['aiResult.inferenceDate', 'Inference Date'],
  ['aiResult.manufacturer', 'Manufacturer'],
  ['aiResult.rawResult', 'AI Result'],
  ['aiResult.swVersion', 'Software Version'],
  ['aiResult.platform', 'Platform'],
  ['aiResult.result', 'AI Result'],
  ['aiResult.model', 'Model'],
  ['accessionNumber', 'Accession Number'],
  ['modalitiesInStudy', 'Modality'],
  ['bodyPartExamined', 'Body Part Examined'],
  ['ethnicity', 'Ethnicity'],
  ['examName', 'Exam Name'],
  ['examDate', 'Study Date'],
  ['contrast', 'Contrast Indication'],
  ['modality', 'Modality'],
  ['ageBand', 'Age'],
  ['acrId', 'Patient Identifier'],
  ['race', 'Race'],
  ['sex', 'Sex'],
];

function columnMessage(e: unknown): string {
  if (!(e instanceof MonitorParseError)) return (e as Error).message;
  const col = PATH_COLUMN.find(([p]) => p === e.path)?.[1];
  return col ? `${col}: ${e.detail}` : e.message;
}

/** YYYYMMDD (or a longer HL7-style stamp) to an ISO date; anything else is left for the parser to check. */
function isoDate(v: string): string {
  return /^\d{8}(\d{4,6})?$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : v;
}

function ageBand(v: string): string {
  const n = Number(v);
  if (!/^\d+(\.\d+)?$/.test(v) || n > 125) {
    throw new MonitorParseError('ageBand', `must be an age in years from 0 to 125 (got "${v}")`);
  }
  return ageBandFromYears(n);
}

function rowToRecord(get: (c: ResultsColumn) => string): MonitorRecord {
  const raw = get('AI Result');
  const result = normaliseBinary(raw);
  const modalities = get('Modality');
  const obj: Record<string, unknown> = {
    schema: MONITOR_SCHEMA,
    accessionNumber: get('Accession Number'),
    acrId: get('Patient Identifier'),
    examDate: isoDate(get('Study Date')),
    examName: get('Exam Name'),
    modalitiesInStudy: modalities,
    modality: /^[A-Za-z]+$/.test(modalities) ? modalities : '',
    bodyPartExamined: get('Body Part Examined'),
    contrast: get('Contrast Indication'),
    sex: get('Sex'),
    race: get('Race'),
    ethnicity: get('Ethnicity'),
    aiResult: {
      model: get('Model'),
      swVersion: get('Software Version'),
      manufacturer: get('Manufacturer'),
      platform: get('Platform'),
      resultIndicator: get('Result Indicator'),
      result: result === 'positive' || result === 'negative' ? result : 'indeterminate',
      rawResult: raw,
      inferenceDate: isoDate(get('Inference Date')),
    },
  };
  const age = get('Age');
  if (age !== '') obj.ageBand = ageBand(age);
  return parseMonitorRecord(obj);
}

/**
 * Parse an Assess-AI AI Results CSV into monitoring records. Columns are
 * matched by name in any order, ignoring case; columns outside the layout
 * are ignored and never stored. Every required column must be present and
 * filled. Identifiers must already be pseudonymised.
 */
export function parseAssessAiResultsCsv(text: string): MonitorImportResult {
  const rows = parseCsvLines(text);
  if (rows.length <= 1) return { records: [], errors: [{ line: 1, message: 'file contains no records' }] };
  const head = rows[0]!;
  const index = new Map<ResultsColumn, number>();
  head.cells.forEach((c, i) => {
    const col = ASSESS_AI_RESULTS_COLUMNS.find((name) => norm(name) === norm(c));
    if (col && !index.has(col)) index.set(col, i);
  });
  const absent = REQUIRED.filter((c) => !index.has(c));
  if (absent.length > 0) {
    return {
      records: [],
      errors: [{ line: head.line, message: `missing required column${absent.length === 1 ? '' : 's'}: ${absent.join(', ')}` }],
    };
  }
  const records: MonitorRecord[] = [];
  const errors: MonitorImportError[] = [];
  const dup = new DuplicateGuard();
  for (const row of rows.slice(1)) {
    const get = (c: ResultsColumn) => {
      const i = index.get(c);
      return i === undefined ? '' : (row.cells[i] ?? '').trim();
    };
    const empty = REQUIRED.filter((c) => get(c) === '');
    if (empty.length > 0) {
      errors.push({ line: row.line, message: `missing required value${empty.length === 1 ? '' : 's'}: ${empty.join(', ')}` });
      continue;
    }
    try {
      const rec = rowToRecord(get);
      const d = dup.check(rec, row.line);
      if (d) errors.push({ line: row.line, message: d });
      else records.push(rec);
    } catch (e) {
      errors.push({ line: row.line, message: columnMessage(e) });
    }
  }
  return { records, errors };
}

/** Parse an import file: an Assess-AI AI Results CSV, or a TAMIAS CSV or NDJSON file. */
export function parseMonitorImport(fileName: string, text: string): MonitorImportResult {
  const lower = fileName.toLowerCase();
  const csvLike = lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt');
  if (csvLike && isAssessAiResultsCsv(text)) return parseAssessAiResultsCsv(text);
  return parseMonitorFile(fileName, text);
}
