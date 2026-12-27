/**
 * Study import for a locked-plan product evaluation (#258, slice D1): the
 * department's case list, its reference labels and the outputs of one or
 * more products, read from CSV, TSV or Excel (.xlsx) files on this device.
 *
 * What it does, in order:
 * 1. Reads each file with the shared table reader (stats/table-import, the
 *    same one Import results uses, including its .xlsx reader).
 * 2. Hashes each file twice ({@link StudyFileHash}): the SHA-256 of its raw
 *    bytes, which anyone can check with `sha256sum`, and the SHA-256 of its
 *    content in a documented canonical form ({@link tableContent}), which
 *    does not change with row order, line endings, a byte-order mark,
 *    Unicode normal form or number spelling. Both feed the plan's data
 *    fingerprint (slice P1) through {@link studyDataFiles}.
 * 3. Refuses columns whose name or values look like a direct identifier,
 *    a birth date or free text, by the rules Monitor records use
 *    (monitor/schema.ts) and the shared identifier scan (scanIdentifierText).
 *    Exam and patient ids are scanned too: a hit is a warning, because they
 *    are replaced by pseudonyms next.
 * 4. Replaces exam and patient ids by salted HMAC pseudonyms under the
 *    profile's salt (`pseudonym` in benchmark/export-privacy), so the raw ids
 *    are never kept.
 * 5. Joins the files ({@link joinStudy}) and reports which exams every
 *    product has, which have no output (counted, never dropped), which ids
 *    were refused as duplicates and which are not in the case list.
 *
 * Before a plan is locked only data-integrity counts may be shown (#258,
 * strict review T2): the report holds row and exam counts and the reference's
 * positive and negative counts, and no product score, call or box count.
 *
 * Messages name files by their role and rows by number, never by an id or a
 * file name. Pure apart from Web Crypto; no network.
 */

import { pseudonym } from '../benchmark/export-privacy';
import { scanIdentifierText, type PhiKind } from '../benchmark/network-log';
import type { Finding, ImageRef } from '../geometry/types';
import { looksLikeIdentifierName } from '../monitor/schema';
import { byCodePoint, canonicalV2 } from '../plan/canonical';
import { normalizeHeader, parseDelimited, readTableFile, type Table } from '../stats/table-import';
import type { EvalUnit } from './eval-unit';

// ------------------------------------------------------------------ hashing

/** What a file is to the study. */
export type StudyFileRole = 'cases' | 'reference' | 'output' | 'reference-boxes' | 'output-boxes';

/**
 * The two hashes of one imported file. P1 builds the data fingerprint from
 * these: `dataSha256 = SHA-256(canonicalV2({files: studyDataFiles(study)}))`.
 */
export interface StudyFileHash {
  role: StudyFileRole;
  /** The product an output file belongs to; absent for cases and reference. */
  product?: string;
  /** Byte size of the file. */
  size: number;
  /** SHA-256 of the file's bytes, lower-case hex. */
  bytesSha256: string;
  /** SHA-256 of the UTF-8 bytes of the content's canonicalV2 form, lower-case hex. */
  contentSha256: string;
}

/** Lower-case hex SHA-256 of bytes. */
async function sha256Bytes(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** Lower-case hex SHA-256 of the canonicalV2 form of a value. */
export function contentSha256(content: unknown): Promise<string> {
  return sha256Bytes(new TextEncoder().encode(canonicalV2(content)));
}

const MISSING = new Set(['', 'na', 'n/a', 'nan', 'null', 'none', '-', '—']);
/** A decimal number, with no leading zero before another digit ("0012" stays text: it is an id). */
const NUMBER = /^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$|^[+-]?\.\d+(?:[eE][+-]?\d+)?$/;
const DECIMAL_COMMA = /^[+-]?(?:0|[1-9]\d*),\d+$/;

/**
 * One cell in the canonical content form: trimmed; empty or "NA"-style is
 * null; a decimal number is a number (so "0.10", "0.1" and "1e-1" are one
 * value; a decimal comma counts when the file is separated by ; or TAB); any
 * other text is a string, NFC-normalised by canonicalV2. A whole number with
 * a leading zero ("0012") stays text, because it is usually an id.
 */
function contentCell(cell: string | undefined, decimalComma: boolean): string | number | null {
  const t = (cell ?? '').trim();
  if (MISSING.has(t.toLowerCase())) return null;
  if (NUMBER.test(t)) {
    const n = Number(t);
    if (Number.isFinite(n)) return n;
  }
  if (decimalComma && DECIMAL_COMMA.test(t)) return Number(t.replace(',', '.'));
  return t;
}

/** Header names as content keys: trimmed and NFC; an empty one is "(column N)". */
function contentKeys(header: readonly string[]): string[] {
  const keys = header.map((h, i) => (h.trim() === '' ? `(column ${i + 1})` : h.trim().normalize('NFC')));
  const seen = new Set<string>();
  keys.forEach((k, i) => {
    if (seen.has(k)) throw new StudyImportError(`Columns ${keys.indexOf(k) + 1} and ${i + 1} have the same name. Rename one and import again.`);
    seen.add(k);
  });
  return keys;
}

/**
 * The canonical content of a table: `{schema: 'tamias.table-content.v1',
 * rows}`, where each data row is an object from header name to cell value
 * ({@link contentCell}) and the rows are sorted by their canonicalV2 text,
 * by Unicode code point. Cells beyond the header are kept under
 * "(column N)". Hashed with {@link contentSha256}; recomputable outside
 * TAMIAS with any JSON library that sorts keys by code point.
 */
export function tableContent(table: Table): { schema: 'tamias.table-content.v1'; rows: Record<string, string | number | null>[] } {
  const width = table.rows.reduce((w, r) => Math.max(w, r.length), table.header.length);
  const header = [...table.header, ...Array.from({ length: width - table.header.length }, () => '')];
  const keys = contentKeys(header);
  const rows = table.rows.map((r) => Object.fromEntries(keys.map((k, i) => [k, contentCell(r[i], table.decimalComma)])));
  const text = rows.map((r) => ({ r, s: canonicalV2(r) }));
  text.sort((a, b) => byCodePoint(a.s, b.s));
  return { schema: 'tamias.table-content.v1', rows: text.map((x) => x.r) };
}

// ------------------------------------------------------------------ errors and scan

/** A user-facing import problem; the message names no id and no file name. */
class StudyImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudyImportError';
  }
}

