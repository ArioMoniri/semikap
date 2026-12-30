/**
 * Import of `tamias.benchmark.v1` records from files: the NDJSON the store
 * writes (and the headless runner writes), and the JSON array "Export JSON"
 * writes. This is how results move between machines, and how desktop users
 * carry the results of 0.16.2 across the origin change (Evaluate › Many
 * models › Import records). Several files can be picked at once.
 *
 * Reading is forgiving line by line, as the store's own reader is: a line that
 * is not JSON (a write cut short), a record of a newer schema version, or an
 * object that is not a benchmark record is counted and skipped, and the other
 * lines are kept. A file is refused as a whole only when it is empty or is
 * neither NDJSON nor a JSON array.
 *
 * A record that is already here is not added again: same content, whatever
 * its id (the store may have made it `<id>~2`), its profile or its import id.
 * A different result under an id already in use is kept under a unique id,
 * the one the store would give it on reading (./store withUniqueIds). Every
 * record is stamped with the current profile; each file is one result set
 * (`importId`) unless its records already carry one.
 *
 * Messages never name a file, a case or a dataset: files are numbered in the
 * order they were picked. Pure; tests/record-import.test.ts.
 */

import type { BenchmarkRecord } from './types';
import { withUniqueIds } from './store';
import { count } from '../ui/format';

const SCHEMA = 'tamias.benchmark.v1';
const SCHEMA_FAMILY = /^tamias\.benchmark\.v(\d+)$/;

export interface FileRead {
  records: BenchmarkRecord[];
  /** Line numbers (from 1) that are not JSON. */
  malformed: number[];
  /** Records of a later schema version than this app reads. */
  newerSchema: number;
  /** JSON values that are not benchmark records (another schema, or no id, model, case or runtime). */
  notRecords: number;
  /** Why nothing in the file could be read: empty, or not NDJSON or a JSON array. */
  unreadable?: 'empty' | 'not-json';
}

type Kind = 'record' | 'newer' | 'other';

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === 'string';

/** A number as the store keeps it: NaN and ±Infinity are written as null. */
const isStoredNumber = (v: unknown) => v === null || typeof v === 'number';
const optional = (v: unknown, test: (x: unknown) => boolean) => v === undefined || test(v);
const isTextList = (v: unknown) => Array.isArray(v) && v.every(isText);
/** Every value of the object present passes `test` (absent keys are fine). */
const fields = (o: Record<string, unknown>, test: (x: unknown) => boolean) => Object.values(o).every((x) => x === undefined || test(x));

/** One per-label entry: a finite label and numbers (or null) for every score. */
function isSegEntry(v: unknown): boolean {
  if (!isObject(v) || typeof v.label !== 'number' || !Number.isFinite(v.label)) return false;
  return fields(v, (x) => isStoredNumber(x));
}

function isLabelMapping(v: unknown): boolean {
  return (
    isObject(v) &&
    Array.isArray(v.rows) &&
    v.rows.every((r) => isObject(r) && isText(r.label) && optional(r.from, isTextList) && optional(r.value, isStoredNumber)) &&
    optional(v.list, isText) &&
    optional(v.leftOut, isTextList)
  );
}

function isLesions(v: unknown): boolean {
  if (!isObject(v)) return false;
  const { refComponents, ...counts } = v;
  return (
    fields(counts, isStoredNumber) &&
    optional(refComponents, (c) => Array.isArray(c) && c.every((x) => isObject(x) && isStoredNumber(x.volumeMl) && typeof x.detected === 'boolean'))
  );
}

/**
 * Whether a value is a tamias.benchmark.v1 record this app can show: the fields every page
 * reads, of the types it reads them as. Optional fields, when present, must have their type
 * too: one record with `segmentation: [null]` or `postprocess: "lcc"` would otherwise break
 * Evaluate › Many models on every load. The page also leaves out a stored record that fails.
 */
