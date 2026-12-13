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
 *   value gives it; for a model, the model's last record of the case.
 * - Present. A label is present in a case when its volume there is above 0.
 *   "Share" is present cases over the cases with segmentation results for the
 *   chosen source; a case with no row for a label counts as not having it. A
 *   row whose volume is not stored (scores imported from a file) is counted in
 *   `noValue`, neither present nor absent, and stays in the denominator.
 * - Unit. mL when every row of a label has one, voxels otherwise, for the
 *   label as a whole (`lackingMl` says how many rows had no mL), so one row
 *   never mixes the two. A row with 0 voxels is 0 mL and needs no mL field.
 * - Percentiles. Linear interpolation between the two nearest ranks (as
 *   `quantile` in lib/plots/kit.ts: numpy's default, "type 7"), over present
 *   cases only.
 * - Outliers. A present case whose volume is below Q1 − 1.5 × IQR or above
 *   Q3 + 1.5 × IQR of the label's present volumes (Tukey's fences). The rule
 *   needs 4 or more present cases; with fewer there are no outliers.
 * - Co-occurrence. Row-conditional: of the cases with label A, the share that
 *   also have label B. The diagonal is the present count of A.
 *
 * Cost: one pass over the records per source, memoised on the records array's
 * identity and the source, so a re-render with the same array costs nothing.
 */
import { casePairing, recordModelKey } from '../eval/compare-records';
import type { BenchmarkRecord } from '../benchmark/types';
import type { ChartTable } from '../plots/kit';
import { count } from '../ui/format';

/** The source that reads the reference volumes; any other source is a model key (`name@version`). */
export const REFERENCE = 'reference';

/** Cases needed before the outlier rule applies. */
export const OUTLIER_MIN_CASES = 4;

export type SizeUnit = 'mL' | 'voxels';

export interface CaseValue {
  /** The case id as the comparison shows it. */
  caseId: string;
  value: number;
}

export interface LabelRow {
  label: number;
  unit: SizeUnit;
  /** Cases with segmentation results for the source: the share's denominator. */
  cases: number;
  /** Cases where the label's volume is above 0. */
  present: number;
  /** present / cases (0 when there are no cases). */
  share: number;
  /** Rows of this label whose volume is not stored (neither present nor absent). */
  noValue: number;
  /** Rows of this label with no mL; above 0 means the label is in voxels. */
  lackingMl: number;
  /** Present cases, in case order. */
  values: CaseValue[];
  median: number;
  p10: number;
  p90: number;
  q1: number;
  q3: number;
  min: number;
  max: number;
  /** Tukey's fences [low, high]; null with fewer than OUTLIER_MIN_CASES present. */
  fences: [number, number] | null;
  /** Present cases beyond the fences, in case order. */
  outliers: CaseValue[];
}

export interface LabelSummary {
  source: string;
  /** Cases with segmentation results for the source. */
  cases: number;
  /** One row per label value seen in any row, by value. */
  labels: LabelRow[];
  /** Case ids that are an outlier for at least one label, in case order. */
  outlierCases: string[];
}

export interface CoOccurrence {
  labels: number[];
  /** both[i][j]: cases with labels i and j present; both[i][i] is i's present count. */
  both: number[][];
  /** share[i][j] = both[i][j] / both[i][i]; null for a label present in no case. */
  share: (number | null)[][];
}

export interface LabelPair {
  from: number;
  to: number;
  /** Of the `of` cases with `from`, `both` also have `to`. */
  both: number;
  of: number;
  share: number;
}

/**
 * One label's sizes, indexed by case: voxels and mL (NaN when not stored).
 * A case with no row for the label has no entry (undefined). Plain arrays,
 * not an object per row, so 50,000 records leave little garbage.
 */
interface Sizes {
  vox: number[];
  ml: number[];
  /** Cases with a row. */
  rows: number;
}

interface CaseTable {
  ids: string[];
  labels: number[];
  /** Per label, as `labels`. */
  sizes: Sizes[];
}

const isSeg = (r: BenchmarkRecord) =>
  r.task === 'segmentation' && (r.segmentation?.length ?? 0) > 0;
const finite = (v: number | undefined): v is number => v !== undefined && Number.isFinite(v);

/** Model keys with segmentation results, in record order. */
export function labelSources(records: readonly BenchmarkRecord[]): string[] {
  const out = new Set<string>();
  for (const r of records) if (isSeg(r)) out.add(recordModelKey(r));
  return [...out];
}