/** Why a column was not imported. */
export type RefusedReason = 'identifier-name' | 'identifier-values' | 'free-text' | 'unique-values';

export interface RefusedColumn {
  /** 1-based column number. */
  column: number;
  /** The header as written. Shown on screen only; never stored or exported. */
  header: string;
  reason: RefusedReason;
  /** For `identifier-values`: what the values look like. */
  kind?: PhiKind;
}

/** A warning on an id column: its values look like an identifier, so check they are pseudonyms. */
export interface IdWarning {
  column: 'exam' | 'patient';
  kind: PhiKind;
  /** How many values matched. */
  count: number;
}

/** Column names that carry free text or a person, beyond Monitor's list. Normalised (lower case, no separators). */
const FREE_TEXT_NAMES = new Set([
  'firstname',
  'lastname',
  'surname',
  'givenname',
  'familyname',
  'fullname',
  'nhsnumber',
  'nhsno',
  'insurancenumber',
  'postcode',
  'zipcode',
  'zip',
  'report',
  'reporttext',
  'impression',
  'findings',
  'notes',
  'note',
  'comment',
  'comments',
  'remarks',
  'history',
  'clinicalhistory',
  'referrer',
  'referringphysician',
  'radiologist',
  'reader',
  'birthday',
]);

function identifierName(header: string): boolean {
  return looksLikeIdentifierName(header) || FREE_TEXT_NAMES.has(header.toLowerCase().replace(/[^a-z0-9]/g, ''));
}

/** Longest value accepted in a stratum column; longer reads as free text. */
const MAX_CODE_LENGTH = 40;
/** Words in a value from which it reads as free text. */
const MAX_CODE_WORDS = 4;

/**
 * Check one stratum column's values. Returns why it is refused, or null.
 * Coded values only: no value longer than 40 characters or of 5 words or
 * more (free text), nothing the identifier scan flags (dates, record
 * numbers, names, phone numbers, e-mail), and not a value per exam (more
 * than 20 distinct values, and more distinct values than half the rows).
 */
function checkStratumValues(values: readonly string[]): { reason: RefusedReason; kind?: PhiKind } | null {
  const present = values.map((v) => v.trim()).filter((v) => !MISSING.has(v.toLowerCase()));
  if (present.some((v) => v.length > MAX_CODE_LENGTH || v.split(/\s+/).length > MAX_CODE_WORDS)) return { reason: 'free-text' };
  // One value at a time: joined, a value and the next could read as one match.
  for (const v of new Set(present)) {
    const hit = scanIdentifierText([v], 'stratum')[0];
    if (hit) return { reason: 'identifier-values', kind: hit.kind };
  }
  const distinct = new Set(present).size;
  if (distinct > 20 && distinct > present.length / 2) return { reason: 'unique-values' };
  return null;
}

/** Scan id values; one warning per kind found. */
function scanIds(values: readonly string[], column: IdWarning['column']): IdWarning[] {
  const counts = new Map<PhiKind, number>();
  for (const v of new Set(values)) {
    for (const w of scanIdentifierText([v], column)) {
      // "PT-001" is how a pseudonymous patient id is often written; the
      // "labelled" rule ("patient 0012" in free text) would flag every one.
      if (w.kind !== 'labelled') counts.set(w.kind, (counts.get(w.kind) ?? 0) + 1);
    }
  }
  return [...counts].map(([kind, count]) => ({ column, kind, count }));
}

// ------------------------------------------------------------------ columns

