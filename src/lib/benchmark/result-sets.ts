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
 * Which results count (newestPerCase): one result per model, case and
 * measure, the newest. Results are stored in the order they were added, so
 * the newest is the last. The verdict, the paired tests, the case means and
 * the case and run counts all read the same records; older results for the
 * same model and case stay stored and exported, and the page says how many
 * were left out.
 *
 * Pure; tests/result-sets.test.ts.
 */

import type { BenchmarkRecord } from './types';
import { recordModelKey } from '../eval/compare-records';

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

/** The set a record belongs to: its dataset name, and its import or run when known. */
export function resultSetKey(r: BenchmarkRecord): string {
  const imp = importKeyOf(r);
  return imp ? `import:${imp}|${r.datasetName}` : `name|${r.datasetName}`;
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
 * seconds too.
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
  return [...by.entries()]
    .map(([key, s]) => ({
      key,
      name: s.name,
      label: label(s, (plain.get(label(s, false)) ?? 0) > 1),
      kind: s.kind,
      cases: s.cases.size,
      models: s.models.size,
      newest: s.newest,
    }))
    .sort((a, b) => b.newest.localeCompare(a.newest) || a.label.localeCompare(b.label));
}

/** What one result is a result for: task, model, case and (for encoders) the measure. */
function resultOf(r: BenchmarkRecord): string {
  const measure = r.foundation ? `${r.foundation.kind}/${r.foundation.metric}` : '';
  return `${r.task}\u0000${recordModelKey(r)}\u0000${r.case.caseId}\u0000${measure}`;
}

export interface CountedResults {
  /** The newest result per model, case and measure, in stored order. */
  records: BenchmarkRecord[];
  /** Older results for the same model and case, left out. */
  setAside: number;
}

/** The results that count: the newest per model, case and measure (see the file comment). */
export function newestPerCase(records: readonly BenchmarkRecord[]): CountedResults {
  const last = new Map<string, number>();
  records.forEach((r, i) => last.set(resultOf(r), i));
  if (last.size === records.length) return { records: [...records], setAside: 0 };
  const kept = records.filter((r, i) => last.get(resultOf(r)) === i);
  return { records: kept, setAside: records.length - kept.length };
}
