/**
 * Label statistics across the cases of a result set (#134): how often each
 * label occurs, how its size varies, which cases are outliers, and which
 * labels occur together. Pure; works from stored results only
 * (`BenchmarkRecord.segmentation[]`), never from a mask.
 *
 * Conventions (the UI states the same in words):
 *
 * - Source. `REFERENCE` uses the reference volumes (`refVolumeMl`,
 *   `refVoxels`); a model key (`name@version`) uses that model's predicted
 *   volumes (`predVolumeMl`, `predVoxels`).
 * - Cases. A case is counted once, whatever number of models scored it: cases
 *   are matched by the record's pseudonymous case key (`case.caseKey`, see
 *   lib/agreement/case-key.ts) and, for records without one, by the case id
 *   the comparison shows (`casePairing`: "case001 · siteB.csv" when two files
 *   share case ids). For the reference, the first record of a case with a
 *   value gives it (`refConflicts` counts cases whose models' records give
 *   another); for a model, the model's last record of the case.
 * - Labels. A label is its name: `namer` gives the name a record's own label
 *   list has for a value, else it is "Label <value>". Result sets whose lists
 *   number the same label differently are merged by name.
 * - Present. A row says the label is present when its volume (voxels, or mL
 *   when voxels are not stored) is above 0. A row with no stored volume at all
 *   (scores imported from a file) is `noValue`: neither present nor absent,
 *   and left out of the share. "Share" is present over `known`, the cases
 *   with results minus those; a case with no row for a label counts as not
 *   having it.
 * - Unit. mL when any row of the label has mL. Rows of such a label that have
 *   voxels but no mL count for the share but have no size (`lackingMl`). A
 *   label with no mL in any row is in voxels; voxel sizes may then differ
 *   between cases. A row with 0 voxels is 0 mL.
 * - Percentiles and quartiles. Linear interpolation between the two nearest
 *   ranks (as `quantile` in lib/plots/kit.ts: numpy's default, "type 7"), over
 *   the cases with a size. The 10th and 90th percentile need
 *   PERCENTILE_MIN_CASES of them (NaN below).
 * - Outliers. A case with a size below Q1 − 1.5 × IQR or above Q3 + 1.5 × IQR
 *   of the label's sizes (Tukey's fences) and also below half or above twice
 *   the label's median, so a tight label is not flagged. Needs
 *   OUTLIER_MIN_CASES sizes.
 * - Co-occurrence. Row-conditional: of the cases with label A, the share that
 *   also have label B. The diagonal is the present count of A.
 *
 * Cost: one pass over the records per source, memoised on the records array's
 * identity, the source and the namer, so a re-render with the same array
 * costs nothing.
 */
import { casePairing, recordModelKey } from '../eval/compare-records';
import type { BenchmarkRecord } from '../benchmark/types';
import type { LabelList } from '../labels/lists';
import type { ChartTable } from '../plots/kit';
import { count } from '../ui/format';

/** The source that reads the reference volumes; any other source is a model key (`name@version`). */
export const REFERENCE = 'reference';

/** Cases with a size needed before the outlier rule applies. */
export const OUTLIER_MIN_CASES = 4;

/** Cases with a size needed before the 10th and 90th percentile are given. */
export const PERCENTILE_MIN_CASES = 10;

export type SizeUnit = 'mL' | 'voxels';

/** The name a record's own label list gives a label value; undefined when it has none. */
export type LabelNamer = (record: BenchmarkRecord, value: number) => string | undefined;

export interface CaseValue {
  /** The case id as the comparison shows it. */
  caseId: string;
  value: number;
}