const EXAM_ALIASES = ['exam id', 'exam', 'examId', 'exam_key', 'case id', 'case', 'caseId', 'study', 'study id', 'accession', 'accession number', 'id'];
const PATIENT_ALIASES = ['patient id', 'patient', 'patientId', 'patient_key', 'cluster', 'cluster id', 'subject', 'subject id'];
const STRATUM_KEYS: Record<string, string> = {
  site: 'site',
  hospital: 'site',
  centre: 'site',
  center: 'site',
  scanner: 'scanner',
  device: 'scanner',
  caresetting: 'careSetting',
  setting: 'careSetting',
};
const REFERENCE_ALIASES = ['reference', 'label', 'truth', 'ground truth', 'reference label', 'diagnosis', 'outcome', 'positive'];
const SCORE_ALIASES = ['score', 'probability', 'prob', 'confidence', 'ai score', 'output score'];
const CALL_ALIASES = ['call', 'result', 'prediction', 'flag', 'ai call', 'ai result', 'positive'];
const VERSION_ALIASES = ['version', 'product version', 'software version'];

function findColumn(table: Table, aliases: readonly string[], exclude: ReadonlySet<number> = new Set()): number | undefined {
  const norm = table.header.map(normalizeHeader);
  for (const a of aliases) {
    const i = norm.indexOf(normalizeHeader(a));
    if (i >= 0 && !exclude.has(i)) return i;
  }
  return undefined;
}

function needColumn(table: Table, aliases: readonly string[], label: string, role: string): number {
  const i = findColumn(table, aliases);
  if (i === undefined) {
    throw new StudyImportError(
      `${role}: no ${label} column. Name it one of: ${aliases.join(', ')}. This file's columns: ${table.header.filter(Boolean).join(', ') || '(none)'}.`,
    );
  }
  return i;
}

/** Positive, negative or not known; undefined when the text is not a label. */
function parseLabel(cell: string | undefined): boolean | null | undefined {
  const t = (cell ?? '').trim().toLowerCase();
  if (['1', '1.0', 'true', 'yes', 'y', 'positive', 'pos', 'present', 'abnormal', 'detected'].includes(t)) return true;
  if (['0', '0.0', 'false', 'no', 'n', 'negative', 'neg', 'absent', 'normal', 'not detected'].includes(t)) return false;
  if (MISSING.has(t) || ['indeterminate', 'uncertain', 'unknown', 'equivocal'].includes(t)) return null;
  return undefined;
}

// ------------------------------------------------------------------ parsed files

/** Row numbers (1-based, as in the file) per problem. */
export interface RowIssues {
  /** Exams whose id appears on more than one row: every such row is refused. */
  duplicates: { exams: number; rows: number[] };
  /** Rows with no exam id. */
  blankIds: number[];
  /** Rows whose value could not be read (not a label, not a number). */
  unreadable: number[];
}

export interface ParsedFile {
  hash: StudyFileHash;
  /** Data rows read. */
  rows: number;
  issues: RowIssues;
  refused: RefusedColumn[];
}

export interface StudyCase {
  examKey: string;
  clusterKey: string;
  strata: Record<string, string>;
}

export interface ParsedCases extends ParsedFile {
  cases: Map<string, StudyCase>;
  /** Stratum keys kept, in file order. */
  strata: string[];
  /** No patient column: each exam is its own cluster. */
  noPatientColumn: boolean;
  idWarnings: IdWarning[];
}

export interface ParsedReference extends ParsedFile {
  /** Exam key → positive, negative or not known (null). */
  labels: Map<string, { positive: boolean | null; row: number }>;
  idWarnings: IdWarning[];
}

export interface StudyOutput {
  score: number | null;
  call: boolean | null;
  row: number;
}

export interface ParsedOutput extends ParsedFile {
  product: string;
  version: string;
  outputs: Map<string, StudyOutput>;
  idWarnings: IdWarning[];
}

export interface ParsedBoxes extends ParsedFile {
  product: string;
  version: string;
  frame: BoxFrame;
  /** Exam key → findings, with the file row of each. */
  findings: Map<string, { finding: Finding; row: number }[]>;
}

/** The table reader for study files: .csv, .tsv, .txt or .xlsx; legacy spreadsheets are declined. */
async function readTable(name: string, bytes: Uint8Array, role: string): Promise<Table> {
  try {
    const t = await readTableFile(name, bytes);
    if (t.rows.length === 0) throw new StudyImportError(`${role}: the file has a header row but no data rows.`);
    return t;
  } catch (e) {
    if (e instanceof StudyImportError) throw e;
    // The table reader names the file; study messages name the role instead.
    const msg = (e as Error).message.replace(name, 'This file').replace(/^This file: /, '');
    throw new StudyImportError(`${role}: ${msg}`);
  }
}

/** Key rows by exam id; ids are NFC-normalised and trimmed, then pseudonymised. Duplicates are refused. */
async function keyRows(
  table: Table,
  examCol: number,
  salt: string,
): Promise<{ keyed: { key: string; row: number; cells: string[] }[]; issues: RowIssues; rawIds: string[] }> {
  const blankIds: number[] = [];
  const byId = new Map<string, number[]>();
  table.rows.forEach((cells, i) => {
    const id = (cells[examCol] ?? '').trim().normalize('NFC');
    const row = table.rowNumbers[i]!;
    if (id === '') blankIds.push(row);
    else byId.set(id, [...(byId.get(id) ?? []), i]);
  });
  const dupRows: number[] = [];
  let dupExams = 0;
  const keyed: { key: string; row: number; cells: string[] }[] = [];
  for (const [id, idx] of byId) {
    if (idx.length > 1) {
      dupExams++;
      dupRows.push(...idx.map((i) => table.rowNumbers[i]!));
      continue;
    }
    keyed.push({ key: await pseudonym(salt, 'case', id), row: table.rowNumbers[idx[0]!]!, cells: table.rows[idx[0]!]! });
  }
  return {
    keyed,
    issues: { duplicates: { exams: dupExams, rows: dupRows.sort((a, b) => a - b) }, blankIds, unreadable: [] },
    rawIds: [...byId.keys()],
  };
}

