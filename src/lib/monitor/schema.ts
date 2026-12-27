/**
 * Monitoring record — `tamias.monitor.v2`.
 *
 * One row per exam and AI result indicator on which a deployed imaging AI
 * produced an output. Field names follow the ACR Assess-AI data dictionary
 * (Ingest Specification v2.1, Appendix B "Data Dictionary Mappings"): the
 * Patient, Exam, AI Result and DICOM Series Index groups are flattened into
 * one record and keep their element keys (`accessionNumber`, `acrId`,
 * `bodyPartExamined`, `modelName`, `aiResult.swVersion`, ...). Fields that
 * Assess-AI does not define (the read label, adjudicated truth, score,
 * threshold, ordinal grades) are TAMIAS's own. `src/lib/monitor/assess-ai.ts`
 * maps every field to its Assess-AI element.
 *
 * The record carries no direct identifiers. `accessionNumber`, `acrId` and
 * `read.physicianId` must be local pseudonyms that look like hashes (see
 * {@link HASH_ID_RULE}); raw accession numbers, MRNs, physician IDs and DICOM
 * UIDs are rejected. Age is stored as a band, never in years. Report text is
 * never stored. The strict parser rejects unknown fields and any field whose
 * name looks like a direct identifier.
 *
 * Version 1 records (`tamias.monitor.v1`, TAMIAS's earlier field names) are
 * accepted and converted with {@link migrateMonitorRecord}.
 *
 * Pure module: no DOM, no network. `crypto.subtle` is used only to hash ids
 * locally with a per-profile salt ({@link pseudonymise}).
 */

import type { BenchmarkRecord } from '../benchmark/types';
import { csvCell, parseCsvLines } from './csv';

export const MONITOR_SCHEMA = 'tamias.monitor.v2' as const;
/** The earlier record format, still accepted on import and in saved data. */
const MONITOR_SCHEMA_V1 = 'tamias.monitor.v1' as const;

export type AiResult = 'positive' | 'negative' | 'indeterminate' | 'failed';
export type ReadResult = 'positive' | 'negative' | 'uncertain';
export type TruthResult = 'positive' | 'negative';
/** Where the radiologist read came from. */
export type ReadSource = 'report-rules' | 'report-llm' | 'manual' | 'unknown';
/** Where the adjudicated truth came from. */
export type TruthSource = 'adjudication' | 'pathology' | 'follow-up' | 'consensus' | 'other';
/** Assess-AI patient.sex is M, F or O; TAMIAS adds U for unknown. */
export type Sex = 'M' | 'F' | 'O' | 'U';
/** Assess-AI patient.race value set (data dictionary). */
export const RACES = [
  'American Indian',
  'Alaska Native',
  'Asian',
  'Black or African American',
  'Native Hawaiian or Pacific Islander',
  'White',
  'Not reported',
  'Unknown',
] as const;
export type Race = (typeof RACES)[number];
/** Assess-AI patient.ethnicity value set (data dictionary). */
export const ETHNICITIES = ['Not Hispanic or Latino', 'Hispanic or Latino', 'Not reported', 'Unknown'] as const;
export type Ethnicity = (typeof ETHNICITIES)[number];
export type Contrast = 'yes' | 'no';

/** Assess-AI `aiResult` group, plus TAMIAS's binarised result and score fields. */
export interface MonitorAi {
  /** aiResult.model: the algorithm's name, preferably the FDA-cleared name. */
  model: string;
  /** aiResult.swVersion: algorithm software version. */
  swVersion: string;
  /** aiResult.manufacturer: the algorithm's manufacturer (required by Assess-AI). */
  manufacturer?: string;
  /** aiResult.platform: the system hosting the algorithm, if not the manufacturer. */
  platform?: string;
  /** aiResult.resultIndicator: what the result is about, e.g. "ICH", "PE" or a RadElement id. */
  resultIndicator?: string;
  /** Binarised result at the operating threshold in force (TAMIAS). */
  result: AiResult;
  /** aiResult.result as the product reported it ("Present", "RDE421.0", "6.2x5.6mm"), when kept. */
  rawResult?: string;
  /** Raw score or probability, when the product exposes one. */
  score?: number;
  /** Operating threshold in force when the result was produced. */
  threshold?: number;
  /** Class label for multi-class outputs. */
  outputClass?: string;
  /** Ordinal grade (0, 1, 2, ...) for graded outputs; enables weighted kappa. */
  ordinal?: number;
  /**
   * Number of grades on the ordinal scale (grades are 0 .. ordinalLevels-1).
   * Declaring it keeps unobserved grades in the weighted-kappa table.
   */
  ordinalLevels?: number;
  /** aiResult.inferenceDate: when inference ran, ISO 8601. */
  inferenceDate?: string;
}

export interface MonitorRead {
  /** Whether the radiologist reported the finding. */
  result: ReadResult;
  source: ReadSource;
  /** radiologyReport.physicianId, pseudonymised locally like the accession number. */
  physicianId?: string;
  /** Version of the report-label extractor (rules or local LLM prompt). */
  extractorVersion?: string;
  /** When the label was obtained (for label-lag and delayed-label analysis). */
  labelDateTime?: string;
  ordinal?: number;
}

export interface MonitorTruth {
  result: TruthResult;
  source: TruthSource;
  labelDateTime?: string;
}

export interface MonitorRecord {
  schema: typeof MONITOR_SCHEMA;
  /** exam.accessionNumber, pseudonymised: a local hash, never the accession number itself. */
  accessionNumber: string;
  /** patient.acrId, pseudonymised locally (Assess-AI assigns it with the ACR Connect MPI service). */
  acrId?: string;
  /** exam.date: study date or date-time, ISO 8601. */
  examDate: string;
  /** Local site label (TAMIAS); Assess-AI's organization ids are set by ACR Connect. */
  site?: string;
  /** exam.name: study description, DICOM (0008,1030). */
  examName?: string;
  /** exam.modalitiesInStudy, DICOM (0008,0061). */
  modalitiesInStudy?: string;
  /** dicomSeriesIndex.modality, DICOM (0008,0060). */
  modality?: string;
  /** exam.bodyPartExamined, DICOM (0018,0015). */
  bodyPartExamined?: string;
  /** exam.contrast: whether contrast was given. */
  contrast?: Contrast;
  /** dicomSeriesIndex.manufacturer, DICOM (0008,0070). */
  manufacturer?: string;
  /** dicomSeriesIndex.modelName, DICOM (0008,1090). */
  modelName?: string;
  /** dicomSeriesIndex.stationName, DICOM (0008,1010). */
  stationName?: string;
  /** dicomSeriesIndex.softwareVersion, DICOM (0018,1020). */
  softwareVersion?: string;
  /** DICOM (0018,0060) KVP (TAMIAS; not in the Assess-AI dictionary). */
  kvp?: number;
  /** dicomSeriesIndex.sliceThickness in mm, DICOM (0018,0050). */
  sliceThickness?: number;
  /** dicomSeriesIndex.convolutionKernel, DICOM (0018,1210), multiple values joined with a backslash. */
  convolutionKernel?: string;
  /** Age band such as "40-49" or "70+"; never an exact age (Assess-AI patient.age is in years). */
  ageBand?: string;
  /** patient.sex. */
  sex?: Sex;
  /** patient.race. */
  race?: Race;
  /** patient.ethnicity. */
  ethnicity?: Ethnicity;
  aiResult: MonitorAi;
  read?: MonitorRead;
  /** Whether the AI output was visible to the reader before the read; absent = unknown. */
  aiShownToReader?: boolean;
  truth?: MonitorTruth;
}