export interface LabelRow {
  /** The label's name, its identity across result sets. */
  name: string;
  /** The smallest label value seen under this name (for the order of rows). */
  label: number;
  unit: SizeUnit;
  /** Cases with segmentation results for the source. */
  cases: number;
  /** Cases with results whose volume for this label is known: cases − noValue. */
  known: number;
  /** Cases where the label's volume is above 0. */
  present: number;
  /** present / known; NaN when no case has a known volume. */
  share: number;
  /** Rows of this label with no stored volume (neither present nor absent). */
  noValue: number;
  /** In an mL label: rows with voxels above 0 but no mL (present, no size). */
  lackingMl: number;
  /** Present cases with a size in `unit`, in case order. */
  sizes: CaseValue[];
  median: number;
  /** NaN with fewer than PERCENTILE_MIN_CASES sizes. */
  p10: number;
  p90: number;
  q1: number;
  q3: number;
  min: number;
  max: number;
  /** Tukey's fences [low, high]; null with fewer than OUTLIER_MIN_CASES sizes. */
  fences: [number, number] | null;
  /** Sizes beyond the fences and outside half to twice the median, in case order. */
  outliers: CaseValue[];
}

export interface LabelSummary {
  source: string;
  /** Cases with segmentation results for the source. */
  cases: number;
  /** One row per label name, by label value then name. */
  labels: LabelRow[];
  /** Case ids that are an outlier for at least one label, in case order. */
  outlierCases: string[];
  /** Reference only: cases whose records give different reference volumes (the first is used). */
  refConflicts: number;
}

export interface CoOccurrence {
  /** Label names, as the summary's rows. */
  labels: string[];
  /** both[i][j]: cases with labels i and j present; both[i][i] is i's present count. */
  both: number[][];
  /** share[i][j] = both[i][j] / both[i][i]; null for a label present in no case. */
  share: (number | null)[][];
}

export interface LabelPair {
  from: string;
  to: string;
  /** Of the `of` cases with `from`, `both` also have `to`. */
  both: number;
  of: number;
  share: number;
}

/**
 * One label's volumes, indexed by case: voxels and mL (NaN when not stored).
 * A case with no row for the label has no entry (undefined). Plain arrays,
 * not an object per row, so 50,000 records leave little garbage.
 */
interface Sizes {
  name: string;
  label: number;
  vox: number[];
  ml: number[];
}

interface CaseTable {
  ids: string[];
  /** Per label, in row order. */
  sizes: Sizes[];
  refConflicts: number;
}

const isSeg = (r: BenchmarkRecord) => r.task === 'segmentation' && (r.segmentation?.length ?? 0) > 0;
const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);

/** No label list: every label is "Label <value>". */
const noNames: LabelNamer = () => undefined;

/** A namer from the profile's label lists: each record is named by its own list (`labelListId`); blank names are skipped. */
export function namerFromLists(lists: readonly Pick<LabelList, 'id' | 'schema'>[]): LabelNamer {
  const byId = new Map(
    lists.map((l) => [l.id, new Map(l.schema.labels.filter((x) => x.name.trim()).map((x) => [x.value, x.name.trim()]))])
  );
  return (r, value) => (r.labelListId ? byId.get(r.labelListId)?.get(value) : undefined);
}

/** Model keys with segmentation results, in record order. */
export function labelSources(records: readonly BenchmarkRecord[]): string[] {
  const out = new Set<string>();
  for (const r of records) if (isSeg(r)) out.add(recordModelKey(r));
  return [...out];
}