/** Columns other than `used` whose name looks like an identifier: listed as refused (they are not read). */
function refuseNamedColumns(table: Table, used: ReadonlySet<number>): RefusedColumn[] {
  return table.header.flatMap((h, i) => (!used.has(i) && identifierName(h) ? [{ column: i + 1, header: h, reason: 'identifier-name' as const }] : []));
}

async function fileHash(role: StudyFileRole, bytes: Uint8Array, content: unknown, product?: string): Promise<StudyFileHash> {
  return { role, ...(product !== undefined ? { product } : {}), size: bytes.length, bytesSha256: await sha256Bytes(bytes), contentSha256: await contentSha256(content) };
}

/**
 * Read the case list: an exam id per row (required), the patient id (the
 * cluster; without it each exam is its own patient), and coded strata such
 * as site, scanner and care setting. Every other column is a stratum unless
 * it is refused ({@link RefusedColumn}).
 */
export async function parseCases(name: string, bytes: Uint8Array, salt: string): Promise<ParsedCases> {
  const role = 'Case list';
  const table = await readTable(name, bytes, role);
  const hash = await fileHash('cases', bytes, tableContent(table));
  const exam = needColumn(table, EXAM_ALIASES, 'exam id', role);
  const patient = findColumn(table, PATIENT_ALIASES, new Set([exam]));
  const used = new Set([exam, ...(patient !== undefined ? [patient] : [])]);
  const refused = refuseNamedColumns(table, used);
  const strataCols: { col: number; key: string }[] = [];
  const keysSeen = new Set<string>();
  table.header.forEach((h, col) => {
    if (used.has(col) || refused.some((r) => r.column === col + 1)) return;
    const values = table.rows.map((r) => r[col] ?? '');
    const bad = checkStratumValues(values);
    if (bad) {
      refused.push({ column: col + 1, header: h, ...bad });
      return;
    }
    const n = normalizeHeader(h);
    const key = STRATUM_KEYS[n] ?? (n || `column${col + 1}`);
    if (keysSeen.has(key)) {
      refused.push({ column: col + 1, header: h, reason: 'free-text' });
      return;
    }
    keysSeen.add(key);
    strataCols.push({ col, key });
  });
  refused.sort((a, b) => a.column - b.column);
  const { keyed, issues, rawIds } = await keyRows(table, exam, salt);
  const patientIds = patient !== undefined ? table.rows.map((r) => (r[patient] ?? '').trim().normalize('NFC')).filter(Boolean) : [];
  const cases = new Map<string, StudyCase>();
  for (const k of keyed) {
    const pid = patient !== undefined ? (k.cells[patient] ?? '').trim().normalize('NFC') : '';
    const strata: Record<string, string> = {};
    for (const s of strataCols) {
      const v = (k.cells[s.col] ?? '').trim().normalize('NFC');
      if (!MISSING.has(v.toLowerCase())) strata[s.key] = v;
    }
    cases.set(k.key, { examKey: k.key, clusterKey: pid ? await pseudonym(salt, 'patient', pid) : k.key.replace(/^case-/, 'patient-'), strata });
  }
  return {
    hash,
    rows: table.rows.length,
    issues,
    refused,
    cases,
    strata: strataCols.map((s) => s.key),
    noPatientColumn: patient === undefined,
    idWarnings: [...scanIds(rawIds, 'exam'), ...scanIds(patientIds, 'patient')],
  };
}

/** Read the reference: an exam id and a label per row (positive, negative, or empty or "indeterminate" for not known). */
export async function parseReference(name: string, bytes: Uint8Array, salt: string): Promise<ParsedReference> {
  const role = 'Reference';
  const table = await readTable(name, bytes, role);
  const hash = await fileHash('reference', bytes, tableContent(table));
  const exam = needColumn(table, EXAM_ALIASES, 'exam id', role);
  const label = findColumn(table, REFERENCE_ALIASES, new Set([exam]));
  if (label === undefined) {
    throw new StudyImportError(`${role}: no reference label column. Name it one of: ${REFERENCE_ALIASES.join(', ')}.`);
  }
  const { keyed, issues, rawIds } = await keyRows(table, exam, salt);
  const labels = new Map<string, { positive: boolean | null; row: number }>();
  for (const k of keyed) {
    const v = parseLabel(k.cells[label]);
    if (v === undefined) issues.unreadable.push(k.row);
    else labels.set(k.key, { positive: v, row: k.row });
  }
  issues.unreadable.sort((a, b) => a - b);
  return { hash, rows: table.rows.length, issues, refused: refuseNamedColumns(table, new Set([exam, label])), labels, idWarnings: scanIds(rawIds, 'exam') };
}