/** Error thrown by {@link parseMonitorRecord}; `path` names the bad field and `detail` what is wrong. */
export class MonitorParseError extends Error {
  readonly path: string;
  readonly detail: string;
  constructor(path: string, detail: string, message = `${path}: ${detail}`) {
    super(message);
    this.name = 'MonitorParseError';
    this.path = path;
    this.detail = detail;
  }
}

/** Required fields that are absent, all of them at once (`paths` in schema order). */
class MonitorMissingFieldsError extends MonitorParseError {
  readonly paths: readonly string[];
  constructor(paths: readonly string[]) {
    super(paths[0]!, 'required', `missing required field${paths.length === 1 ? '' : 's'}: ${paths.join(', ')}`);
    this.paths = paths;
  }
}

function isBlank(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/**
 * Every required field the raw record lacks: the accession number and exam
 * date, the AI model, version and result, and the result and source of a read
 * or a truth label when one is given.
 */
function missingRequired(raw: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ['accessionNumber', 'examDate']) if (isBlank(raw[k])) out.push(k);
  const groups: [string, readonly string[], boolean][] = [
    ['aiResult', ['model', 'swVersion', 'result'], true],
    ['read', ['result', 'source'], false],
    ['truth', ['result', 'source'], false],
  ];
  for (const [key, fields, required] of groups) {
    const obj = raw[key];
    if (obj === undefined || obj === null) {
      if (required) out.push(...fields.map((f) => `${key}.${f}`));
      continue;
    }
    if (!isObject(obj)) continue; // reported as "must be an object"
    for (const f of fields) if (isBlank(obj[f])) out.push(`${key}.${f}`);
  }
  return out;
}

export interface MonitorImportError {
  /** 1-based line in the source file. */
  line: number;
  message: string;
}

export interface MonitorImportResult {
  records: MonitorRecord[];
  errors: MonitorImportError[];
}

const AI_RESULTS: readonly AiResult[] = ['positive', 'negative', 'indeterminate', 'failed'];
const READ_RESULTS: readonly ReadResult[] = ['positive', 'negative', 'uncertain'];
const TRUTH_RESULTS: readonly TruthResult[] = ['positive', 'negative'];
const READ_SOURCES: readonly ReadSource[] = ['report-rules', 'report-llm', 'manual', 'unknown'];
const TRUTH_SOURCES: readonly TruthSource[] = ['adjudication', 'pathology', 'follow-up', 'consensus', 'other'];
const SEXES: readonly Sex[] = ['M', 'F', 'O', 'U'];

const TOP_STRINGS = [
  'acrId',
  'site',
  'examName',
  'modalitiesInStudy',
  'modality',
  'bodyPartExamined',
  'manufacturer',
  'modelName',
  'stationName',
  'softwareVersion',
  'convolutionKernel',
] as const;
const TOP_KEYS = new Set<string>([
  'schema',
  'accessionNumber',
  'examDate',
  ...TOP_STRINGS,
  'contrast',
  'kvp',
  'sliceThickness',
  'ageBand',
  'sex',
  'race',
  'ethnicity',
  'aiResult',
  'read',
  'aiShownToReader',
  'truth',
]);
const AI_KEYS = new Set([
  'model',
  'swVersion',
  'manufacturer',
  'platform',
  'resultIndicator',
  'result',
  'rawResult',
  'score',
  'threshold',
  'outputClass',
  'ordinal',
  'ordinalLevels',
  'inferenceDate',
]);
const READ_KEYS = new Set(['result', 'source', 'physicianId', 'extractorVersion', 'labelDateTime', 'ordinal']);
const TRUTH_KEYS = new Set(['result', 'source', 'labelDateTime']);

/**
 * Field names (normalised: lower case, no separators) that would carry a
 * direct identifier, an exact age or report text. Rejected with a pointer to
 * the pseudonymised field to use instead.
 */
const IDENTIFIER_HINTS: Record<string, string> = {
  patientname: 'remove it; use acrId (pseudonymised) to link exams of one patient',
  patientid: 'use acrId (pseudonymised) instead',
  patientidentifier: 'use acrId (pseudonymised) instead',
  mrn: 'use acrId (pseudonymised) instead',
  name: 'remove it',
  accession: 'use accessionNumber (pseudonymised) instead',
  studyinstanceuid: 'use accessionNumber (pseudonymised) instead',
  seriesinstanceuid: 'use accessionNumber (pseudonymised) instead',
  sopinstanceuid: 'use accessionNumber (pseudonymised) instead',
  datavantid: 'not collected: privacy-preserving tokens are added by ACR Connect, not by TAMIAS',
  physician: 'use read.physicianId (pseudonymised) instead',
  physicianname: 'use read.physicianId (pseudonymised) instead',
  birthdate: 'use ageBand instead',
  dateofbirth: 'use ageBand instead',
  patientbirthdate: 'use ageBand instead',
  dob: 'use ageBand instead',
  age: 'use ageBand instead',
  ageyears: 'use ageBand instead',
  patientage: 'use ageBand instead',
  address: 'remove it',
  phone: 'remove it',
  email: 'remove it',
  ssn: 'remove it',
  deviceserialnumber: 'not collected: it identifies one device; stationName and modelName are enough to follow a scanner',
  reporttext: 'store the extracted label (read.result), not the report text',
};