/** Per case (counted once), each label's volumes from the source. Linear in the records. */
function caseTable(records: readonly BenchmarkRecord[], source: string, namer: LabelNamer): CaseTable {
  const seg = records.filter(isSeg);
  // One file cannot have case ids that another file shares: the id is the shown id (casePairing's rule), at no cost.
  const oneFile = seg.every((r) => r.datasetName === seg[0]!.datasetName);
  const shown = oneFile ? null : casePairing(seg);
  const display = shown ? seg.map((r) => shown(r, r.case.caseId)) : seg.map((r) => r.case.caseId);
  // A shown id that some record keys: records of that id without a key join it.
  const keyed = new Map<string, string>();
  seg.forEach((r, i) => {
    if (r.case.caseKey && !keyed.has(display[i]!)) keyed.set(display[i]!, r.case.caseKey);
  });
  // Case index by case key, and by shown id for records without one.
  const atKey = new Map<string, number>();
  const atId = new Map<string, number>();
  const ids: string[] = [];
  const byName = new Map<string, Sizes>();
  const conflicted = new Set<number>();
  const fromModel = source !== REFERENCE;
  seg.forEach((r, i) => {
    if (fromModel && recordModelKey(r) !== source) return;
    const key = r.case.caseKey ?? keyed.get(display[i]!);
    const at = key ? atKey : atId;
    const id = key ?? display[i]!;
    let c = at.get(id);
    if (c === undefined) {
      at.set(id, (c = ids.length));
      ids.push(display[i]!);
    }
    for (const s of r.segmentation!) {
      const name = namer(r, s.label) ?? `Label ${s.label}`;
      let t = byName.get(name);
      if (!t) byName.set(name, (t = { name, label: s.label, vox: [], ml: [] }));
      else if (s.label < t.label) t.label = s.label;
      const vox = fromModel ? s.predVoxels : s.refVoxels;
      const ml = fromModel ? s.predVolumeMl : s.refVolumeMl;
      if (fromModel || t.vox[c] === undefined) {
        t.vox[c] = finite(vox) ? vox : NaN;
        t.ml[c] = finite(ml) ? ml : NaN;
        continue;
      }
      // The reference: the first record with a value gives it; later ones fill gaps, and a different value is counted.
      const [v0, m0] = [t.vox[c]!, t.ml[c]!];
      if (finite(vox)) {
        if (!Number.isFinite(v0)) t.vox[c] = vox;
        else if (vox !== v0) conflicted.add(c);
      }
      if (finite(ml)) {
        if (!Number.isFinite(m0)) t.ml[c] = ml;
        else if (Math.abs(ml - m0) > 1e-9 * Math.max(1, Math.abs(m0))) conflicted.add(c);
      }
    }
  });
  const sizes = [...byName.values()].sort((a, b) => a.label - b.label || a.name.localeCompare(b.name));
  return { ids, sizes, refConflicts: fromModel ? 0 : conflicted.size };
}

/**
 * The p-th quantile of values already sorted ascending: the same rule and
 * arithmetic as `quantile` in lib/plots/kit.ts (linear interpolation between
 * the two nearest ranks, numpy's default), without sorting again for each p.
 * tests/label-stats.test.ts checks the two agree. NaN when there are none.
 */
export function sortedQuantile(sorted: ArrayLike<number>, p: number): number {
  const n = sorted.length;
  if (n === 0) return Number.NaN;
  const at = (n - 1) * Math.min(1, Math.max(0, p));
  const lo = Math.floor(at);
  const [a, b] = [sorted[lo]!, sorted[Math.min(n - 1, lo + 1)]!];
  const t = at - lo;
  return t >= 0.5 ? b - (b - a) * (1 - t) : a + (b - a) * t;
}

/** Whether a case's row says the label is there: true, false, or null when no volume is stored. */
function presence(t: Sizes, c: number): boolean | null {
  const vox = t.vox[c]!;
  if (Number.isFinite(vox)) return vox > 0;
  const ml = t.ml[c]!;
  return Number.isFinite(ml) ? ml > 0 : null;
}