/** A product as the person names it: a short name and an optional version. */
export interface ProductName {
  name: string;
  version?: string;
}

function productName(p: ProductName): { product: string; version: string } {
  const product = p.name.trim().normalize('NFC');
  if (product === '') throw new StudyImportError('Give the product a name first.');
  if (product.length > 60) throw new StudyImportError('A product name has at most 60 characters.');
  return { product, version: (p.version ?? '').trim().normalize('NFC') };
}

/**
 * Read one product's exam-level outputs: an exam id and a score, a call
 * (positive or negative), or both, per row. A row with neither, and an exam
 * with no row, is "no output" for that product. A version column with more
 * than one value is refused: one file per product version.
 */
export async function parseOutput(name: string, bytes: Uint8Array, salt: string, p: ProductName): Promise<ParsedOutput> {
  const named = productName(p);
  const role = `Outputs of ${named.product}`;
  const table = await readTable(name, bytes, role);
  const exam = needColumn(table, EXAM_ALIASES, 'exam id', role);
  const score = findColumn(table, SCORE_ALIASES, new Set([exam]));
  const call = findColumn(table, CALL_ALIASES, new Set([exam, ...(score !== undefined ? [score] : [])]));
  if (score === undefined && call === undefined) {
    throw new StudyImportError(
      `${role}: no score or call column. Name the score column one of: ${SCORE_ALIASES.join(', ')}; or the call column one of: ${CALL_ALIASES.join(', ')}.`,
    );
  }
  const versionCol = findColumn(table, VERSION_ALIASES, new Set([exam]));
  let version = named.version;
  if (versionCol !== undefined) {
    const vs = new Set(table.rows.map((r) => (r[versionCol] ?? '').trim()).filter(Boolean));
    if (vs.size > 1) throw new StudyImportError(`${role}: the version column holds ${vs.size} versions. Import one file per product version.`);
    if (version === '' && vs.size === 1) version = [...vs][0]!;
  }
  const hash = await fileHash('output', bytes, tableContent(table), named.product);
  const { keyed, issues, rawIds } = await keyRows(table, exam, salt);
  const outputs = new Map<string, StudyOutput>();
  for (const k of keyed) {
    let s: number | null = null;
    let c: boolean | null = null;
    let bad = false;
    if (score !== undefined) {
      const v = contentCell(k.cells[score], table.decimalComma);
      if (typeof v === 'number') s = v;
      else if (v !== null) bad = true;
    }
    if (call !== undefined) {
      const v = parseLabel(k.cells[call]);
      if (v === undefined) bad = true;
      else c = v;
    }
    if (bad) issues.unreadable.push(k.row);
    else outputs.set(k.key, { score: s, call: c, row: k.row });
  }
  issues.unreadable.sort((a, b) => a - b);
  const used = new Set([exam, ...[score, call, versionCol].filter((x): x is number => x !== undefined)]);
  return { hash, rows: table.rows.length, issues, refused: refuseNamedColumns(table, used), ...named, version, outputs, idWarnings: scanIds(rawIds, 'exam') };
}

// ------------------------------------------------------------------ boxes

/**
 * The coordinate frame a box file declares (#258, decision 3). Required:
 * a file without it is refused. `px` is image pixels with the origin at the
 * top-left corner of the top-left pixel; `normalized` is fractions of the
 * image's width and height, and needs the image size.
 */
export interface BoxFrame {
  units: 'px' | 'normalized';
  order: 'xyxy' | 'xywh';
}

const FRAME_HELP =
  'Declare the frame. In a CSV, make the first line "# frame units=px order=xywh" (units px or normalized, order xyxy or xywh). In a JSON file, add "frame": {"units": "px", "order": "xywh"}.';

function parseFrame(units: unknown, order: unknown, role: string): BoxFrame {
  if ((units !== 'px' && units !== 'normalized') || (order !== 'xyxy' && order !== 'xywh')) {
    throw new StudyImportError(`${role}: no coordinate frame declared. ${FRAME_HELP}`);
  }
  return { units, order };
}

/** One box row before it is checked: raw cells by field name. */
type BoxRow = Record<string, unknown>;

/**
 * Read a box file in the TAMIAS v2 form: a declared frame, then one box per
 * row with the exam id, the image (`sop_instance_uid`, or `image` with
 * `image_width` and `image_height`), the corners (`x0,y0,x1,y1`) or
 * `x,y,w,h` as the frame says, and an optional `score` and `label`. CSV, TSV
 * or JSON (`{frame, boxes: [...]}`). Boxes become shared {@link Finding}s in
 * image pixels, corners order. Image ids are kept as pseudonyms only.
 * Fuller validation (COCO, GeoJSON, all of decision 3's errors) is slice G1.
 */