function normKey(k: string): string {
  return k.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function identifierHint(key: string): string | undefined {
  return IDENTIFIER_HINTS[normKey(key)];
}

/**
 * Whether a field or column name would carry a direct identifier, an exact
 * age or report text, by the same list Monitor records are checked against.
 * The study import (#258) refuses such columns with it, so one rule set
 * covers every import.
 */
export function looksLikeIdentifierName(name: string): boolean {
  return identifierHint(name) !== undefined;
}

function describe(v: unknown): string {
  if (typeof v === 'string') return JSON.stringify(v);
  if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
  try {
    return JSON.stringify(v) ?? String(v);
  } catch {
    return String(v);
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function checkKeys(obj: Record<string, unknown>, allowed: Set<string>, prefix: string): void {
  for (const key of Object.keys(obj)) {
    if (allowed.has(key)) continue;
    const path = prefix + key;
    const hint = identifierHint(key);
    if (hint) {
      throw new MonitorParseError(path, `looks like a direct identifier and is not allowed in ${MONITOR_SCHEMA}; ${hint}`);
    }
    throw new MonitorParseError(path, `unknown field (allowed: ${[...allowed].join(', ')})`);
  }
}

function reqString(obj: Record<string, unknown>, key: string, path: string): string {
  const v = obj[key];
  if (v === undefined || v === null || v === '') throw new MonitorParseError(path, 'required');
  if (typeof v !== 'string') throw new MonitorParseError(path, `must be a string (got ${describe(v)})`);
  const t = v.trim();
  if (t.length === 0) throw new MonitorParseError(path, 'required');
  return t;
}

function optString(obj: Record<string, unknown>, key: string, path: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string') throw new MonitorParseError(path, `must be a string (got ${describe(v)})`);
  const t = v.trim();
  return t.length > 0 ? t : undefined;
}

function optNumber(obj: Record<string, unknown>, key: string, path: string, positive = false): number | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new MonitorParseError(path, `must be a finite number (got ${describe(v)})`);
  }
  if (positive && v <= 0) throw new MonitorParseError(path, `must be greater than 0 (got ${v})`);
  return v;
}

function optOrdinal(obj: Record<string, unknown>, key: string, path: string): number | undefined {
  const v = optNumber(obj, key, path);
  if (v !== undefined && (!Number.isInteger(v) || v < 0)) {
    throw new MonitorParseError(path, `must be a non-negative integer grade (got ${v})`);
  }
  return v;
}

function reqEnum<T extends string>(obj: Record<string, unknown>, key: string, path: string, allowed: readonly T[]): T {
  const v = obj[key];
  if (v === undefined || v === null || v === '') throw new MonitorParseError(path, 'required');
  if (typeof v !== 'string' || !(allowed as readonly string[]).includes(v)) {
    throw new MonitorParseError(path, `must be one of ${allowed.join(', ')} (got ${describe(v)})`);
  }
  return v as T;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const ISO_LOCAL_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/**
 * A date (read as UTC midnight) or a date-time with an explicit time zone. A
 * date-time without a zone is rejected: browsers read it as local time, so
 * the same file would bin into different periods on different machines.
 */
function checkIso(v: string, path: string): string {
  if (ISO_LOCAL_RE.test(v)) {
    throw new MonitorParseError(path, `date-time needs a time zone, for example 2024-03-05T10:15:00Z or 2024-03-05T10:15:00+01:00 (got ${describe(v)})`);
  }
  if (!(ISO_DATE_RE.test(v) || ISO_DATETIME_RE.test(v)) || Number.isNaN(Date.parse(v))) {
    throw new MonitorParseError(path, `must be an ISO 8601 date (read as UTC) or a date-time with a time zone, such as 2024-03-05 or 2024-03-05T10:15:00Z (got ${describe(v)})`);
  }
  return v;
}

function optIso(obj: Record<string, unknown>, key: string, path: string): string | undefined {
  const v = optString(obj, key, path);
  return v === undefined ? undefined : checkIso(v, path);
}

/**
 * What an `accessionNumber` or `acrId` must look like: 16-128 lowercase hex
 * characters, optionally after a short prefix such as `pt-` or `ex-`. Below 32
 * hex characters at least one must be a letter a-f, so an all-digit accession
 * number or MRN cannot pass as a hash. This is a heuristic guard against raw
 * identifiers, not proof that a value was hashed.
 */
const HASH_ID_RULE =
  '16-128 lowercase hex characters (at least one a-f when under 32), optionally prefixed like "pt-"';
const HASH_ID_RE = /^(?:[a-z][a-z0-9]{0,7}-)?([0-9a-f]{16,128})$/;
const DICOM_UID_RE = /^\d+(\.\d+){3,}$/;

function checkPseudonym(v: string, path: string): string {
  if (DICOM_UID_RE.test(v)) {
    throw new MonitorParseError(path, 'looks like a DICOM UID; store a local hash of it instead (use "Pseudonymise IDs" on import)');
  }
  const m = HASH_ID_RE.exec(v);
  const hex = m?.[1];
  if (!hex || (hex.length < 32 && !/[a-f]/.test(hex))) {
    throw new MonitorParseError(
      path,
      `must be a pseudonymised hash: ${HASH_ID_RULE} (got ${describe(v)}). Raw accession numbers and MRNs are not accepted; use "Pseudonymise IDs" on import to hash them with this profile's salt.`,
    );
  }
  return v;
}

/** Validate an age band: "40-64", "80+", "<18" or "unknown". */
function checkAgeBand(v: string, path: string): string {
  if (v === 'unknown') return v;
  if (/^\d{1,3}\+$/.test(v) || /^<\d{1,3}$/.test(v)) return v;
  const m = /^(\d{1,3})-(\d{1,3})$/.exec(v);
  if (!m) {
    throw new MonitorParseError(path, `must be a band such as "40-64", "80+", "<18" or "unknown" (got ${describe(v)})`);
  }
  const lo = Number(m[1]);
  const hi = Number(m[2]);
  if (hi - lo < 4) throw new MonitorParseError(path, `band must span at least 5 years (got ${describe(v)})`);
  return v;
}

function setIf<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
  if (value !== undefined) target[key] = value;
}

/** Match a value against a value set, ignoring case; returns the canonical spelling. */
function optValueSet<T extends string>(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  allowed: readonly T[],
  codes: Readonly<Record<string, T>> = {},
): T | undefined {
  const v = optString(obj, key, path);
  if (v === undefined) return undefined;
  const hit = allowed.find((a) => a.toLowerCase() === v.toLowerCase()) ?? codes[v.toUpperCase()];
  if (!hit) throw new MonitorParseError(path, `must be one of ${allowed.join(', ')} (got ${describe(v)})`);
  return hit;
}

/**
 * HL7 Race table 0005 codes that map to one Assess-AI race value. 1002-5
 * (American Indian or Alaska Native) is left out: the data dictionary lists
 * the two as separate values, so the code cannot be placed.
 */
const RACE_CODES: Readonly<Record<string, Race>> = {
  '2028-9': 'Asian',
  '2054-5': 'Black or African American',
  '2076-8': 'Native Hawaiian or Pacific Islander',
  '2106-3': 'White',
};
/** HL7 Ethnic Group table 0189 codes. */
const ETHNICITY_CODES: Readonly<Record<string, Ethnicity>> = {
  H: 'Hispanic or Latino',
  N: 'Not Hispanic or Latino',
  U: 'Unknown',
};

function parseAi(raw: unknown): MonitorAi {
  if (!isObject(raw)) throw new MonitorParseError('aiResult', raw === undefined ? 'required' : 'must be an object');
  checkKeys(raw, AI_KEYS, 'aiResult.');
  const ai: MonitorAi = {
    model: reqString(raw, 'model', 'aiResult.model'),
    swVersion: reqString(raw, 'swVersion', 'aiResult.swVersion'),
    result: reqEnum(raw, 'result', 'aiResult.result', AI_RESULTS),
  };
  setIf(ai, 'manufacturer', optString(raw, 'manufacturer', 'aiResult.manufacturer'));
  setIf(ai, 'platform', optString(raw, 'platform', 'aiResult.platform'));
  setIf(ai, 'resultIndicator', optString(raw, 'resultIndicator', 'aiResult.resultIndicator'));
  setIf(ai, 'rawResult', optString(raw, 'rawResult', 'aiResult.rawResult'));
  setIf(ai, 'score', optNumber(raw, 'score', 'aiResult.score'));
  setIf(ai, 'threshold', optNumber(raw, 'threshold', 'aiResult.threshold'));
  setIf(ai, 'outputClass', optString(raw, 'outputClass', 'aiResult.outputClass'));
  setIf(ai, 'ordinal', optOrdinal(raw, 'ordinal', 'aiResult.ordinal'));
  const levels = optNumber(raw, 'ordinalLevels', 'aiResult.ordinalLevels');
  if (levels !== undefined) {
    if (!Number.isInteger(levels) || levels < 2 || levels > 20) {
      throw new MonitorParseError('aiResult.ordinalLevels', `must be an integer from 2 to 20 (got ${levels})`);
    }
    ai.ordinalLevels = levels;
    checkGrade(ai.ordinal, levels, 'aiResult.ordinal');
  }
  setIf(ai, 'inferenceDate', optIso(raw, 'inferenceDate', 'aiResult.inferenceDate'));
  return ai;
}

function checkGrade(grade: number | undefined, levels: number | undefined, path: string): void {
  if (grade !== undefined && levels !== undefined && grade >= levels) {
    throw new MonitorParseError(path, `must be below aiResult.ordinalLevels (${levels}) (got ${grade})`);
  }
}

function parseRead(raw: unknown): MonitorRead | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) throw new MonitorParseError('read', 'must be an object');
  checkKeys(raw, READ_KEYS, 'read.');
  const read: MonitorRead = {
    result: reqEnum(raw, 'result', 'read.result', READ_RESULTS),
    source: reqEnum(raw, 'source', 'read.source', READ_SOURCES),
  };
  const physician = optString(raw, 'physicianId', 'read.physicianId');
  if (physician !== undefined) read.physicianId = checkPseudonym(physician, 'read.physicianId');
  setIf(read, 'extractorVersion', optString(raw, 'extractorVersion', 'read.extractorVersion'));
  setIf(read, 'labelDateTime', optIso(raw, 'labelDateTime', 'read.labelDateTime'));
  setIf(read, 'ordinal', optOrdinal(raw, 'ordinal', 'read.ordinal'));
  return read;
}

