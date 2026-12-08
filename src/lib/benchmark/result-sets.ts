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
 * Which files count on the Leaderboard (countedRecords, issue #87): the files
 * chosen, by default the newest with two or more models per task; see the
 * Leaderboard section below. A saved comparison counts the files it is bound to.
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
import { caseIdsOf, casePairing, recordModelKey } from '../eval/compare-records';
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

/** What a set of results scored in the app (no import or run) is called. */
const SCORED_IN_APP = 'Scored in the app';

/**
 * The set a record belongs to: `import:<id>` for an import or run, else one
 * set per task for everything scored in the app (`name:<hash>`; scored one
 * case at a time, each record's dataset name is that case's file). No file
 * name, so a key may be stored.
 */
export function resultSetKey(r: BenchmarkRecord): string {
  const imp = importKeyOf(r);
  return imp ? `import:${imp}` : `name:${nameHash(`\u0000scored\u0000${r.task}`)}`;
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
  /** The tasks its results are for ('segmentation', 'classification', ...), sorted. */
  tasks: string[];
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
  const by = new Map<
    string,
    { name: string; kind: ResultSetKind; cases: Set<string>; models: Set<string>; tasks: Set<string>; newest: string; first: string }
  >();
  for (const r of records) {
    const key = resultSetKey(r);
    let s = by.get(key);
    if (!s) {
      const kind = kindOf(r);
      s = { name: kind === 'other' ? SCORED_IN_APP : r.datasetName, kind, cases: new Set(), models: new Set(), tasks: new Set(), newest: '', first: r.createdAt };
      by.set(key, s);
    }
    for (const c of casesOf(r)) s.cases.add(c);
    s.models.add(recordModelKey(r));
    s.tasks.add(r.task);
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
      tasks: [...s.tasks].sort(),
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

// ---------------------------------------------------------------- Leaderboard files

/*
 * Which files the Leaderboard counts (issues #87, #95). By default, for each
 * task, every file counts, except a file for which a newer file reports the
 * same model on some of the same cases: a re-import or a re-export replaces
 * the older file, and files that each hold other models (nnunet.csv, then
 * unet.csv) pair. A file left out that way is named on the page. Nothing is
 * stored until the person changes the files of a task in the dialog; from
 * then on that task counts what they chose, and a file added later for it is
 * offered ("Use it?"), never used on its own. A task with nothing chosen
 * always counts its default files.
 */

/** A file with what it reports: one entry per task, model and case. */
export interface LeaderboardFile extends ResultSet {
  covers: ReadonlySet<string>;
}

const coverKey = (r: BenchmarkRecord, caseId: string) => [r.task, recordModelKey(r), caseId].join('\u0000');

/** The stored results as files (imports, runs, and what was scored in the app), newest first. */
export function leaderboardFiles(records: readonly BenchmarkRecord[], now: Date = new Date()): LeaderboardFile[] {
  const covers = new Map<string, Set<string>>();
  for (const r of records) {
    const key = resultSetKey(r);
    let c = covers.get(key);
    if (!c) covers.set(key, (c = new Set()));
    for (const id of caseIdsOf(r)) c.add(coverKey(r, id));
  }
  return resultSets(records, caseIdsOf, now).map((s) => ({ ...s, covers: covers.get(s.key) ?? new Set<string>() }));
}

/** Whether a choice is needed: some task has results in more than one file. */
export function showsFileChoice(sets: readonly ResultSet[]): boolean {
  const seen = new Set<string>();
  for (const s of sets)
    for (const t of s.tasks) {
      if (seen.has(t)) return true;
      seen.add(t);
    }
  return false;
}

const overlaps = (a: ReadonlySet<string>, b: ReadonlySet<string>) => {
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const k of small) if (big.has(k)) return true;
  return false;
};

/** The files counted before any choice: every file no newer file replaces (same task, model and case). */
export function defaultFiles(sets: readonly LeaderboardFile[]): string[] {
  return sets.filter((s, i) => !sets.slice(0, i).some((newer) => overlaps(newer.covers, s.covers))).map((s) => s.key);
}

export interface ChosenResults extends CountedResults {
  /** Every result in the chosen files, repeated ones included (what the CSV and JSON export). */
  all: BenchmarkRecord[];
}

/** The results the Leaderboard counts: only the chosen files, then the newest per model and case. */
export function countedRecords(records: readonly BenchmarkRecord[], chosen: readonly string[]): ChosenResults {
  const keys = new Set(chosen);
  const all = records.filter((r) => keys.has(resultSetKey(r)));
  return { ...newestPerCase(all), all };
}

/**
 * What is kept per profile, once the person has chosen: the files chosen for
 * the tasks they changed, and every file shown then (keys only, no names).
 */
export interface FileChoice {
  chosen: string[];
  seen: string[];
}

/** A stored choice, or null when it is missing or not one. Anything that is not a set key is dropped. */
export function parseFileChoice(raw: string | null): FileChoice | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object') return null;
    const { chosen, seen } = v as Record<string, unknown>;
    if (!Array.isArray(chosen) || !Array.isArray(seen)) return null;
    return { chosen: chosen.filter(isResultSetKey), seen: seen.filter(isResultSetKey) };
  } catch {
    return null;
  }
}

