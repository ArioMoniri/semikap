/**
 * A frozen comparison (issue #97, UX spec PR 18): what it was computed from,
 * pinned so that editing or re-importing results never changes it silently.
 *
 * Freezing records:
 * - the exact results, by record id, and a SHA-256 over their contents;
 * - each results file (import or run, lib/benchmark/result-sets.ts) the
 *   results came from: its key, how many results and a SHA-256 of them, so a
 *   change can be named file by file;
 * - the models (weights hash, or name@version for imported results);
 * - the reference set of the scored cases (case list and labels), as the
 *   bundle's reference-lock.json holds it (salted pseudonyms, as every export);
 * - the active label list's name and a SHA-256 of it, when there is one;
 * - the analysis settings behind the verdict, and their SHA-256;
 * - the results that count (each model's newest per case), pseudonymised as
 *   the bundle's records.json holds them: their SHA-256, and the reference
 *   set is fingerprinted on them alone, as the bundle's reference-lock.json;
 * - the verdict and its evidence (the statistics) at the frozen settings,
 *   and their SHA-256: the bundle carries these numbers, and a comparison
 *   whose results are now computed differently says so.
 *
 * Hashes are SHA-256 over canonical JSON (keys sorted), as the dataset store
 * hashes a version (lib/datasets/store.ts contentHash). Everything is
 * computed and kept on the device. Pure apart from WebCrypto;
 * tests/freeze.test.ts.
 */

import type { BenchmarkRecord } from './types';
import type { Comparison } from './comparisons';
import type { LabelList } from '../labels/lists';
import type { Adjustment } from '../stats/paired-t';
import { comparisonModelHashes } from './definition';
import { newestPerCase, resultSetKey } from './result-sets';
import { scoredCasesDataset } from './bundle';
import { sanitizeForExport } from './export-privacy';
import { computeDatasetLockV2 } from '../datasets/lock';
import { sha256Hex } from '../monitor/audit-log';
import { answerReport, type Answer } from './answer';
import { pairedAtDefaults } from './comparison-verdict';
import { exportStudyDate } from '../datasets/dicom-manifest';
import { pairedOptions, summarizeOptions } from '../ui/options-summary';
import { metricInfo } from './verdict';
import { pushTo } from '../collections/group';

/** The analysis settings that produce the verdict (the paired comparison's options). */
export interface ComparisonSettings {
  metric: string;
  mode: 'all-pairs' | 'vs-baseline';
  /** The baseline model in vs-baseline mode ('' for all pairs). */
  baseline: string;
  adjust: Adjustment;
  alpha: number;
  /** Equivalence (or non-inferiority) margin; 0 is off. */
  margin: number;
  /** Models left out of the paired comparison. */
  excluded: string[];
}

/** The settings before anything is changed; the metric is the task's default. */
export const DEFAULT_SETTINGS: ComparisonSettings = {
  metric: '',
  mode: 'all-pairs',
  baseline: '',
  adjust: 'holm',
  alpha: 0.05,
  margin: 0,
  excluded: [],
};

/** One results file a frozen comparison read. */
export interface PinnedFile {
  /** Its result-set key (`import:<id>` or `name:<hash>`): no file name. */
  key: string;
  records: number;
  sha256: string;
}

/** The reference set of the scored cases: as reference-lock.json in the bundle. */
export interface ReferenceIdentity {
  caseCount: number;
  fingerprint: string;
  caseListSha256: string;
  labelsSha256: string;
}

/** The label list a group of pinned results was scored with (lib/labels/stamp.ts). */
export interface PinnedLabelList {
  /** The list's id, or null when the results were scored with no list. */
  labelListId: string | null;
  /** Hash of the list's labels when they were scored. */
  labelSchemaHash?: string;
  /** The list's name at the freeze, when it was still kept. */
  name?: string;
  records: number;
}