function parseTruth(raw: unknown): MonitorTruth | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObject(raw)) throw new MonitorParseError('truth', 'must be an object');
  checkKeys(raw, TRUTH_KEYS, 'truth.');
  const truth: MonitorTruth = {
    result: reqEnum(raw, 'result', 'truth.result', TRUTH_RESULTS),
    source: reqEnum(raw, 'source', 'truth.source', TRUTH_SOURCES),
  };
  setIf(truth, 'labelDateTime', optIso(raw, 'labelDateTime', 'truth.labelDateTime'));
  return truth;
}

/** v1 top-level field → v2 field. */
const V1_TOP: Readonly<Record<string, string>> = {
  examId: 'accessionNumber',
  patientKey: 'acrId',
  examDateTime: 'examDate',
  bodyPart: 'bodyPartExamined',
  scannerModel: 'modelName',
  sliceThicknessMm: 'sliceThickness',
  ai: 'aiResult',
};
/** v1 `ai` field → v2 `aiResult` field. */
const V1_AI: Readonly<Record<string, string>> = {
  modelId: 'model',
  modelVersion: 'swVersion',
  useCase: 'resultIndicator',
  resultDateTime: 'inferenceDate',
};

function renameKeys(obj: Record<string, unknown>, map: Readonly<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) out[map[k] ?? k] = v;
  return out;
}

/**
 * Convert a `tamias.monitor.v1` record to the v2 field names. Values are not
 * changed and nothing is validated here; anything that is not a v1 record
 * (v2 records included) is returned as it is, so running it twice is the same
 * as running it once.
 */
export function migrateMonitorRecord(raw: unknown): unknown {
  if (!isObject(raw) || raw.schema !== MONITOR_SCHEMA_V1) return raw;
  const out = renameKeys(raw, V1_TOP);
  out.schema = MONITOR_SCHEMA;
  if (isObject(out.aiResult)) out.aiResult = renameKeys(out.aiResult, V1_AI);
  return out;
}

/**
 * Strictly validate one record. Throws {@link MonitorParseError} naming the
 * first offending field; unknown and identifier-like fields are rejected.
 * Version 1 records are migrated first.
 */