export interface ResolvedChoice {
  /** The files counted now, newest first. */
  chosen: string[];
  /** Files added for a chosen task since the choice, that the default would count: offered ("Use it?"). */
  newer: string[];
  /** Files of tasks on their default that a newer file replaces: named on the page. */
  leftOut: string[];
}

/**
 * The files to count now. Tasks with chosen files count those, and a file
 * added since for the same task is offered; every other task counts its
 * default files.
 */
export function resolveFileChoice(sets: readonly LeaderboardFile[], stored: FileChoice | null): ResolvedChoice {
  const byKey = new Map(sets.map((s) => [s.key, s]));
  const tasksOf = (k: string) => byKey.get(k)?.tasks ?? [];
  const kept = stored ? sets.filter((s) => stored.chosen.includes(s.key)).map((s) => s.key) : [];
  const pinned = new Set(kept.flatMap(tasksOf));
  const onPinned = (k: string) => tasksOf(k).some((t) => pinned.has(t));
  const def = new Set(defaultFiles(sets));
  const seen = new Set(stored?.seen ?? []);
  const chosen = sets.filter((s) => kept.includes(s.key) || (def.has(s.key) && !onPinned(s.key))).map((s) => s.key);
  const newer = sets.filter((s) => def.has(s.key) && onPinned(s.key) && !kept.includes(s.key) && !seen.has(s.key)).map((s) => s.key);
  const leftOut = sets.filter((s) => !def.has(s.key) && !onPinned(s.key)).map((s) => s.key);
  return { chosen, newer, leftOut };
}

/**
 * What to store when the dialog is applied: the files of each task the person
 * changed from its default, or null when every task is on its default (then
 * nothing is stored, and later files count as the default says).
 */
export function choiceFromDialog(sets: readonly LeaderboardFile[], picked: readonly string[]): FileChoice | null {
  const def = new Set(defaultFiles(sets));
  const on = new Set(picked);
  const tasks = [...new Set(sets.flatMap((s) => s.tasks))];
  const changed = new Set(tasks.filter((t) => sets.some((s) => s.tasks.includes(t) && on.has(s.key) !== def.has(s.key))));
  if (changed.size === 0) return null;
  const chosen = sets.filter((s) => on.has(s.key) && s.tasks.some((t) => changed.has(t))).map((s) => s.key);
  return { chosen, seen: sets.map((s) => s.key) };
}

/** "Keep current": the offered files are marked seen and not offered again. */
export function keepFiles(choice: FileChoice, newer: readonly string[]): FileChoice {
  return { chosen: choice.chosen, seen: [...new Set([...choice.seen, ...newer])] };
}