export interface FrozenState {
  at: string;
  /** The benchmark definition's id, as the bundle names it. */
  definitionId: string;
  /** Every result it was frozen with, by id, sorted. */
  recordIds: string[];
  /** SHA-256 over every pinned result's contents, in id order. */
  inputsSha256: string;
  files: PinnedFile[];
  modelHashes: string[];
  reference?: ReferenceIdentity;
  /** The label list each pinned result was scored with, grouped by list and version. */
  labelLists: PinnedLabelList[];
  /** Pinned results stored before label lists were recorded on results. */
  unstampedRecords: number;
  /** SHA-256 over every pinned result's id and label-list stamp, in id order. */
  labelStampsSha256: string;
  settings: ComparisonSettings;
  settingsSha256: string;
  /** SHA-256 of the results that count, pseudonymised as the bundle's records.json ({@link recordsSha256}). */
  countedSha256: string;
  /** The verdict and its evidence at the frozen settings: what the bundle's statistics.json holds. */
  statistics: ComparisonStatistics;
  /** SHA-256 of `statistics` ({@link statisticsSha256}). */
  outputsSha256: string;
}

/** One line of a comparison's freeze history. */
export interface FreezeEvent {
  at: string;
  what: 'frozen' | 'unfrozen';
  definitionId: string;
  inputsSha256: string;
  settingsSha256: string;
}

/** JSON with sorted keys at every depth; NaN and ±Infinity are kept as strings, so they hash too. */
function canonical(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (typeof v === 'number') return Number.isFinite(v) ? JSON.stringify(v) : JSON.stringify(String(v));
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** A value as JSON stores it (NaN and ±Infinity become null, undefined goes), so a stored or written copy hashes the same. */
const asStored = (v: unknown): unknown => JSON.parse(JSON.stringify(v) ?? 'null');

const byId = (a: BenchmarkRecord, b: BenchmarkRecord) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * SHA-256 of some results' contents as they are stored (NDJSON: NaN and
 * ±Infinity read back as null), whatever order they come in, so the results
 * in memory at the freeze and the same results read back after a reload agree.
 */
function contentSha256(records: readonly BenchmarkRecord[]): Promise<string> {
  return sha256Hex(canonical(asStored([...records].sort(byId))));
}

type Stamp = { labelListId: string | null; labelSchemaHash?: string };

/** A result's label-list stamp, or null when it carries none (stored before stamps). */
function stampOf(r: BenchmarkRecord): Stamp | null {
  if (r.labelListId === undefined) return null;
  return { labelListId: r.labelListId, ...(r.labelSchemaHash ? { labelSchemaHash: r.labelSchemaHash } : {}) };
}

const stampKey = (s: Stamp) => `${s.labelListId ?? ''}:${s.labelSchemaHash ?? ''}`;

/** SHA-256 over each result's id and stamp: what label lists the pinned results were scored with. */
function stampsSha256(records: readonly BenchmarkRecord[]): Promise<string> {
  return sha256Hex(canonical([...records].sort(byId).map((r) => [r.id, stampOf(r)])));
}

function labelListsOf(
  records: readonly BenchmarkRecord[],
  lists: readonly LabelList[]
): { labelLists: PinnedLabelList[]; unstampedRecords: number } {
  const by = new Map<string, PinnedLabelList>();
  let unstampedRecords = 0;
  for (const r of records) {
    const s = stampOf(r);
    if (!s) {
      unstampedRecords++;
      continue;
    }
    const g = by.get(stampKey(s));
    if (g) g.records++;
    else {
      const name = s.labelListId === null ? undefined : lists.find((l) => l.id === s.labelListId)?.schema.name;
      by.set(stampKey(s), { ...s, ...(name ? { name } : {}), records: 1 });
    }
  }
  const labelLists = [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, g]) => g);
  return { labelLists, unstampedRecords };
}

export function settingsSha256(s: ComparisonSettings): Promise<string> {
  return sha256Hex(canonical(s));
}

/** The statistics a frozen comparison's verdict came from: no case or patient ids. */
export interface ComparisonStatistics {
  settings: ComparisonSettings;
  verdict: ReturnType<typeof answerReport> | null;
  /** Each headline measure for the verdict's pair: means, difference, interval and p. */
  measures: Array<{
    metric: string;
    role: 'primary' | 'context';
    chip: string;
    a: string;
    b: string;
    n: number;
    unit: 'case' | 'patient';
    units: number;
    meanA: number;
    meanB: number;
    meanDiff: number;
    ciLow: number;
    ciHigh: number;
    ciLevel: number;
    p: number;
    pRaw: number;
    correction: string;
    family: number;
    significant: boolean;
  }>;
}