export async function parseBoxes(
  name: string,
  bytes: Uint8Array,
  salt: string,
  p: ProductName,
  role: 'reference-boxes' | 'output-boxes',
): Promise<ParsedBoxes> {
  const named = role === 'reference-boxes' ? { product: 'reference', version: '' } : productName(p);
  const label = role === 'reference-boxes' ? 'Reference boxes' : `Boxes of ${named.product}`;
  const isJson = /\.json$/i.test(name) || /^\s*[{[]/.test(new TextDecoder().decode(bytes.subarray(0, 64)));
  let frame: BoxFrame;
  let rows: { row: number; r: BoxRow }[];
  let content: unknown;
  let header: string[] = [];
  let format: 'tamias-json' | 'tamias-csv';
  if (isJson) {
    format = 'tamias-json';
    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, ''));
    } catch {
      throw new StudyImportError(`${label}: the file is not valid JSON.`);
    }
    if (Array.isArray(raw)) throw new StudyImportError(`${label}: no coordinate frame declared. ${FRAME_HELP}`);
    const o = (raw ?? {}) as { frame?: { units?: unknown; order?: unknown }; boxes?: unknown };
    frame = parseFrame(o.frame?.units, o.frame?.order, label);
    if (!Array.isArray(o.boxes)) throw new StudyImportError(`${label}: expected "boxes": [ … ] next to "frame".`);
    rows = o.boxes.map((r, i) => ({ row: i + 1, r: (r && typeof r === 'object' ? r : {}) as BoxRow }));
    const sorted = rows.map((x) => ({ r: x.r, s: canonicalV2(x.r) })).sort((a, b) => byCodePoint(a.s, b.s));
    content = { schema: 'tamias.boxes-content.v1', frame, rows: sorted.map((x) => x.r) };
  } else {
    format = 'tamias-csv';
    const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
    const lines = text.split(/\r\n|\r|\n/);
    const first = lines.findIndex((l) => l.trim() !== '');
    const m = /^\s*#\s*frame\b(.*)$/i.exec(lines[first] ?? '');
    if (!m) throw new StudyImportError(`${label}: no coordinate frame declared. ${FRAME_HELP}`);
    const attrs = Object.fromEntries([...m[1]!.matchAll(/(\w+)\s*=\s*([\w]+)/g)].map((x) => [x[1]!.toLowerCase(), x[2]!.toLowerCase()]));
    frame = parseFrame(attrs['units'], attrs['order'], label);
    let table: Table;
    try {
      table = parseDelimited(lines.slice(first + 1).join('\n'));
    } catch (e) {
      throw new StudyImportError(`${label}: ${(e as Error).message}`);
    }
    if (table.rows.length === 0) throw new StudyImportError(`${label}: the file has a header row but no data rows.`);
    header = table.header;
    const keys = table.header.map(normalizeHeader);
    rows = table.rows.map((cells, i) => ({
      row: table.rowNumbers[i]! + first + 1,
      r: Object.fromEntries(keys.map((k, j) => [k, contentCell(cells[j], table.decimalComma)])),
    }));
    content = { schema: 'tamias.boxes-content.v1', frame, rows: tableContent(table).rows };
  }
  const hash = await fileHash(role, bytes, content, role === 'output-boxes' ? named.product : undefined);
  const get = (r: BoxRow, ...names: string[]): unknown => {
    for (const n of names) {
      const k = Object.keys(r).find((x) => normalizeHeader(x) === normalizeHeader(n));
      if (k !== undefined && r[k] !== null && r[k] !== undefined && r[k] !== '') return r[k];
    }
    return undefined;
  };
  const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : typeof v === 'string' && NUMBER.test(v.trim()) ? Number(v) : undefined);
  const byId = new Map<string, { row: number; r: BoxRow }[]>();
  const issues: RowIssues = { duplicates: { exams: 0, rows: [] }, blankIds: [], unreadable: [] };
  for (const x of rows) {
    const id = get(x.r, ...EXAM_ALIASES);
    const s = id === undefined ? '' : String(id).trim().normalize('NFC');
    if (s === '') issues.blankIds.push(x.row);
    else byId.set(s, [...(byId.get(s) ?? []), x]);
  }
  const findings = new Map<string, { finding: Finding; row: number }[]>();
  for (const [id, list] of byId) {
    const key = await pseudonym(salt, 'case', id);
    for (const { row, r } of list) {
      const a = [num(get(r, 'x0', 'x')), num(get(r, 'y0', 'y')), num(get(r, 'x1', 'w', 'width')), num(get(r, 'y1', 'h', 'height'))];
      const sop = get(r, 'sop_instance_uid', 'sopInstanceUid');
      const img = get(r, 'image', 'image_id', 'imageId');
      const dims = [num(get(r, 'image_width')), num(get(r, 'image_height'))];
      const scoreRaw = get(r, 'score', 'confidence');
      const score = scoreRaw === undefined ? undefined : num(scoreRaw);
      if (a.some((v) => v === undefined || !Number.isFinite(v)) || (scoreRaw !== undefined && (score === undefined || !Number.isFinite(score)))) {
        issues.unreadable.push(row);
        continue;
      }
      let [x0, y0, x1, y1] = a as number[];
      if (frame.order === 'xywh') [x1, y1] = [x0! + x1!, y0! + y1!];
      const haveDims = dims.every((d) => d !== undefined && Number.isFinite(d) && d > 0);
      if (frame.units === 'normalized') {
        if (!haveDims) {
          issues.unreadable.push(row);
          continue;
        }
        [x0, x1] = [x0! * dims[0]!, x1! * dims[0]!];
        [y0, y1] = [y0! * dims[1]!, y1! * dims[1]!];
      }
      if (!(x1! > x0!) || !(y1! > y0!)) {
        issues.unreadable.push(row);
        continue;
      }
      let image: ImageRef;
      if (sop !== undefined) {
        const frameNo = num(get(r, 'frame'));
        image = { kind: 'dicom-instance', sopInstanceUid: await pseudonym(salt, 'image', String(sop).trim()), ...(frameNo !== undefined ? { frame: frameNo } : {}) };
      } else if (img !== undefined && haveDims) {
        image = { kind: 'image-file', imageKey: await pseudonym(salt, 'image', String(img).trim()), dims: [dims[0]!, dims[1]!] };
      } else {
        issues.unreadable.push(row);
        continue;
      }
      const lab = get(r, 'label', 'class');
      const finding: Finding = {
        id: `${hash.bytesSha256.slice(0, 16)}:${row}`,
        image,
        shape: { kind: 'box2d', x0: x0!, y0: y0!, x1: x1!, y1: y1! },
        ...(lab !== undefined ? { label: String(lab) } : {}),
        ...(score !== undefined ? { score } : {}),
        product: named.product,
        version: named.version,
        source: { format, fileSha256: hash.bytesSha256, index: row - 1 },
      };
      findings.set(key, [...(findings.get(key) ?? []), { finding, row }]);
    }
  }
  issues.unreadable.sort((a, b) => a - b);
  // The SOP instance UID is read, and kept only as a pseudonym; other identifier-like columns are not read.
  const refused = header.flatMap((h, i) =>
    identifierName(h) && normalizeHeader(h) !== 'sopinstanceuid' ? [{ column: i + 1, header: h, reason: 'identifier-name' as const }] : [],
  );
  return { hash, rows: rows.length, issues, refused, ...named, frame, findings };
}