export function parseMonitorRecord(input: unknown): MonitorRecord {
  const raw = migrateMonitorRecord(input);
  if (!isObject(raw)) throw new MonitorParseError('record', 'must be a JSON object');
  if (raw.schema !== MONITOR_SCHEMA) {
    throw new MonitorParseError(
      'schema',
      `expected "${MONITOR_SCHEMA}" (or "${MONITOR_SCHEMA_V1}") (got ${describe(raw.schema)})`,
    );
  }
  checkKeys(raw, TOP_KEYS, '');
  const missing = missingRequired(raw);
  if (missing.length > 0) throw new MonitorMissingFieldsError(missing);
  const rec: MonitorRecord = {
    schema: MONITOR_SCHEMA,
    accessionNumber: checkPseudonym(reqString(raw, 'accessionNumber', 'accessionNumber'), 'accessionNumber'),
    examDate: checkIso(reqString(raw, 'examDate', 'examDate'), 'examDate'),
    aiResult: { model: '', swVersion: '', result: 'failed' },
  };
  for (const key of TOP_STRINGS) setIf(rec, key, optString(raw, key, key));
  if (rec.acrId !== undefined) checkPseudonym(rec.acrId, 'acrId');
  const contrast = optString(raw, 'contrast', 'contrast');
  if (contrast !== undefined) rec.contrast = checkContrast(contrast, 'contrast');
  setIf(rec, 'kvp', optNumber(raw, 'kvp', 'kvp', true));
  setIf(rec, 'sliceThickness', optNumber(raw, 'sliceThickness', 'sliceThickness', true));
  const band = optString(raw, 'ageBand', 'ageBand');
  if (band !== undefined) rec.ageBand = checkAgeBand(band, 'ageBand');
  if (raw.sex !== undefined && raw.sex !== null && raw.sex !== '') rec.sex = reqEnum(raw, 'sex', 'sex', SEXES);
  setIf(rec, 'race', optValueSet(raw, 'race', 'race', RACES, RACE_CODES));
  setIf(rec, 'ethnicity', optValueSet(raw, 'ethnicity', 'ethnicity', ETHNICITIES, ETHNICITY_CODES));
  rec.aiResult = parseAi(raw.aiResult);
  setIf(rec, 'read', parseRead(raw.read));
  checkGrade(rec.read?.ordinal, rec.aiResult.ordinalLevels, 'read.ordinal');
  const shown = raw.aiShownToReader;
  if (shown !== undefined && shown !== null) {
    if (typeof shown !== 'boolean') {
      throw new MonitorParseError('aiShownToReader', `must be true or false, or omitted when unknown (got ${describe(shown)})`);
    }
    rec.aiShownToReader = shown;
  }
  setIf(rec, 'truth', parseTruth(raw.truth));
  return canonical(rec);
}

function checkContrast(v: string, path: string): Contrast {
  const t = v.trim().toLowerCase();
  if (t === 'yes' || t === 'y' || t === 'true') return 'yes';
  if (t === 'no' || t === 'n' || t === 'false') return 'no';
  throw new MonitorParseError(path, `must be yes or no (got ${describe(v)})`);
}

/** Copy the keys of `src` that are set, in the order given. */
function pick<T extends object>(src: T, keys: readonly (keyof T)[]): Partial<T> {
  const out: Partial<T> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out;
}

const AI_ORDER: readonly (keyof MonitorAi)[] = [
  'model',
  'swVersion',
  'manufacturer',
  'platform',
  'resultIndicator',
  'result',
  'rawResult',
  'score',
  'threshold',
  'outputClass',
  'ordinal',
  'ordinalLevels',
  'inferenceDate',
];
const READ_ORDER: readonly (keyof MonitorRead)[] = ['result', 'source', 'physicianId', 'extractorVersion', 'labelDateTime', 'ordinal'];
const RECORD_ORDER: readonly (keyof MonitorRecord)[] = [
  'schema',
  'accessionNumber',
  'acrId',
  'examDate',
  'site',
  'examName',
  'modalitiesInStudy',
  'modality',
  'bodyPartExamined',
  'contrast',
  'manufacturer',
  'modelName',
  'stationName',
  'softwareVersion',
  'kvp',
  'sliceThickness',
  'convolutionKernel',
  'ageBand',
  'sex',
  'race',
  'ethnicity',
  'aiResult',
  'read',
  'aiShownToReader',
  'truth',
];

/** Re-create the record with a fixed key order so exports are stable. */
function canonical(r: MonitorRecord): MonitorRecord {
  const out = pick(r, RECORD_ORDER) as MonitorRecord;
  out.aiResult = pick(r.aiResult, AI_ORDER) as MonitorAi;
  if (r.read) out.read = pick(r.read, READ_ORDER) as MonitorRead;
  return out;
}

const EMPTY_FILE: MonitorImportError = { line: 1, message: 'file contains no records' };

/**
 * Track duplicate rows across an import: one record per accession number,
 * AI model, version and result indicator (Assess-AI has one row per result
 * indicator when a model reports several findings for one exam).
 */
export class DuplicateGuard {
  private seen = new Map<string, number>();
  check(r: MonitorRecord, line: number): string | null {
    const ind = r.aiResult.resultIndicator ?? '';
    const key = `${r.accessionNumber}\u0000${r.aiResult.model}\u0000${r.aiResult.swVersion}\u0000${ind}`;
    const first = this.seen.get(key);
    if (first !== undefined) {
      const what = ind ? ` and result indicator "${ind}"` : '';
      return `duplicate accessionNumber "${r.accessionNumber}" for model ${r.aiResult.model}@${r.aiResult.swVersion}${what} (first seen on line ${first})`;
    }
    this.seen.set(key, line);
    return null;
  }
}

/** Parse NDJSON (one record per line). Blank lines are skipped. */
export function parseMonitorNdjson(text: string): MonitorImportResult {
  const records: MonitorRecord[] = [];
  const errors: MonitorImportError[] = [];
  const dup = new DuplicateGuard();
  const lines = text.split(/\r\n|\r|\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (line.length === 0) continue;
    let obj: unknown;
    try {
      obj = JSON.parse(line);
    } catch {
      errors.push({ line: i + 1, message: 'not valid JSON' });
      continue;
    }
    try {
      const rec = parseMonitorRecord(obj);
      const d = dup.check(rec, i + 1);
      if (d) errors.push({ line: i + 1, message: d });
      else records.push(rec);
    } catch (e) {
      errors.push({ line: i + 1, message: (e as Error).message });
    }
  }
  if (records.length === 0 && errors.length === 0) errors.push(EMPTY_FILE);
  return { records, errors };
}