/** The statistics of a comparison's answer, as the bundle's statistics.json holds them. */
export function comparisonStatistics(answer: Answer | null, settings: ComparisonSettings): ComparisonStatistics {
  return {
    settings,
    verdict: answer ? answerReport(answer) : null,
    measures: (answer?.verdict.perMetric ?? []).map((m) => {
      const e = m.evidence;
      return {
        metric: m.metric.key,
        role: m.role,
        chip: m.chip,
        a: e.aId,
        b: e.bId,
        n: e.n,
        unit: e.unit,
        units: e.units,
        meanA: e.meanA,
        meanB: e.meanB,
        meanDiff: e.meanDiff,
        ciLow: e.ciLow,
        ciHigh: e.ciHigh,
        ciLevel: e.ciLevel,
        p: e.p,
        pRaw: e.pRaw,
        correction: e.correction,
        family: e.family,
        significant: e.significant,
      };
    }),
  };
}

/** The statistics of the results that count, at these settings (as the list and the page compute them). */
export function statisticsAt(counted: readonly BenchmarkRecord[], settings: ComparisonSettings): ComparisonStatistics {
  return comparisonStatistics(pairedAtDefaults(counted, settings), settings);
}

/** SHA-256 of statistics (canonical JSON of the value as stored): what statistics.json is checked against. */
export function statisticsSha256(s: unknown): Promise<string> {
  return sha256Hex(canonical(asStored(s)));
}

/**
 * SHA-256 of exported (pseudonymised) results, as records.json holds them:
 * in id order, study dates as the year and month (so a bundle with full dates
 * checks the same).
 */
export function recordsSha256(records: readonly unknown[]): Promise<string> {
  const rows = (asStored(records) as Array<Record<string, unknown>>).map((r) => {
    const c = r['case'] as Record<string, unknown> | undefined;
    const meta = c?.['meta'] as Record<string, unknown> | undefined;
    if (!c || !meta || typeof meta['studyDate'] !== 'string') return r;
    const { studyDate, ...rest } = meta;
    const date = exportStudyDate(studyDate as string);
    return { ...r, case: { ...c, meta: { ...rest, ...(date ? { studyDate: date } : {}) } } };
  });
  const id = (r: Record<string, unknown>) => String(r['id']);
  return sha256Hex(canonical(rows.sort((a, b) => (id(a) < id(b) ? -1 : id(a) > id(b) ? 1 : 0))));
}

/** Whether the results that count still give the frozen statistics (false: computed differently now). */
export async function outputsCheck(frozen: FrozenState, counted: readonly BenchmarkRecord[]): Promise<boolean> {
  return (await statisticsSha256(statisticsAt(counted, frozen.settings))) === frozen.outputsSha256;
}