/** Per case (counted once), each label's size from the source. Linear in the records. */
function caseTable(records: readonly BenchmarkRecord[], source: string): CaseTable {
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
  const byLabel = new Map<number, Sizes>();
  const fromModel = source !== REFERENCE;
  seg.forEach((r, i) => {
    if (fromModel && recordModelKey(r) !== source) return;
    const key = r.case.caseKey ?? keyed.get(display[i]!);
    const at = key ? atKey : atId;
    const name = key ?? display[i]!;
    let c = at.get(name);
    if (c === undefined) {
      at.set(name, (c = ids.length));
      ids.push(display[i]!);
    }
    for (const s of r.segmentation!) {
      let t = byLabel.get(s.label);
      if (!t) byLabel.set(s.label, (t = { vox: [], ml: [], rows: 0 }));
      const vox = fromModel ? s.predVoxels : s.refVoxels;
      const ml = fromModel ? s.predVolumeMl : s.refVolumeMl;
      const had = t.vox[c] !== undefined;
      if (!had) t.rows++;
      if (fromModel || !had) {
        t.vox[c] = finite(vox) ? vox : NaN;
        t.ml[c] = finite(ml) ? ml : NaN;
      } else {
        // The reference: the first record with a value gives it; later ones only fill gaps.
        if (!finite(t.vox[c]) && finite(vox)) t.vox[c] = vox;
        if (!finite(t.ml[c]) && finite(ml)) t.ml[c] = ml;
      }
    }
  });
  const labels = [...byLabel.keys()].sort((a, b) => a - b);
  return { ids, labels, sizes: labels.map((l) => byLabel.get(l)!) };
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

/** A case's size in a unit: 0 voxels is 0 mL; NaN when not stored. */
function sizeIn(t: Sizes, c: number, unit: SizeUnit): number {
  const vox = t.vox[c]!;
  if (unit === 'voxels') return vox;
  const ml = t.ml[c]!;
  return Number.isFinite(ml) ? ml : vox === 0 ? 0 : NaN;
}

function summarise(t: CaseTable, source: string): LabelSummary {
  const cases = t.ids.length;
  const outlierAt = new Set<number>();
  const labels = t.labels.map((label, li): LabelRow => {
    const sz = t.sizes[li]!;
    let lackingMl = 0;
    for (let c = 0; c < cases; c++) {
      if (sz.vox[c] !== undefined && !Number.isFinite(sz.ml[c]!) && sz.vox[c] !== 0) lackingMl++;
    }
    const unit: SizeUnit = sz.rows > 0 && lackingMl === 0 ? 'mL' : 'voxels';
    const values: CaseValue[] = [];
    const caseIndex: number[] = [];
    let noValue = 0;
    // In case order, so the lists read the way the comparison does.
    for (let c = 0; c < cases; c++) {
      if (sz.vox[c] === undefined) continue;
      const v = sizeIn(sz, c, unit);
      if (!Number.isFinite(v)) noValue++;
      else if (v > 0) {
        values.push({ caseId: t.ids[c]!, value: v });
        caseIndex.push(c);
      }
    }
    const vs = Float64Array.from(values, (v) => v.value).sort();
    const q = (p: number) => sortedQuantile(vs, p);
    const [q1, q3] = [q(0.25), q(0.75)];
    const fences: [number, number] | null =
      vs.length >= OUTLIER_MIN_CASES ? [q1 - 1.5 * (q3 - q1), q3 + 1.5 * (q3 - q1)] : null;
    const outliers: CaseValue[] = [];
    if (fences)
      values.forEach((v, n) => {
        if (v.value >= fences[0] && v.value <= fences[1]) return;
        outliers.push(v);
        outlierAt.add(caseIndex[n]!);
      });
    return {
      label,
      unit,
      cases,
      present: values.length,
      share: cases ? values.length / cases : 0,
      noValue,
      lackingMl,
      values,
      median: q(0.5),
      p10: q(0.1),
      p90: q(0.9),
      q1,
      q3,
      min: q(0),
      max: q(1),
      fences,
      outliers,
    };
  });
  const outlierCases = [...outlierAt].sort((a, b) => a - b).map((c) => t.ids[c]!);
  return { source, cases, labels, outlierCases };
}

/** Presence as the summary counts it (in the label's own unit), so the diagonal equals `present`. */
function together(t: CaseTable, summary: LabelSummary): CoOccurrence {
  const k = t.labels.length;
  const both = t.labels.map(() => new Array<number>(k).fill(0));
  // Per case, the labels present there.
  const here: number[][] = t.ids.map(() => []);
  summary.labels.forEach((row, i) => {
    const sz = t.sizes[i]!;
    for (let c = 0; c < t.ids.length; c++) {
      if (sz.vox[c] === undefined) continue;
      const v = sizeIn(sz, c, row.unit);
      if (Number.isFinite(v) && v > 0) here[c]!.push(i);
    }
  });
  for (const list of here) for (const i of list) for (const j of list) both[i]![j]!++;
  const share = both.map((row, i) => row.map((n) => (row[i]! > 0 ? n / row[i]! : null)));
  return { labels: t.labels, both, share };
}

/** Memo: records array → source → result. */
const tables = new WeakMap<readonly BenchmarkRecord[], Map<string, CaseTable>>();
const summaries = new WeakMap<CaseTable, LabelSummary>();
const pairsOf = new WeakMap<CaseTable, CoOccurrence>();

function tableFor(records: readonly BenchmarkRecord[], source: string): CaseTable {
  let bySource = tables.get(records);
  if (!bySource) tables.set(records, (bySource = new Map()));
  let t = bySource.get(source);
  if (!t) bySource.set(source, (t = caseTable(records, source)));
  return t;
}

/** Per label: cases present, share, median, 10th and 90th percentile, min, max and outlier cases. */
export function labelSummary(records: readonly BenchmarkRecord[], source: string): LabelSummary {
  const t = tableFor(records, source);
  let s = summaries.get(t);
  if (!s) summaries.set(t, (s = summarise(t, source)));
  return s;
}

/** Which labels occur together, as row-conditional shares with their counts. */
export function coOccurrence(records: readonly BenchmarkRecord[], source: string): CoOccurrence {
  const t = tableFor(records, source);
  let c = pairsOf.get(t);
  if (!c) pairsOf.set(t, (c = together(t, labelSummary(records, source))));
  return c;
}

/**
 * Every ordered pair of labels whose first label is present somewhere,
 * strongest first: by share, then by the number of cases behind it, then by
 * label value.
 */
export function rankedPairs(co: CoOccurrence): LabelPair[] {
  const out: LabelPair[] = [];
  co.labels.forEach((from, i) => {
    const of = co.both[i]![i]!;
    if (of === 0) return;
    co.labels.forEach((to, j) => {
      if (i !== j) out.push({ from, to, both: co.both[i]![j]!, of, share: co.both[i]![j]! / of });
    });
  });
  return out.sort((a, b) => b.share - a.share || b.of - a.of || a.from - b.from || a.to - b.to);
}

/* ------------------------------------------------------------------ */
/* Words and tables for the view (components/evaluate/LabelInsights)    */
/* ------------------------------------------------------------------ */

/** Above this many labels the co-occurrence grid is replaced by the ranked pairs. */
export const GRID_MAX_LABELS = 12;

/** The outlier rule, in the words the view uses. */
export const OUTLIER_RULE = 'beyond 1.5 × IQR';

export const unitWord = (u: SizeUnit): string => (u === 'mL' ? 'mL' : 'voxels');

/** A volume as the table and the tooltips write it: voxels whole, mL to 3 significant figures (whole mL from 100). */
export function formatSize(v: number, unit: SizeUnit): string {
  if (!Number.isFinite(v)) return '–';
  if (unit === 'voxels') return Math.round(v).toLocaleString('en-US');
  return v >= 100 ? v.toFixed(0) : v.toPrecision(3);
}

/** The one line the closed section shows. */
export function summaryLine(s: LabelSummary, nameOf: (label: number) => string): string {
  if (s.cases === 0) return 'No segmentation results';
  const labels = count(s.labels.length, 'label');
  const sized = s.labels.filter((l) => l.present > 0);
  if (sized.length === 0) return `${labels}; no volumes stored`;
  // The label in the fewest cases says most about the set; ties go to the lower value.
  const least = sized.reduce((a, b) => (b.present < a.present ? b : a));
  const outliers = s.outlierCases.length;
  return `${labels}; ${nameOf(least.label)} is in ${least.present} of ${count(s.cases, 'case')}; ${count(outliers, 'outlier case')}`;
}

/** The summary table as rows, for its CSV. */
export function summaryTable(s: LabelSummary, nameOf: (label: number) => string): ChartTable {
  const n = (label: string, csvPrecision = 6) => ({ label, numeric: true, csvPrecision });
  return {
    columns: [
      { label: 'Label' },
      { label: 'Unit' },
      n('Cases with results'),
      n('Cases with the label'),
      n('Share', 4),
      n('Median'),
      n('10th percentile'),
      n('90th percentile'),
      n('Smallest'),
      n('Largest'),
      n('Cases with no volume'),
      // Plain ASCII: this CSV has no byte-order mark.
      { label: 'Outliers (beyond 1.5 x IQR)' },
    ],
    rows: s.labels.map((l) => [
      nameOf(l.label),
      unitWord(l.unit),
      l.cases,
      l.present,
      l.share,
      l.median,
      l.p10,
      l.p90,
      l.min,
      l.max,
      l.noValue,
      l.outliers.map((o) => o.caseId).join(' '),
    ]),
  };
}