/** Serialise records to NDJSON. */
export function monitorRecordsToNdjson(records: MonitorRecord[]): string {
  return records.map((r) => JSON.stringify(r)).join('\n');
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

type ColKind = 'string' | 'number' | 'bool' | 'binary-ai' | 'binary-read' | 'binary-truth' | 'int';

interface ColumnSpec {
  column: string;
  path: readonly string[];
  kind: ColKind;
}

const COLUMNS: readonly ColumnSpec[] = [
  { column: 'accession_number', path: ['accessionNumber'], kind: 'string' },
  { column: 'acr_id', path: ['acrId'], kind: 'string' },
  { column: 'exam_date', path: ['examDate'], kind: 'string' },
  { column: 'site', path: ['site'], kind: 'string' },
  { column: 'exam_name', path: ['examName'], kind: 'string' },
  { column: 'modalities_in_study', path: ['modalitiesInStudy'], kind: 'string' },
  { column: 'modality', path: ['modality'], kind: 'string' },
  { column: 'body_part_examined', path: ['bodyPartExamined'], kind: 'string' },
  { column: 'contrast', path: ['contrast'], kind: 'string' },
  { column: 'manufacturer', path: ['manufacturer'], kind: 'string' },
  { column: 'model_name', path: ['modelName'], kind: 'string' },
  { column: 'station_name', path: ['stationName'], kind: 'string' },
  { column: 'software_version', path: ['softwareVersion'], kind: 'string' },
  { column: 'kvp', path: ['kvp'], kind: 'number' },
  { column: 'slice_thickness', path: ['sliceThickness'], kind: 'number' },
  { column: 'convolution_kernel', path: ['convolutionKernel'], kind: 'string' },
  { column: 'age_band', path: ['ageBand'], kind: 'string' },
  { column: 'sex', path: ['sex'], kind: 'string' },
  { column: 'race', path: ['race'], kind: 'string' },
  { column: 'ethnicity', path: ['ethnicity'], kind: 'string' },
  { column: 'ai_model', path: ['aiResult', 'model'], kind: 'string' },
  { column: 'ai_sw_version', path: ['aiResult', 'swVersion'], kind: 'string' },
  { column: 'ai_manufacturer', path: ['aiResult', 'manufacturer'], kind: 'string' },
  { column: 'ai_platform', path: ['aiResult', 'platform'], kind: 'string' },
  { column: 'ai_result_indicator', path: ['aiResult', 'resultIndicator'], kind: 'string' },
  { column: 'ai_result', path: ['aiResult', 'result'], kind: 'binary-ai' },
  { column: 'ai_raw_result', path: ['aiResult', 'rawResult'], kind: 'string' },
  { column: 'ai_score', path: ['aiResult', 'score'], kind: 'number' },
  { column: 'ai_threshold', path: ['aiResult', 'threshold'], kind: 'number' },
  { column: 'ai_class', path: ['aiResult', 'outputClass'], kind: 'string' },
  { column: 'ai_ordinal', path: ['aiResult', 'ordinal'], kind: 'int' },
  { column: 'ai_ordinal_levels', path: ['aiResult', 'ordinalLevels'], kind: 'int' },
  { column: 'ai_inference_date', path: ['aiResult', 'inferenceDate'], kind: 'string' },
  { column: 'ai_shown_to_reader', path: ['aiShownToReader'], kind: 'bool' },
  { column: 'read_result', path: ['read', 'result'], kind: 'binary-read' },
  { column: 'read_source', path: ['read', 'source'], kind: 'string' },
  { column: 'read_physician_id', path: ['read', 'physicianId'], kind: 'string' },
  { column: 'read_extractor_version', path: ['read', 'extractorVersion'], kind: 'string' },
  { column: 'read_label_datetime', path: ['read', 'labelDateTime'], kind: 'string' },
  { column: 'read_ordinal', path: ['read', 'ordinal'], kind: 'int' },
  { column: 'truth_result', path: ['truth', 'result'], kind: 'binary-truth' },
  { column: 'truth_source', path: ['truth', 'source'], kind: 'string' },
  { column: 'truth_label_datetime', path: ['truth', 'labelDateTime'], kind: 'string' },
];

/** Version 1 CSV column names, still read on import. */
const V1_COLUMNS: Readonly<Record<string, string>> = {
  exam_id: 'accession_number',
  patient_key: 'acr_id',
  exam_datetime: 'exam_date',
  body_part: 'body_part_examined',
  scanner_model: 'model_name',
  slice_thickness_mm: 'slice_thickness',
  ai_model_id: 'ai_model',
  ai_model_version: 'ai_sw_version',
  use_case: 'ai_result_indicator',
  ai_result_datetime: 'ai_inference_date',
};

/** The v2 column for a header cell, accepting v1 names. */
function columnName(header: string): string {
  const name = header.trim().toLowerCase();
  return V1_COLUMNS[name] ?? name;
}

/** Every column `tamias.monitor.v2` CSV accepts, in export order. */
export const MONITOR_CSV_COLUMNS: readonly string[] = COLUMNS.map((c) => c.column);

const POSITIVE_WORDS = new Set(['positive', 'pos', '1', 'true', 'yes', 'y', 'present', 'detected']);
const NEGATIVE_WORDS = new Set(['negative', 'neg', '0', 'false', 'no', 'n', 'absent', 'not detected']);

/**
 * Map common spellings of a binary finding to positive/negative. Returns the
 * trimmed input unchanged when it is not a recognised synonym (the strict
 * parser then rejects or accepts it as an enum value).
 */
export function normaliseBinary(raw: string): string {
  const t = raw.trim().toLowerCase();
  if (POSITIVE_WORDS.has(t)) return 'positive';
  if (NEGATIVE_WORDS.has(t)) return 'negative';
  return t;
}

const NUMERIC_RE = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

function cellValue(spec: ColumnSpec, cell: string): unknown {
  const t = cell.trim();
  if (t.length === 0) return undefined;
  switch (spec.kind) {
    case 'string':
      return t;
    case 'number':
    case 'int':
      if (!NUMERIC_RE.test(t)) throw new MonitorParseError(spec.path.join('.'), `must be a finite number (got ${describe(t)})`);
      return Number(t);
    case 'bool': {
      const b = normaliseBinary(t);
      if (b === 'positive') return true;
      if (b === 'negative') return false;
      if (t.toLowerCase() === 'unknown') return undefined;
      throw new MonitorParseError(spec.path.join('.'), `must be true or false, or blank when unknown (got ${describe(t)})`);
    }
    default:
      return normaliseBinary(t);
  }
}

function setPath(obj: Record<string, unknown>, path: readonly string[], value: unknown): void {
  if (path.length === 1) {
    obj[path[0]!] = value;
    return;
  }
  const head = path[0]!;
  const child = (obj[head] as Record<string, unknown> | undefined) ?? {};
  obj[head] = child;
  setPath(child, path.slice(1), value);
}

/** The CSV column for a record path ("ai.swVersion" → "ai_sw_version"). */
function columnOfPath(path: string): string | undefined {
  return COLUMNS.find((c) => c.path.join('.') === path)?.column;
}

/** Record paths inside a message, rewritten as CSV column names. */
function pathsToColumns(text: string): string {
  return text.replace(/\b(aiResult|read|truth)\.[A-Za-z]+\b/g, (p) => columnOfPath(p) ?? p);
}

/** A row error worded with the CSV's own column names. */
function csvRowMessage(e: unknown): string {
  if (e instanceof MonitorMissingFieldsError) {
    const cols = e.paths.map((p) => columnOfPath(p) ?? p);
    return `missing required value${cols.length === 1 ? '' : 's'}: ${cols.join(', ')}`;
  }
  if (e instanceof MonitorParseError) {
    const col = columnOfPath(e.path);
    return col ? `${col}: ${pathsToColumns(e.detail)}` : pathsToColumns(e.message);
  }
  return (e as Error).message;
}

const REQUIRED_COLUMNS = ['accession_number', 'exam_date', 'ai_model', 'ai_sw_version', 'ai_result'];

/**
 * Required columns the header lacks: the exam and AI columns always, and the
 * result and source of a read (or truth) when any read_ (truth_) column is present.
 */
function missingColumns(present: ReadonlySet<string>): string[] {
  const need = new Set(REQUIRED_COLUMNS);
  for (const group of ['read', 'truth']) {
    if ([...present].some((c) => c.startsWith(`${group}_`))) {
      need.add(`${group}_result`);
      need.add(`${group}_source`);
    }
  }
  return MONITOR_CSV_COLUMNS.filter((c) => need.has(c) && !present.has(c));
}

function headerError(column: string): string {
  const hint = identifierHint(column);
  if (hint) return `column "${column}" looks like a direct identifier and is not allowed in ${MONITOR_SCHEMA}; ${hint}`;
  return `column "${column}" is not part of ${MONITOR_SCHEMA} (allowed: ${MONITOR_CSV_COLUMNS.join(', ')})`;
}

/**
 * Parse CSV/TSV with a header row of {@link MONITOR_CSV_COLUMNS} names (any
 * subset, any order, case-insensitive). Unknown or identifier-like columns
 * fail the whole file; bad rows are reported by file line.
 */
export function parseMonitorCsv(text: string): MonitorImportResult {
  const rows = parseCsvLines(text);
  if (rows.length <= 1) return { records: [], errors: [EMPTY_FILE] };
  const header = rows[0]!;
  const specs: ColumnSpec[] = [];
  const errors: MonitorImportError[] = [];
  for (const raw of header.cells) {
    const name = columnName(raw);
    const spec = COLUMNS.find((c) => c.column === name);
    if (!spec) errors.push({ line: header.line, message: headerError(raw.trim()) });
    else specs.push(spec);
  }
  const absent = missingColumns(new Set(specs.map((s) => s.column)));
  if (absent.length > 0) {
    errors.push({
      line: header.line,
      message: `missing required column${absent.length === 1 ? '' : 's'}: ${absent.join(', ')}`,
    });
  }
  if (errors.length > 0) return { records: [], errors };

  const records: MonitorRecord[] = [];
  const dup = new DuplicateGuard();
  for (const row of rows.slice(1)) {
    try {
      if (row.cells.length > specs.length) {
        throw new MonitorParseError('row', `has ${row.cells.length} cells but the header has ${specs.length} columns`);
      }
      const obj: Record<string, unknown> = { schema: MONITOR_SCHEMA };
      specs.forEach((spec, i) => {
        const v = cellValue(spec, row.cells[i] ?? '');
        if (v !== undefined) setPath(obj, spec.path, v);
      });
      const rec = parseMonitorRecord(obj);
      const d = dup.check(rec, row.line);
      if (d) errors.push({ line: row.line, message: d });
      else records.push(rec);
    } catch (e) {
      errors.push({ line: row.line, message: csvRowMessage(e) });
    }
  }
  return { records, errors };
}

function getPath(obj: unknown, path: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const p of path) {
    if (!isObject(cur)) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** Serialise records to CSV with every column in {@link MONITOR_CSV_COLUMNS}. */
export function monitorRecordsToCsv(records: MonitorRecord[]): string {
  const lines = [MONITOR_CSV_COLUMNS.join(',')];
  for (const r of records) {
    lines.push(
      COLUMNS.map((c) => {
        const v = getPath(r, c.path);
        return v === undefined ? '' : csvCell(String(v));
      }).join(','),
    );
  }
  return lines.join('\n');
}

/** Choose the parser from the file extension. */
export function parseMonitorFile(fileName: string, text: string): MonitorImportResult {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) return parseMonitorCsv(text);
  if (lower.endsWith('.ndjson') || lower.endsWith('.jsonl') || lower.endsWith('.json')) return parseMonitorNdjson(text);
  return {
    records: [],
    errors: [{ line: 1, message: `unsupported file type "${fileName}"; use .csv, .tsv, .ndjson, .jsonl` }],
  };
}

// ---------------------------------------------------------------------------
// Mappers
// ---------------------------------------------------------------------------

/**
 * The age groups of the Assess-AI National Registry dashboard (Report User
 * Guide v1.0): <18, 18-29, then ten-year bands to 70+.
 */
const DEFAULT_AGE_BANDS: readonly [number, number, string][] = [
  [0, 17, '<18'],
  [18, 29, '18-29'],
  [30, 39, '30-39'],
  [40, 49, '40-49'],
  [50, 59, '50-59'],
  [60, 69, '60-69'],
];

/** Bucket an age in years into the Assess-AI dashboard bands (completed years). */
export function ageBandFromYears(years: number | undefined): string {
  if (years === undefined || !Number.isFinite(years) || years < 0) return 'unknown';
  const whole = Math.floor(years);
  for (const [lo, hi, label] of DEFAULT_AGE_BANDS) {
    if (whole >= lo && whole <= hi) return label;
  }
  return '70+';
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Shortest salt {@link pseudonymise} accepts. */
const MIN_SALT_LENGTH = 16;

/**
 * Hash a local identifier into a pseudonym: SHA-256 of salt + id, first 32
 * hex characters (128 bits). The salt is mandatory: an unsalted hash of an
 * accession number can be reversed by hashing candidate numbers. Use the
 * profile's salt (`profileSalt` in workspace/profiles), which never leaves
 * this device, so the same exam maps to the same pseudonym across imports.
 */
export async function pseudonymise(id: string, salt: string): Promise<string> {
  if (typeof salt !== 'string' || salt.length < MIN_SALT_LENGTH) {
    throw new Error(`pseudonymise needs a salt of at least ${MIN_SALT_LENGTH} characters`);
  }
  return (await sha256Hex(salt + id)).slice(0, 32);
}

/**
 * Identifier columns, in TAMIAS CSV (v2 and v1 names) and in the Assess-AI
 * AI Results and Radiology Report CSV layouts.
 */
const ID_COLUMNS = new Set([
  'accession_number',
  'acr_id',
  'read_physician_id',
  'patient identifier',
  'accession number',
  'physician id',
]);
const ID_FIELDS = ['accessionNumber', 'acrId', 'examId', 'patientKey'] as const;

/**
 * Replace every identifier in an import file with its salted hash, before
 * validation. CSV/TSV: the accession number, patient (ACR ID) and physician
 * ID columns, under TAMIAS or Assess-AI names. NDJSON: `accessionNumber`,
 * `acrId` and `read.physicianId` (and the v1 `examId` and `patientKey`). Lines that are not JSON are
 * left as they are, for the parser to report. Returns the rewritten text and
 * the number of values hashed. Every value is hashed, including ones that
 * already look like hashes, so mixing hashed and raw files gives different
 * pseudonyms.
 */
export async function pseudonymiseIdColumns(
  fileName: string,
  text: string,
  salt: string,
): Promise<{ text: string; hashed: number }> {
  let hashed = 0;
  const hash = async (v: string): Promise<string> => {
    hashed++;
    return pseudonymise(v.trim(), salt);
  };
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
    const rows = parseCsvLines(text);
    if (rows.length === 0) return { text, hashed };
    const idCols = rows[0]!.cells.map((c) => ID_COLUMNS.has(columnName(c)));
    const out: string[] = [rows[0]!.cells.map(csvCell).join(',')];
    for (const row of rows.slice(1)) {
      const cells: string[] = [];
      for (let i = 0; i < row.cells.length; i++) {
        const cell = row.cells[i]!;
        cells.push(csvCell(idCols[i] && cell.trim() !== '' ? await hash(cell) : cell));
      }
      out.push(cells.join(','));
    }
    return { text: out.join('\n'), hashed };
  }
  const lines = text.split(/\r\n|\r|\n/);
  const out: string[] = [];
  for (const line of lines) {
    let obj: unknown;
    try {
      obj = line.trim() === '' ? undefined : JSON.parse(line);
    } catch {
      obj = undefined;
    }
    if (!isObject(obj)) {
      out.push(line);
      continue;
    }
    for (const f of ID_FIELDS) {
      const v = obj[f];
      if (typeof v === 'string' && v.trim() !== '') obj[f] = await hash(v);
    }
    const read = obj.read;
    if (isObject(read) && typeof read.physicianId === 'string' && read.physicianId.trim() !== '') {
      read.physicianId = await hash(read.physicianId);
    }
    out.push(JSON.stringify(obj));
  }
  return { text: out.join('\n'), hashed };
}

export interface BenchmarkMapResult {
  records: MonitorRecord[];
  skipped: { id: string; reason: string }[];
}

/**
 * Build monitoring records from local benchmark runs that carry an AI result
 * (`case.aiResult`) and optionally a reference result. The case id is hashed;
 * the exam date comes from the DICOM study date when known, otherwise from
 * the run time. Records whose results are not binary are skipped with a reason.
 */
export async function benchmarkToMonitorRecords(
  records: BenchmarkRecord[],
  opts: { salt: string; site?: string },
): Promise<BenchmarkMapResult> {
  const out: MonitorRecord[] = [];
  const skipped: { id: string; reason: string }[] = [];
  for (const r of records) {
    const aiRaw = r.case.aiResult;
    if (aiRaw === undefined || aiRaw.trim() === '') {
      skipped.push({ id: r.id, reason: 'no AI result on the record' });
      continue;
    }
    const ai = normaliseBinary(aiRaw);
    if (!(AI_RESULTS as readonly string[]).includes(ai)) {
      skipped.push({ id: r.id, reason: `AI result "${aiRaw}" is not positive/negative` });
      continue;
    }
    const meta = r.case.meta;
    const studyDate = meta?.studyDate;
    const examDate =
      studyDate && /^\d{8}$/.test(studyDate)
        ? `${studyDate.slice(0, 4)}-${studyDate.slice(4, 6)}-${studyDate.slice(6, 8)}`
        : r.createdAt;
    const rec: MonitorRecord = {
      schema: MONITOR_SCHEMA,
      accessionNumber: await pseudonymise(r.case.caseId, opts.salt),
      examDate,
      aiResult: {
        model: r.model.name,
        swVersion: r.model.version,
        ...(r.case.resultIndicator ? { resultIndicator: r.case.resultIndicator } : {}),
        result: ai as AiResult,
      },
    };
    if (opts.site) rec.site = opts.site;
    if (meta) {
      setIf(rec, 'modality', meta.modality);
      setIf(rec, 'bodyPartExamined', meta.bodyPart);
      setIf(rec, 'manufacturer', meta.manufacturer);
      setIf(rec, 'modelName', meta.modelName);
      setIf(rec, 'stationName', meta.stationName);
      setIf(rec, 'softwareVersion', meta.softwareVersion);
      if (meta.sliceThicknessMm !== undefined && meta.sliceThicknessMm > 0) rec.sliceThickness = meta.sliceThicknessMm;
      setIf(rec, 'sex', meta.sex);
      if (meta.ageYears !== undefined) rec.ageBand = ageBandFromYears(meta.ageYears);
    }
    const refRaw = r.case.referenceResult;
    if (refRaw !== undefined && refRaw.trim() !== '') {
      const ref = normaliseBinary(refRaw);
      if ((READ_RESULTS as readonly string[]).includes(ref)) {
        rec.read = { result: ref as ReadResult, source: 'unknown' };
      }
    }
    out.push(canonical(rec));
  }
  return { records: out, skipped };
}