// ------------------------------------------------------------------ join

export interface ProductInput {
  output: ParsedOutput;
  boxes?: ParsedBoxes;
}

export interface StudyInput {
  cases: ParsedCases;
  reference: ParsedReference;
  products: ProductInput[];
  referenceBoxes?: ParsedBoxes;
}

/** Data-integrity counts for one file joined to the case list. */
export interface FileJoin {
  role: StudyFileRole;
  product?: string;
  /** Data rows read. Left out for box files: a product's box count is an outcome (strict review T2). */
  rows?: number;
  duplicates: RowIssues['duplicates'];
  blankIds: number[];
  unreadable: number[];
  /** Rows whose exam is not in the case list: not used. */
  notInCaseList: number[];
  refused: RefusedColumn[];
}

/**
 * The "same exams" report. Counts only: nothing here depends on a product's
 * score, call or box count, so it can be shown before a plan is locked.
 */
export interface SameExamsReport {
  /** Exams in the case list (duplicated ids refused). */
  exams: number;
  patients: number;
  /** Feasibility counts of the reference (#258, strict review T2). */
  reference: { positive: number; negative: number; notKnown: number; missing: number };
  /** Exams every product has an output for. */
  sameExams: number;
  /** The same, with a positive or negative reference. */
  sameExamsWithReference: number;
  products: { product: string; version: string; noOutput: number }[];
  files: FileJoin[];
  idWarnings: IdWarning[];
  noPatientColumn: boolean;
  /** Problems that must be fixed before a plan can be locked. */
  blocking: string[];
}

export interface JoinedStudy {
  report: SameExamsReport;
  /** One unit per exam in the case list, in a fixed order (by exam key). */
  units: EvalUnit[];
}

function notIn(cases: ReadonlyMap<string, unknown>, keys: Iterable<[string, { row: number }]>): number[] {
  return [...keys].filter(([k]) => !cases.has(k)).map(([, v]) => v.row).sort((a, b) => a - b);
}

function fileJoin(f: ParsedFile, notInCaseList: number[], product?: string): FileJoin {
  return {
    role: f.hash.role,
    ...(product !== undefined ? { product } : {}),
    ...(f.hash.role.endsWith('boxes') ? {} : { rows: f.rows }),
    duplicates: f.issues.duplicates,
    blankIds: f.issues.blankIds,
    unreadable: f.issues.unreadable,
    notInCaseList,
    refused: f.refused,
  };
}

/**
 * Join the case list, the reference and each product's outputs. Every exam
 * in the case list becomes an {@link EvalUnit}: an exam a product has no
 * output for gets a `null` score (no output), and an exam with no reference
 * or an indeterminate one gets `positive: null`. Nothing is dropped; rows
 * that cannot be used are counted in the report.
 */