async function filesOf(records: readonly BenchmarkRecord[]): Promise<PinnedFile[]> {
  const by = new Map<string, BenchmarkRecord[]>();
  for (const r of records) {
    const k = resultSetKey(r);
    pushTo(by, k, r);
  }
  const out = await Promise.all([...by].map(async ([key, rs]) => ({ key, records: rs.length, sha256: await contentSha256(rs) })));
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export interface FreezeInput {
  comparison: Comparison;
  /** Every result the comparison is bound to (of them, each model's newest per case counts). */
  records: readonly BenchmarkRecord[];
  settings: ComparisonSettings;
  /** The profile's salt: the reference set is fingerprinted on the pseudonymised cases, as the bundle's. */
  salt: string;
  /** The profile's label lists, to name the lists the results were scored with. */
  labelLists?: readonly LabelList[];
  now: string;
  definitionId: string;
}

/** What a comparison is frozen with. */
export async function freezeState(input: FreezeInput): Promise<FrozenState> {
  const { records } = input;
  const settings = { ...input.settings, excluded: [...input.settings.excluded].sort() };
  // The reference set and the counted hash are of the results that count, as the bundle holds them.
  const counted = newestPerCase(records).records;
  const clean = await sanitizeForExport(counted, null, { salt: input.salt });
  let reference: ReferenceIdentity | undefined;
  try {
    const { dataset, fileHashes } = scoredCasesDataset(clean.records);
    const lock = await computeDatasetLockV2(dataset, fileHashes, input.now);
    reference = { caseCount: lock.caseCount, fingerprint: lock.fingerprint, caseListSha256: lock.caseListSha256, labelsSha256: lock.labelsSha256 };
  } catch {
    // Two cases with one id: no reference lock (the bundle says the same).
  }
  const statistics = statisticsAt(counted, settings);
  return {
    at: input.now,
    definitionId: input.definitionId,
    recordIds: records.map((r) => r.id).sort(),
    inputsSha256: await contentSha256(records),
    files: await filesOf(records),
    modelHashes: comparisonModelHashes(input.comparison.models, records).sort(),
    ...(reference ? { reference } : {}),
    ...labelListsOf(records, input.labelLists ?? []),
    labelStampsSha256: await stampsSha256(records),
    settings,
    settingsSha256: await settingsSha256(settings),
    countedSha256: await recordsSha256(clean.records),
    statistics,
    outputsSha256: await statisticsSha256(statistics),
  };
}

export interface InputsCheck {
  /** Every pinned result is there with the same contents. */
  same: boolean;
  /** Pinned results no longer stored. */
  missing: number;
  /** Keys of the files whose pinned results changed or went. */
  changedFiles: string[];
  /** Some pinned results now carry a label list (or version) none of them was frozen with. */
  labelListChanged: boolean;
}

/** Whether a frozen comparison's results are still exactly what it was frozen with. */
export async function inputsCheck(frozen: FrozenState, records: readonly BenchmarkRecord[]): Promise<InputsCheck> {
  const ids = new Set(frozen.recordIds);
  const found = records.filter((r) => ids.has(r.id));
  const missing = ids.size - new Set(found.map((r) => r.id)).size;
  if (missing === 0 && found.length === ids.size && (await contentSha256(found)) === frozen.inputsSha256)
    return { same: true, missing: 0, changedFiles: [], labelListChanged: false };
  const now = new Map((await filesOf(found)).map((f) => [f.key, f]));
  const changedFiles = frozen.files
    .filter((f) => {
      const n = now.get(f.key);
      return !n || n.sha256 !== f.sha256 || n.records !== f.records;
    })
    .map((f) => f.key);
  const pinned = new Set(frozen.labelLists.map(stampKey));
  const labelListChanged = found.some((r) => {
    const s = stampOf(r);
    return s !== null && !pinned.has(stampKey(s));
  });
  return { same: false, missing, changedFiles, labelListChanged };
}

const upper = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * The frozen settings in words, as the Statistics tab says them: "Overlap
 * (Dice) · all pairs · Holm correction · α 0.05 · equivalence
 * off", and any model left out. `names` maps model ids to their names.
 */
export function settingsText(s: ComparisonSettings, names: ReadonlyMap<string, string> = new Map()): string {
  const m = metricInfo(s.metric, s.metric || 'the default measure', true);
  const name = (id: string) => names.get(id) ?? id;
  const words = summarizeOptions(
    pairedOptions({
      metric: s.metric,
      metricLabel: upper(m.technical ? `${m.plain} (${m.technical})` : m.plain),
      defaultMetric: s.metric,
      mode: s.mode,
      baseline: name(s.baseline),
      adjust: s.adjust,
      alpha: s.alpha,
      margin: s.margin,
    })
  ).summary;
  return s.excluded.length ? `${words} · left out: ${s.excluded.map(name).join(', ')}` : words;
}

/** A frozen comparison now: are its results the frozen ones, and do they still give the frozen statistics? */
export interface FrozenCheck {
  inputs: InputsCheck;
  /** The results that count give the frozen statistics (true when the inputs changed: that is said instead). */
  outputsSame: boolean;
}

/**
 * Check a frozen comparison against the stored results (`records`, every
 * stored one) and the results that count for it now (`counted`). Run it only
 * once the stored results have been read: before that, none are found.
 */
export async function frozenCheck(
  frozen: FrozenState,
  records: readonly BenchmarkRecord[],
  counted: readonly BenchmarkRecord[]
): Promise<FrozenCheck> {
  const inputs = await inputsCheck(frozen, records);
  return { inputs, outputsSame: !inputs.same || (await outputsCheck(frozen, counted)) };
}

/** What the comparisons list says beside "Frozen", or null when all is as frozen. */
export function frozenNote(check: FrozenCheck | null): string | null {
  if (!check) return null;
  if (!check.inputs.same) return 'results changed';
  if (!check.outputsSame) return 'computed differently now';
  return null;
}

/** What changed between two freezes of one comparison, in a line. */
export function historyChange(before: FreezeEvent, after: FreezeEvent): string {
  const inputs = before.inputsSha256 !== after.inputsSha256;
  const settings = before.settingsSha256 !== after.settingsSha256;
  if (inputs && settings) return 'Inputs and settings changed since the freeze before.';
  if (inputs) return 'Inputs changed since the freeze before.';
  if (settings) return 'Settings changed since the freeze before.';
  return 'Same inputs and settings as the freeze before.';
}

const isStr = (v: unknown): v is string => typeof v === 'string';
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function isSettings(v: unknown): v is ComparisonSettings {
  const s = v as Partial<ComparisonSettings> | null;
  return (
    !!s &&
    isStr(s.metric) &&
    (s.mode === 'all-pairs' || s.mode === 'vs-baseline') &&
    isStr(s.baseline) &&
    (s.adjust === 'holm' || s.adjust === 'bh' || s.adjust === 'none') &&
    num(s.alpha) &&
    num(s.margin) &&
    strings(s.excluded)
  );
}

function isStatistics(v: unknown): v is ComparisonStatistics {
  const s = v as Partial<ComparisonStatistics> | null;
  return !!s && typeof s === 'object' && isSettings(s.settings) && Array.isArray(s.measures) && (s.verdict === null || typeof s.verdict === 'object');
}

/** A stored value that is a well-formed freeze. */
export function isFrozenState(v: unknown): v is FrozenState {
  const f = v as Partial<FrozenState> | null;
  if (!f || typeof f !== 'object') return false;
  const ref = f.reference as Partial<ReferenceIdentity> | undefined;
  return (
    isStr(f.at) &&
    isStr(f.definitionId) &&
    strings(f.recordIds) &&
    isStr(f.inputsSha256) &&
    Array.isArray(f.files) &&
    f.files.every((x: Partial<PinnedFile>) => !!x && isStr(x.key) && num(x.records) && isStr(x.sha256)) &&
    strings(f.modelHashes) &&
    (ref === undefined || (num(ref.caseCount) && isStr(ref.fingerprint) && isStr(ref.caseListSha256) && isStr(ref.labelsSha256))) &&
    Array.isArray(f.labelLists) &&
    f.labelLists.every(
      (g: Partial<PinnedLabelList>) =>
        !!g &&
        (g.labelListId === null || isStr(g.labelListId)) &&
        (g.labelSchemaHash === undefined || isStr(g.labelSchemaHash)) &&
        (g.name === undefined || isStr(g.name)) &&
        num(g.records)
    ) &&
    num(f.unstampedRecords) &&
    isStr(f.labelStampsSha256) &&
    isSettings(f.settings) &&
    isStr(f.settingsSha256) &&
    isStr(f.countedSha256) &&
    isStatistics(f.statistics) &&
    isStr(f.outputsSha256)
  );
}

export function isFreezeEvent(v: unknown): v is FreezeEvent {
  const e = v as Partial<FreezeEvent> | null;
  return (
    !!e &&
    isStr(e.at) &&
    (e.what === 'frozen' || e.what === 'unfrozen') &&
    isStr(e.definitionId) &&
    isStr(e.inputsSha256) &&
    isStr(e.settingsSha256)
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "8 Dec 2026", local time: the Frozen chip. */
export function frozenDay(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "8 Dec 2026, 12:04", local time: a line of the history. */
export function frozenTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${frozenDay(iso)}, ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