function summarise(t: CaseTable, source: string): LabelSummary {
  const cases = t.ids.length;
  const outlierAt = new Set<number>();
  const labels = t.sizes.map((sz): LabelRow => {
    let anyMl = false;
    for (let c = 0; c < cases; c++) if (sz.vox[c] !== undefined && Number.isFinite(sz.ml[c]!)) anyMl = true;
    const unit: SizeUnit = anyMl ? 'mL' : 'voxels';
    const sizes: CaseValue[] = [];
    const caseIndex: number[] = [];
    let [noValue, present, lackingMl] = [0, 0, 0];
    // In case order, so the lists read the way the comparison does.
    for (let c = 0; c < cases; c++) {
      if (sz.vox[c] === undefined) continue;
      const here = presence(sz, c);
      if (here === null) noValue++;
      if (!here) continue;
      present++;
      const v = unit === 'mL' ? sz.ml[c]! : sz.vox[c]!;
      if (!Number.isFinite(v)) {
        if (unit === 'mL' && Number.isFinite(sz.vox[c]!)) lackingMl++;
        continue;
      }
      sizes.push({ caseId: t.ids[c]!, value: v });
      caseIndex.push(c);
    }
    const vs = Float64Array.from(sizes, (v) => v.value).sort();
    const q = (p: number) => sortedQuantile(vs, p);
    const [q1, q3, median] = [q(0.25), q(0.75), q(0.5)];
    const fences: [number, number] | null =
      vs.length >= OUTLIER_MIN_CASES ? [q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)] : null;
    const outliers: CaseValue[] = [];
    if (fences)
      sizes.forEach((v, n) => {
        const beyond = v.value < fences[0] || v.value > fences[1];
        const far = v.value < median / 2 || v.value > median * 2;
        if (!beyond || !far) return;
        outliers.push(v);
        outlierAt.add(caseIndex[n]!);
      });
    const known = cases - noValue;
    const spread = vs.length >= PERCENTILE_MIN_CASES;
    return {
      name: sz.name,
      label: sz.label,
      unit,
      cases,
      known,
      present,
      share: known > 0 ? present / known : NaN,
      noValue,
      lackingMl,
      sizes,
      median,
      p10: spread ? q(0.1) : NaN,
      p90: spread ? q(0.9) : NaN,
      q1,
      q3,
      min: q(0),
      max: q(1),
      fences,
      outliers,
    };
  });
  const outlierCases = [...outlierAt].sort((a, b) => a - b).map((c) => t.ids[c]!);
  return { source, cases, labels, outlierCases, refConflicts: t.refConflicts };
}

/** Presence as the summary counts it, so the diagonal equals `present`. */
function together(t: CaseTable): CoOccurrence {
  const k = t.sizes.length;
  const both = t.sizes.map(() => new Array<number>(k).fill(0));
  // Per case, the labels present there.
  const here: number[][] = t.ids.map(() => []);
  t.sizes.forEach((sz, i) => {
    for (let c = 0; c < t.ids.length; c++) if (sz.vox[c] !== undefined && presence(sz, c)) here[c]!.push(i);
  });
  for (const list of here) for (const i of list) for (const j of list) both[i]![j]!++;
  const share = both.map((row, i) => row.map((n) => (row[i]! > 0 ? n / row[i]! : null)));
  return { labels: t.sizes.map((s) => s.name), both, share };
}

/** Memo: records array → source → namer → table. */
const tables = new WeakMap<readonly BenchmarkRecord[], Map<string, Map<LabelNamer, CaseTable>>>();
const summaries = new WeakMap<CaseTable, LabelSummary>();
const pairsOf = new WeakMap<CaseTable, CoOccurrence>();

function tableFor(records: readonly BenchmarkRecord[], source: string, namer: LabelNamer): CaseTable {
  let bySource = tables.get(records);
  if (!bySource) tables.set(records, (bySource = new Map()));
  let byNamer = bySource.get(source);
  if (!byNamer) bySource.set(source, (byNamer = new Map()));
  let t = byNamer.get(namer);
  if (!t) byNamer.set(namer, (t = caseTable(records, source, namer)));
  return t;
}

/** Per label: cases present, share, median, 10th and 90th percentile, min, max and outlier cases. */
export function labelSummary(records: readonly BenchmarkRecord[], source: string, namer: LabelNamer = noNames): LabelSummary {
  const t = tableFor(records, source, namer);
  let s = summaries.get(t);
  if (!s) summaries.set(t, (s = summarise(t, source)));
  return s;
}

/** Which labels occur together, as row-conditional shares with their counts. */
export function coOccurrence(records: readonly BenchmarkRecord[], source: string, namer: LabelNamer = noNames): CoOccurrence {
  const t = tableFor(records, source, namer);
  let c = pairsOf.get(t);
  if (!c) pairsOf.set(t, (c = together(t)));
  return c;
}