export function joinStudy(input: StudyInput): JoinedStudy {
  const { cases, reference, products } = input;
  const names = products.map((p) => p.output.product);
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup !== undefined) throw new StudyImportError('Two products have the same name. Give each product its own name.');
  const keys = [...cases.cases.keys()].sort(byCodePoint);
  const ref = { positive: 0, negative: 0, notKnown: 0, missing: 0 };
  let same = 0;
  let sameRef = 0;
  const noOutput = products.map(() => 0);
  const units: EvalUnit[] = keys.map((k) => {
    const c = cases.cases.get(k)!;
    const r = reference.labels.get(k);
    if (!r) ref.missing++;
    else if (r.positive === null) ref.notKnown++;
    else if (r.positive) ref.positive++;
    else ref.negative++;
    const scores: Record<string, number | null> = {};
    let all = true;
    products.forEach((p, i) => {
      const o = p.output.outputs.get(k);
      const v = o ? (o.score ?? (o.call === null ? null : o.call ? 1 : 0)) : null;
      if (v === null) {
        noOutput[i]!++;
        all = false;
      }
      scores[p.output.product] = v;
    });
    if (all) {
      same++;
      if (r && r.positive !== null) sameRef++;
    }
    const findings: Record<string, Finding[]> = {};
    for (const p of products) {
      const f = p.boxes?.findings.get(k);
      if (f) findings[p.output.product] = f.map((x) => x.finding);
    }
    const refFindings = input.referenceBoxes?.findings.get(k)?.map((x) => x.finding);
    return {
      unitId: k,
      clusterId: c.clusterKey,
      level: 'exam',
      strata: c.strata,
      reference: { positive: r ? r.positive : null, ...(refFindings ? { findings: refFindings } : {}) },
      scores,
      ...(Object.keys(findings).length > 0 ? { findings } : {}),
    };
  });
  const files: FileJoin[] = [
    fileJoin(cases, []),
    fileJoin(reference, notIn(cases.cases, reference.labels)),
    ...(input.referenceBoxes ? [fileJoin(input.referenceBoxes, notIn(cases.cases, rowsOf(input.referenceBoxes)))] : []),
    ...products.flatMap((p) => [
      fileJoin(p.output, notIn(cases.cases, p.output.outputs), p.output.product),
      ...(p.boxes ? [fileJoin(p.boxes, notIn(cases.cases, rowsOf(p.boxes)), p.output.product)] : []),
    ]),
  ];
  const blocking: string[] = [];
  for (const f of files) {
    const who = f.product ? `${roleTitle(f.role)} of ${f.product}` : roleTitle(f.role);
    if (f.duplicates.exams > 0) blocking.push(`${who}: ${f.duplicates.exams} exam ids appear on more than one row (rows ${listRows(f.duplicates.rows)}).`);
    if (f.blankIds.length > 0) blocking.push(`${who}: ${f.blankIds.length} rows have no exam id (rows ${listRows(f.blankIds)}).`);
    if (f.unreadable.length > 0) blocking.push(`${who}: ${f.unreadable.length} rows could not be read (rows ${listRows(f.unreadable)}).`);
  }
  if (products.length === 0) blocking.push('Add the outputs of at least one product.');
  return {
    report: {
      exams: keys.length,
      patients: new Set(units.map((u) => u.clusterId)).size,
      reference: ref,
      sameExams: same,
      sameExamsWithReference: sameRef,
      products: products.map((p, i) => ({ product: p.output.product, version: p.output.version, noOutput: noOutput[i]! })),
      files,
      idWarnings: [...cases.idWarnings, ...reference.idWarnings, ...products.flatMap((p) => p.output.idWarnings)].reduce<IdWarning[]>((acc, w) => {
        const hit = acc.find((a) => a.column === w.column && a.kind === w.kind);
        if (hit) hit.count = Math.max(hit.count, w.count);
        else acc.push({ ...w });
        return acc;
      }, []),
      noPatientColumn: cases.noPatientColumn,
      blocking,
    },
    units,
  };
}

/** Exam key → first row, for a box file (an exam may have many boxes). */
function rowsOf(b: ParsedBoxes): [string, { row: number }][] {
  return [...b.findings].map(([k, list]) => [k, { row: list[0]!.row }]);
}

/** The words for a file's role, as the report shows them. */
export function roleTitle(role: StudyFileRole): string {
  return { cases: 'Case list', reference: 'Reference', output: 'Outputs', 'reference-boxes': 'Reference boxes', 'output-boxes': 'Boxes' }[role];
}

/** "3, 7, 9" or "3, 7, 9 and 12 more". */
export function listRows(rows: readonly number[], max = 8): string {
  const head = rows.slice(0, max).join(', ');
  return rows.length > max ? `${head} and ${rows.length - max} more` : head;
}

// ------------------------------------------------------------------ interface for P1

/**
 * The files of a study as the data fingerprint takes them (#258 decision 1:
 * `dataSha256 = SHA-256(canonical({files: [{role, bytesSha256,
 * contentSha256}]}))`), sorted by role, then product, then bytes hash, so the
 * order the files were picked in does not matter.
 */
export function studyDataFiles(input: StudyInput): StudyFileHash[] {
  const all = [
    input.cases.hash,
    input.reference.hash,
    ...(input.referenceBoxes ? [input.referenceBoxes.hash] : []),
    ...input.products.flatMap((p) => [p.output.hash, ...(p.boxes ? [p.boxes.hash] : [])]),
  ];
  return [...all].sort(
    (a, b) => byCodePoint(a.role, b.role) || byCodePoint(a.product ?? '', b.product ?? '') || byCodePoint(a.bytesSha256, b.bytesSha256),
  );
}

