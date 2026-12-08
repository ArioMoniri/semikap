/**
 * Stored results, grouped the way they arrived, and the one rule for which
 * of them count.
 *
 * A result set is one import of a results file, or one batch run: the same
 * file name imported twice is two sets ("study.csv · imported 12:04" and
 * "study.csv · imported 12:30"), so a new comparison never mixes them.
 * Records carry their set in `importId`; records written before that field
 * existed carry it in their id (`imported:<model>:<case>:<import>`,
 * `batch:<name>@<version>:<case>:<provider>:<run>`), and imports from before
 * ids were unique (`imported:<model>:<case>`) are told apart by their import
 * time, which every record of one import shares. Other results (classification
 * runs, encoder benchmarks) are grouped by their dataset name, as before.
 *
 * A set's key holds no file name (a draft that keeps it is stored in the
 * browser): an import or run is keyed by its id, anything else by a short
 * hash of its dataset name.
 *
 * Which results count (newestPerCase): one result per model, case and
 * measure, the newest. Results are stored in the order they were added, so
 * the newest is the last; two files that share case ids both count
 * (casePairing). The
 * verdict, the paired tests, the case means and the case and run counts all
 * read the same records, on the Leaderboard and for a saved comparison (see
 * boundResults); repeated results for the same model and case stay stored and
 * exported, and the page and the report say how many were left out.
 *
 * Pure; tests/result-sets.test.ts.
 */

import type { BenchmarkRecord } from './types';
import { casePairing, recordModelKey } from '../eval/compare-records';
import { count } from '../ui/format';

/** Where a set came from: a file import, a batch run, or anything else (by dataset name). */
export type ResultSetKind = 'import' | 'run' | 'other';

/** The import or run a record came from; '' when it has none (grouped by dataset name). */
export function importKeyOf(r: BenchmarkRecord): string {
  if (r.importId) return r.importId;
  const id = r.id.replace(/~\d+$/, '');
  const imported = `imported:${r.model.name}:${r.case.caseId}`;
  if (id.startsWith(`${imported}:`)) return id.slice(imported.length + 1);
  // Before ids were unique: every record of one import has the same time.
  if (id === imported) return `at:${r.createdAt}`;
  const run = `batch:${r.model.name}@${r.model.version}:${r.case.caseId}:`;
  if (id.startsWith(run)) {
    const rest = id.slice(run.length);
    const i = rest.lastIndexOf(':');
    if (i >= 0) return rest.slice(i + 1);
  }
  return '';
}

function kindOf(r: BenchmarkRecord): ResultSetKind {
  if (!importKeyOf(r)) return 'other';
  return r.id.startsWith('batch:') ? 'run' : 'import';
}