/**
 * Every ordered pair of labels that are each present in some case, strongest
 * first: by share, then by the number of cases behind it, then by row order.
 */
export function rankedPairs(co: CoOccurrence): LabelPair[] {
  const out: (LabelPair & { i: number; j: number })[] = [];
  co.labels.forEach((from, i) => {
    const of = co.both[i]![i]!;
    if (of === 0) return;
    co.labels.forEach((to, j) => {
      if (i !== j && co.both[j]![j]! > 0) out.push({ from, to, both: co.both[i]![j]!, of, share: co.both[i]![j]! / of, i, j });
    });
  });
  out.sort((a, b) => b.share - a.share || b.of - a.of || a.i - b.i || a.j - b.j);
  return out.map(({ from, to, both, of, share }) => ({ from, to, both, of, share }));
}

/* ------------------------------------------------------------------ */
/* Words and tables for the view (components/evaluate/LabelInsights)    */
/* ------------------------------------------------------------------ */

/** Above this many labels the co-occurrence grid is replaced by the ranked pairs. */
export const GRID_MAX_LABELS = 12;

/** The outlier rule, in the words the view uses. */
export const OUTLIER_RULE = 'outside 1.5 × IQR of the label’s volumes and outside half to twice its median';

/** Above this many cases with a size for one label, the strip draws counts per bin instead of one dot per case. */
export const BIN_ABOVE = 300;

export const unitWord = (u: SizeUnit): string => (u === 'mL' ? 'mL' : 'voxels');

/** A volume as the table and the tooltips write it: voxels whole, mL to 3 significant figures (whole mL from 100). */
export function formatSize(v: number, unit: SizeUnit): string {
  if (!Number.isFinite(v)) return '–';
  if (unit === 'voxels') return Math.round(v).toLocaleString('en-US');
  return v >= 100 ? v.toFixed(0) : v.toPrecision(3);
}

/** The one line the closed section shows. */
export function summaryLine(s: LabelSummary): string {
  if (s.cases === 0) return 'No segmentation results';
  const labels = count(s.labels.length, 'label');
  const sized = s.labels.filter((l) => l.present > 0);
  if (sized.length === 0) return `${labels}; no volumes stored`;
  const outliers = count(s.outlierCases.length, 'outlier case');
  if (s.labels.every((l) => l.known === s.cases && l.present === l.known)) {
    return `${labels}; ${s.labels.length === 1 ? 'it is' : 'every label is'} in all ${count(s.cases, 'case')}; ${outliers}`;
  }
  // The label in the fewest cases says most about the set; ties go to the first row.
  const least = s.labels.filter((l) => l.known > 0).reduce((a, b) => (b.present / b.known < a.present / a.known ? b : a));
  return `${labels}; ${least.name} is in ${least.present} of ${count(least.known, 'case')}; ${outliers}`;
}

/** The summary table as rows, for its CSV. */
export function summaryTable(s: LabelSummary): ChartTable {
  const n = (label: string, csvPrecision = 6) => ({ label, numeric: true, csvPrecision });
  return {
    columns: [
      { label: 'Label' },
      { label: 'Unit' },
      n('Cases with results'),
      n('Cases with no volume'),
      n('Cases with a volume'),
      n('Cases with the label'),
      n('Share', 4),
      n('Cases with the label but no mL'),
      n('Median'),
      n('10th percentile'),
      n('90th percentile'),
      n('Smallest'),
      n('Largest'),
      { label: `Outliers (${OUTLIER_RULE})` },
    ],
    rows: s.labels.map((l) => [
      l.name,
      unitWord(l.unit),
      l.cases,
      l.noValue,
      l.known,
      l.present,
      l.share,
      l.lackingMl,
      l.median,
      l.p10,
      l.p90,
      l.min,
      l.max,
      l.outliers.map((o) => o.caseId).join(' '),
    ]),
  };
}
