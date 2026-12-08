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
 * - the analysis settings behind the verdict, and their SHA-256.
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
import { resultSetKey } from './result-sets';
import { scoredCasesDataset } from './bundle';
import { sanitizeForExport } from './export-privacy';
import { computeDatasetLockV2 } from '../datasets/lock';
import { sha256Hex } from '../monitor/audit-log';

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

const byId = (a: BenchmarkRecord, b: BenchmarkRecord) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** SHA-256 of some results' contents, whatever order they come in. */
function contentSha256(records: readonly BenchmarkRecord[]): Promise<string> {
  return sha256Hex(canonical([...records].sort(byId)));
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

async function filesOf(records: readonly BenchmarkRecord[]): Promise<PinnedFile[]> {
  const by = new Map<string, BenchmarkRecord[]>();
  for (const r of records) {
    const k = resultSetKey(r);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const out = await Promise.all([...by].map(async ([key, rs]) => ({ key, records: rs.length, sha256: await contentSha256(rs) })));
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

export interface FreezeInput {
  comparison: Comparison;
  /** Every result the comparison is bound to. */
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
  const { records, settings } = input;
  const clean = await sanitizeForExport(records, null, { salt: input.salt });
  let reference: ReferenceIdentity | undefined;
  try {
    const { dataset, fileHashes } = scoredCasesDataset(clean.records);
    const lock = await computeDatasetLockV2(dataset, fileHashes, input.now);
    reference = { caseCount: lock.caseCount, fingerprint: lock.fingerprint, caseListSha256: lock.caseListSha256, labelsSha256: lock.labelsSha256 };
  } catch {
    // Two cases with one id: no reference lock (the bundle says the same).
  }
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
    settings: { ...settings, excluded: [...settings.excluded].sort() },
    settingsSha256: await settingsSha256({ ...settings, excluded: [...settings.excluded].sort() }),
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
    isStr(f.settingsSha256)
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