export function isUsableRecord(v: unknown): v is BenchmarkRecord {
  if (!isObject(v) || v.schema !== SCHEMA) return false;
  const { model, case: kase, runtime } = v;
  return (
    isText(v.id) &&
    v.id.length > 0 &&
    isText(v.task) &&
    isText(v.datasetName) &&
    isObject(model) &&
    isText(model.name) &&
    isText(model.version) &&
    optional(model.sha256, isText) &&
    isObject(kase) &&
    isText(kase.caseId) &&
    optional(kase.imageName, isText) &&
    optional(kase.meta, (m) => isObject(m) && fields(m, (x) => x === null || ['string', 'number', 'boolean'].includes(typeof x))) &&
    isObject(runtime) &&
    optional(runtime.provider, isText) &&
    Object.entries(runtime).every(([k, x]) => x === undefined || (k.endsWith('Ms') ? isStoredNumber(x) : true)) &&
    optional(v.segmentation, (x) => Array.isArray(x) && x.every(isSegEntry)) &&
    optional(v.labelNames, (x) => isObject(x) && fields(x, isText)) &&
    optional(v.labelMapping, isLabelMapping) &&
    optional(v.noValueVoxels, isStoredNumber) &&
    optional(v.postprocess, isTextList) &&
    optional(v.labelGroups, isText) &&
    optional(v.tumourInclusion, isStoredNumber) &&
    optional(v.lesions, isLesions) &&
    optional(v.env, isObject) &&
    optional(v.importId, isText)
  );
}

/** What a parsed JSON value is: a record this app reads, one of a newer schema, or something else. */
function kindOf(v: unknown): Kind {
  if (!isObject(v)) return 'other';
  if (v.schema !== SCHEMA) {
    const m = isText(v.schema) ? SCHEMA_FAMILY.exec(v.schema) : null;
    return m && Number(m[1]) > 1 ? 'newer' : 'other';
  }
  return isUsableRecord(v) ? 'record' : 'other';
}

/** The records in one file's text, and what could not be read. */
export function readRecordFile(text: string): FileRead {
  const out: FileRead = { records: [], malformed: [], newerSchema: 0, notRecords: 0 };
  const body = text.replace(/^\uFEFF/, '');
  const trimmed = body.trim();
  if (!trimmed) return { ...out, unreadable: 'empty' };
  const take = (v: unknown) => {
    const k = kindOf(v);
    if (k === 'record') out.records.push(v as BenchmarkRecord);
    else if (k === 'newer') out.newerSchema++;
    else out.notRecords++;
  };
  if (trimmed.startsWith('[')) {
    let items: unknown;
    try {
      items = JSON.parse(trimmed);
    } catch {
      items = null;
    }
    if (Array.isArray(items)) {
      items.forEach(take);
      return out;
    }
    // Not one array: maybe NDJSON whose first line is an array; read it line by line.
  }
  const lines = body.split('\n');
  let values = 0;
  lines.forEach((raw, i) => {
    const l = raw.trim();
    if (!l) return;
    let v: unknown;
    try {
      v = JSON.parse(l);
    } catch {
      out.malformed.push(i + 1);
      return;
    }
    values++;
    take(v);
  });
  return values === 0 ? { ...out, unreadable: 'not-json' } : out;
}

/** JSON of a value with object keys sorted, so the order of keys in a file does not matter. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (isObject(v))
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable(v[k])}`)
      .join(',')}}`;
  // NaN and ±Infinity are stored as null; compare them as stored.
  return typeof v === 'number' && !Number.isFinite(v) ? 'null' : JSON.stringify(v);
}

/** What makes two records the same result: everything but the id, the profile and the import. */
function contentKey(r: BenchmarkRecord): string {
  const { id: _id, profileId: _profile, importId: _import, ...rest } = r;
  return stable(rest);
}

export interface FileOutcome {
  added: number;
  duplicates: number;
  malformed: number[];
  newerSchema: number;
  notRecords: number;
  unreadable?: FileRead['unreadable'];
}

export interface ImportPlan {
  /** Records to append, in file order, with their final ids. */
  added: BenchmarkRecord[];
  /** Per file, in the order picked. */
  files: FileOutcome[];
}

/**
 * The records the files add to `existing`, and what happened to each file.
 * `newImportId` names a file's result set (../benchmark/import-records newImportId).
 */