/** FNV-1a, 32 bits, as 8 hex digits: a dataset name's stand-in in a key. */
function nameHash(name: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * The set a record belongs to: `import:<id>` for an import or run, else
 * `name:<hash of the dataset name>`. No file name, so a key may be stored.
 */
export function resultSetKey(r: BenchmarkRecord): string {
  const imp = importKeyOf(r);
  return imp ? `import:${imp}` : `name:${nameHash(r.datasetName)}`;
}

/** Whether a stored value has the shape of a set key (anything else, such as an older draft's file name, is dropped). */
export function isResultSetKey(v: unknown): v is string {
  return typeof v === 'string' && /^(import:[^|]+|name:[0-9a-f]{8})$/.test(v);
}

export interface ResultSet {
  key: string;
  /** The dataset name (the file's name, or the run's). */
  name: string;
  /** What step 2 shows: "study.csv · imported 12:04", or the name alone. */
  label: string;
  kind: ResultSetKind;
  cases: number;
  models: number;
  /** The newest record's time (ISO). */
  newest: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "12:04" today, "3 Dec, 12:04" this year, "3 Dec 2025, 12:04" before; seconds when asked. */
export function whenLabel(iso: string, now: Date = new Date(), seconds = false): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const time = `${pad(t.getHours())}:${pad(t.getMinutes())}${seconds ? `:${pad(t.getSeconds())}` : ''}`;
  if (t.toDateString() === now.toDateString()) return time;
  const day = `${t.getDate()} ${MONTHS[t.getMonth()]}${t.getFullYear() === now.getFullYear() ? '' : ` ${t.getFullYear()}`}`;
  return `${day}, ${time}`;
}

/**
 * The sets among `records`, newest first, each with what it covers. Imports
 * and runs are labelled with their time; two that would read the same get
 * seconds too, and two in the same second a number: "(2)" for the later.
 */
export function resultSets(
  records: readonly BenchmarkRecord[],
  casesOf: (r: BenchmarkRecord) => readonly string[],
  now: Date = new Date(),
): ResultSet[] {
  const by = new Map<string, { name: string; kind: ResultSetKind; cases: Set<string>; models: Set<string>; newest: string; first: string }>();
  for (const r of records) {
    const key = resultSetKey(r);
    let s = by.get(key);
    if (!s) {
      s = { name: r.datasetName, kind: kindOf(r), cases: new Set(), models: new Set(), newest: '', first: r.createdAt };
      by.set(key, s);
    }
    for (const c of casesOf(r)) s.cases.add(c);
    s.models.add(recordModelKey(r));
    if (r.createdAt > s.newest) s.newest = r.createdAt;
    if (r.createdAt < s.first) s.first = r.createdAt;
  }
  const label = (s: { name: string; kind: ResultSetKind; first: string }, seconds: boolean) =>
    s.kind === 'other' ? s.name : `${s.name} · ${s.kind === 'run' ? 'run' : 'imported'} ${whenLabel(s.first, now, seconds)}`;
  const plain = new Map<string, number>();
  for (const s of by.values()) plain.set(label(s, false), (plain.get(label(s, false)) ?? 0) + 1);
  const labelled = [...by.entries()].map(([key, s]) => ({ key, s, label: label(s, (plain.get(label(s, false)) ?? 0) > 1) }));
  // Still the same (imported in the same second): number them in the order they came.
  const seen = new Map<string, number>();
  for (const x of [...labelled].sort((a, b) => a.s.first.localeCompare(b.s.first) || a.key.localeCompare(b.key))) {
    const n = (seen.get(x.label) ?? 0) + 1;
    seen.set(x.label, n);
    if (n > 1) x.label = `${x.label} (${n})`;
  }
  return labelled
    .map(({ key, s, label: l }) => ({
      key,
      name: s.name,
      label: l,
      kind: s.kind,
      cases: s.cases.size,
      models: s.models.size,
      newest: s.newest,
    }))
    .sort((a, b) => b.newest.localeCompare(a.newest) || a.label.localeCompare(b.label));
}

/**
 * What one result is a result for: task, model, case and (for encoders) the
 * measure. The case is keyed as the paired tests key it (casePairing), so two
 * files that each hold two or more models on the same case ids stay apart. A
 * re-export under another name replaces the earlier file only when each file
 * holds a single model (then the case keys are the plain ids).
 */
function resultOf(r: BenchmarkRecord, caseKey: (r: BenchmarkRecord, caseId: string) => string): string {
  const measure = r.foundation ? `${r.foundation.kind}/${r.foundation.metric}` : '';
  return [r.task, recordModelKey(r), caseKey(r, r.case.caseId), measure].join('\u0000');
}

export interface CountedResults {
  /** The newest result per model, case and measure, in stored order. */
  records: BenchmarkRecord[];
  /** Results left out: repeated ones for the same model and case (an earlier import, or a repeated row). */
  setAside: number;
  /** Of `setAside`, those from another (earlier) file than the result that counts. */
  fromOtherFile: number;
  /** Files whose shared case ids are counted separately (casePairing), sorted; empty when none. */
  splitFiles: readonly string[];
}

/** The results that count: the newest per model, case and measure (see the file comment). */
export function newestPerCase(records: readonly BenchmarkRecord[]): CountedResults {
  const caseKey = casePairing(records);
  const splitFiles = caseKey.files;
  const keys = records.map((r) => resultOf(r, caseKey));
  const last = new Map<string, number>();
  keys.forEach((k, i) => last.set(k, i));
  if (last.size === records.length) return { records: [...records], setAside: 0, fromOtherFile: 0, splitFiles };
  let fromOtherFile = 0;
  const kept = records.filter((r, i) => {
    const at = last.get(keys[i]!)!;
    if (at !== i && records[at]!.datasetName !== r.datasetName) fromOtherFile++;
    return at === i;
  });
  return { records: kept, setAside: records.length - kept.length, fromOtherFile, splitFiles };
}

const isAre = (n: number) => (n === 1 ? 'is' : 'are');

/**
 * What the page and the report say about the results left out: "3 repeated
 * results for the same model and case are left out: …". Repeated when they
 * are an earlier import of the same file or a row repeated within one file;
 * "from an earlier file" when another file's result replaced them.
 */
export function setAsideText(n: number, fromOtherFile = 0): string {
  const repeated = n - fromOtherFile;
  const rest = "each model's last result per case is used.";
  if (fromOtherFile === 0) return `${count(n, 'repeated result')} for the same model and case ${isAre(n)} left out: ${rest}`;
  if (repeated === 0)
    return `${count(n, 'result')} for the same model and case from an earlier file ${isAre(n)} left out: ${rest}`;
  return `${count(repeated, 'repeated result')} and ${fromOtherFile} from an earlier file, for the same model and case, are left out: ${rest}`;
}

/** "a.csv and b.csv", "a.csv, b.csv and c.csv". */
function listOf(names: readonly string[]): string {
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** What the page says when files share case ids (shown, never stored): the cases are counted separately. */
export function splitText(files: readonly string[]): string {
  return `Cases with the same id in ${listOf(files)} are counted separately.`;
}