/** "Use it": the offered files are added, and a chosen file one of them replaces (same model and cases) goes. */
export function adoptNewer(sets: readonly LeaderboardFile[], choice: FileChoice, newer: readonly string[]): FileChoice {
  const byKey = new Map(sets.map((s) => [s.key, s]));
  const added = newer.flatMap((k) => byKey.get(k) ?? []);
  const keep = choice.chosen.filter((k) => {
    const s = byKey.get(k);
    return !!s && !added.some((n) => overlaps(n.covers, s.covers));
  });
  const out = new Set([...newer, ...keep]);
  return { chosen: sets.filter((s) => out.has(s.key)).map((s) => s.key), seen: [...new Set([...choice.seen, ...sets.map((s) => s.key)])] };
}

/** "siteA.csv · imported 12:04 (2 models)" for each file, joined. */
function filesText(sets: readonly ResultSet[], keys: readonly string[]): string {
  const byKey = new Map(sets.map((s) => [s.key, s]));
  return listOf(
    keys.flatMap((k) => {
      const s = byKey.get(k);
      return s ? [`${s.label} (${count(s.models, 'model')})`] : [];
    })
  );
}

/** The line above the Leaderboard: "Counting results from siteA.csv · imported 12:04 (2 models)." */
export function countingText(sets: readonly ResultSet[], chosen: readonly string[]): string {
  return `Counting results from ${filesText(sets, chosen)}.`;
}

/** The notice when a file is added for a task whose files were chosen. */
export function newerText(sets: readonly ResultSet[], newer: readonly string[]): string {
  return `${newer.length === 1 ? 'A newer file was' : 'Newer files were'} added: ${filesText(sets, newer)}. Use ${newer.length === 1 ? 'it' : 'them'}?`;
}

/** A cover key's parts: task, model key ("name@version") and case id. */
function coverParts(k: string): { taskCase: string; model: string } {
  const [task = '', model = '', caseId = ''] = k.split('\u0000');
  const at = model.lastIndexOf('@');
  return { taskCase: `${task}\u0000${caseId}`, model: at > 0 ? model.slice(0, at) : model };
}

const modelList = (names: Iterable<string>) => listOf([...new Set(names)].sort((a, b) => a.localeCompare(b)));

/**
 * What the page says about default files a newer file replaces, with the
 * numbers: "An older file, old.csv · imported 12:04, is not counted: it
 * reports A and B on 24 cases, and a newer file reports them on 5 of these.
 * Choose Change to count it as well." The last sentence only when results of
 * the older file count nowhere (other cases, or another model).
 */
export function olderText(sets: readonly LeaderboardFile[], leftOut: readonly string[]): string {
  let lost = 0;
  const parts = leftOut.flatMap((key) => {
    const at = sets.findIndex((s) => s.key === key);
    const s = sets[at];
    if (!s) return [];
    const newer = sets.slice(0, at).filter((n) => overlaps(n.covers, s.covers));
    const cases = new Set<string>();
    const models = new Set<string>();
    const sharedCases = new Set<string>();
    const sharedModels = new Set<string>();
    let unshared = 0;
    for (const k of s.covers) {
      const { taskCase, model } = coverParts(k);
      cases.add(taskCase);
      models.add(model);
      if (newer.some((n) => n.covers.has(k))) {
        sharedCases.add(taskCase);
        sharedModels.add(model);
      } else unshared++;
    }
    if (unshared > 0) lost++;
    const n = cases.size;
    const k = sharedCases.size;
    const same = sharedModels.size === models.size ? (models.size === 1 ? 'it' : 'them') : modelList(sharedModels);
    const where = k === n ? (n === 1 ? 'on the same case' : `on all ${n}`) : `on ${k} of these`;
    const who = newer.length === 1 ? 'a newer file reports' : 'newer files report';
    return [{ label: s.label, body: `reports ${modelList(models)} on ${count(n, 'case')}, and ${who} ${same} ${where}.` }];
  });
  if (parts.length === 0) return '';
  const head =
    parts.length === 1
      ? `An older file, ${parts[0]!.label}, is not counted: it ${parts[0]!.body}`
      : `Older files are not counted. ${parts.map((p) => `${p.label} ${p.body}`).join(' ')}`;
  return lost === 0 ? head : `${head} Choose Change to count ${lost === 1 && parts.length === 1 ? 'it' : 'them'} as well.`;
}