export function planImport(
  existing: readonly BenchmarkRecord[],
  files: readonly FileRead[],
  opts: { profileId: string; newImportId: () => string }
): ImportPlan {
  const seen = new Set(existing.map(contentKey));
  const fresh: BenchmarkRecord[] = [];
  const outcomes: FileOutcome[] = files.map((f) => {
    const outcome: FileOutcome = {
      added: 0,
      duplicates: 0,
      malformed: f.malformed,
      newerSchema: f.newerSchema,
      notRecords: f.notRecords,
      ...(f.unreadable ? { unreadable: f.unreadable } : {}),
    };
    let importId: string | null = null;
    for (const r of f.records) {
      const key = contentKey(r);
      if (seen.has(key)) {
        outcome.duplicates++;
        continue;
      }
      seen.add(key);
      // Records that carry no import id share one new id per file, whatever the others carry.
      if (r.importId === undefined) importId ??= opts.newImportId();
      fresh.push({ ...r, profileId: opts.profileId, importId: r.importId ?? importId! });
      outcome.added++;
    }
    return outcome;
  });
  const unique = withUniqueIds([...existing, ...fresh]).slice(existing.length);
  return { added: unique, files: outcomes };
}

const MAX_LINES = 5;

function linesText(lines: readonly number[]): string {
  const shown = lines.slice(0, MAX_LINES);
  const more = lines.length - shown.length;
  const list = more > 0 ? `${shown.join(', ')} and ${more} more` : shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}` : `${shown[0]}`;
  return `${count(lines.length, 'line')} could not be read (${lines.length === 1 ? 'line' : 'lines'} ${list})`;
}

/** One file's outcome in words, without the file's name. */
function fileText(f: FileOutcome): string {
  if (f.unreadable === 'empty') return 'the file is empty.';
  if (f.unreadable === 'not-json' || (f.added === 0 && f.duplicates === 0 && f.newerSchema === 0 && f.malformed.length === 0))
    return 'not a results file (no tamias.benchmark.v1 records).';
  const problems: string[] = [];
  if (f.malformed.length) problems.push(linesText(f.malformed));
  if (f.newerSchema)
    problems.push(
      `${count(f.newerSchema, 'result')} ${f.newerSchema === 1 ? 'was' : 'were'} written by a newer version of TAMIAS. Update TAMIAS to read ${f.newerSchema === 1 ? 'it' : 'them'}`
    );
  if (f.notRecords) problems.push(`${count(f.notRecords, 'entry', 'entries')} ${f.notRecords === 1 ? 'is' : 'are'} not a result`);
  const head = f.added > 0 ? `added ${f.added}` : f.duplicates > 0 && problems.length === 0 ? `nothing new (${f.duplicates} already here)` : 'nothing added';
  const dup = f.added > 0 && f.duplicates > 0 ? ` (${f.duplicates} already here)` : '';
  return problems.length ? `${head}${dup}; ${problems.join('; ')}.` : `${head}${dup}.`;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** What an import did, for the page: a headline and one line per file (only problems for a single file). */
export function importSummary(plan: ImportPlan): { headline: string; details: string[] } {
  const n = plan.added.length;
  const files = plan.files.length;
  const headline = `${n ? `Added ${count(n, 'result')}` : 'No new results'}${files > 1 ? ` from ${count(files, 'file')}` : ''}.`;
  if (files === 1) {
    const f = plan.files[0]!;
    const text = fileText(f);
    // A clean single file needs no detail line.
    if (f.added > 0 && !f.duplicates && !f.malformed.length && !f.newerSchema && !f.notRecords) return { headline, details: [] };
    if (f.added > 0 && f.duplicates > 0 && !f.malformed.length && !f.newerSchema && !f.notRecords)
      return { headline, details: [`${f.duplicates} already here.`] };
    const only = f.added > 0 ? text.replace(/^added \d+(?: \([^)]*\))?;? ?/, '') : text;
    return { headline, details: only && only !== '.' ? [capital(only)] : [] };
  }
  return { headline, details: plan.files.map((f, i) => `File ${i + 1}: ${fileText(f)}`) };
}
