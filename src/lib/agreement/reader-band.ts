/**
 * Models against inter-reader variability: is a model's agreement with the
 * reference inside the range of agreement between readers, on the same cases?
 *
 * Per case, each pair of readers has one Dice (the mean over the labels
 * either reader drew). For a model, only the cases it was scored on that the
 * readers also read count. On those cases:
 *
 *  - each reader pair's Dice is averaged over the cases, and the band is the
 *    range of those pair means (like with like: a mean over the same cases
 *    as the model's, not single per-case values);
 *  - the model's Dice with the reference is averaged over the same cases;
 *  - the paired difference, per case the model's Dice minus the mean of the
 *    reader pairs' Dice, is reported with a t interval on n − 1 df.
 *
 * Cases are matched by their pseudonymous case key (`caseKey`). Pure.
 */
import type { BenchmarkRecord } from '../benchmark/types';
import { studentTQuantile } from '../stats/paired-t';

/** One case's reader-to-reader Dice, one value per pair of readers. */
export interface ReaderCaseAgreement {
  /** Pseudonymous case key (`case-` + 16 hex digits), never a file name. */
  caseId: string;
  readers: string[];
  pairDice: Array<{ a: string; b: string; value: number }>;
}

export interface PairMean {
  a: string;
  b: string;
  /** Mean Dice over the cases where both read. */
  mean: number;
  cases: number;
}

export interface ReaderBand {
  cases: number;
  readers: string[];
  /** Number of reader pairs. */
  pairs: number;
  pairMeans: PairMean[];
  /** Mean, minimum and maximum of the pair means. */
  mean: number;
  min: number;
  max: number;
  caseIds: string[];
}

export type BandVerdict = 'below' | 'within' | 'above' | 'no-overlap';

export interface PairedDifference {
  /** Mean over cases of (model Dice − mean reader-pair Dice). */
  mean: number;
  low: number;
  high: number;
  n: number;
}

export interface ModelAgainstReaders {
  modelName: string;
  modelVersion: string;
  /** Cases both the model and the readers have. */
  cases: number;
  meanDice: number;
  /** The readers' band on the same cases; null with no overlap. */
  band: ReaderBand | null;
  difference: PairedDifference | null;
  verdict: BandVerdict;
  sentence: string;
}

/** True for a pseudonymous case key (`case-` and 16 hex digits, see `caseKeyOf`). */
export const isCaseKey = (s: unknown): s is string => typeof s === 'string' && /^case-[0-9a-f]{16}$/.test(s);

const mean = (v: readonly number[]) => v.reduce((s, x) => s + x, 0) / v.length;

/** The band over the given cases (all of them by default); null with no finite pair. */
export function readerBand(cases: readonly ReaderCaseAgreement[], onlyCaseIds?: ReadonlySet<string>): ReaderBand | null {
  const use = onlyCaseIds ? cases.filter((c) => onlyCaseIds.has(c.caseId)) : cases;
  const byPair = new Map<string, { a: string; b: string; values: number[] }>();
  for (const c of use) {
    for (const p of c.pairDice) {
      if (!Number.isFinite(p.value)) continue;
      const [a, b] = p.a <= p.b ? [p.a, p.b] : [p.b, p.a];
      const key = `${a}\u0000${b}`;
      const e = byPair.get(key) ?? { a, b, values: [] };
      e.values.push(p.value);
      byPair.set(key, e);
    }
  }
  if (byPair.size === 0) return null;
  const pairMeans = [...byPair.values()].map((e) => ({ a: e.a, b: e.b, mean: mean(e.values), cases: e.values.length }));
  const means = pairMeans.map((p) => p.mean);
  return {
    cases: use.length,
    readers: [...new Set(use.flatMap((c) => c.readers))].sort(),
    pairs: pairMeans.length,
    pairMeans,
    mean: mean(means),
    min: Math.min(...means),
    max: Math.max(...means),
    caseIds: use.map((c) => c.caseId),
  };
}

const f3 = (x: number) => x.toFixed(3);
const signed = (x: number) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(3)}`;

/** The paired difference, model minus mean reader agreement, with a t interval. */
export function pairedDifference(diffs: readonly number[], confidence = 0.95): PairedDifference {
  const n = diffs.length;
  const m = mean(diffs);
  if (n < 2) return { mean: m, low: NaN, high: NaN, n };
  const sd = Math.sqrt(diffs.reduce((s, d) => s + (d - m) ** 2, 0) / (n - 1));
  const half = studentTQuantile(1 - (1 - confidence) / 2, n - 1) * (sd / Math.sqrt(n));
  return { mean: m, low: m - half, high: m + half, n };
}

/** Where a model's mean Dice falls against a band on the same cases, in plain sentences. */
export function bandVerdict(
  name: string,
  dice: number,
  band: ReaderBand,
  difference: PairedDifference
): { verdict: Exclude<BandVerdict, 'no-overlap'>; sentence: string } {
  const on = `on the same ${band.cases === 1 ? 'case' : `${band.cases} cases`}`;
  const range = `${f3(band.min)} to ${f3(band.max)}, mean ${f3(band.mean)}`;
  const diff =
    `Per case, the model's Dice minus the readers' mean agreement is ${signed(difference.mean)}` +
    (Number.isFinite(difference.low) ? ` (95% CI ${signed(difference.low)} to ${signed(difference.high)}).` : ' (one case: no interval).');
  if (dice < band.min) {
    return {
      verdict: 'below',
      sentence: `${name} agrees with the reference less than the readers agree with each other ${on}: mean Dice ${f3(dice)}, below the range of reader-pair means (${range}). ${diff}`,
    };
  }
  if (dice > band.max) {
    return {
      verdict: 'above',
      sentence: `${name} agrees with the reference more closely than any two readers agree with each other ${on}: mean Dice ${f3(dice)}, above the range of reader-pair means (${range}). ${diff}`,
    };
  }
  return {
    verdict: 'within',
    sentence: `${name} is within reader variability ${on}: mean Dice ${f3(dice)}, inside the range of reader-pair means (${range}). ${diff}`,
  };
}

/** The key a record's case is matched on: its pseudonymous case key. */
const recordKey = (r: BenchmarkRecord) => r.case.caseKey;

/** Each model's mean Dice with the reference, set against the readers on the same cases. */
export function modelsAgainstReaders(records: readonly BenchmarkRecord[], readerCases: readonly ReaderCaseAgreement[]): ModelAgainstReaders[] {
  const readerCase = new Map(readerCases.map((c) => [c.caseId, c]));
  const groups = new Map<string, BenchmarkRecord[]>();
  for (const r of records) {
    if (r.task !== 'segmentation' || !r.segmentation || r.segmentation.length === 0) continue;
    const key = `${r.model.name}\u0000${r.model.version}`;
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: ModelAgainstReaders[] = [];
  for (const recs of groups.values()) {
    const name = `${recs[0]!.model.name} ${recs[0]!.model.version}`.trim();
    // One value per case: the latest record of the case.
    const perCase = new Map<string, number>();
    for (const r of recs) {
      const k = recordKey(r);
      if (!k || !readerCase.has(k)) continue;
      perCase.set(k, mean(r.segmentation!.map((m) => m.dice)));
    }
    const base = { modelName: recs[0]!.model.name, modelVersion: recs[0]!.model.version };
    const band = perCase.size ? readerBand(readerCases, new Set(perCase.keys())) : null;
    if (!band) {
      out.push({
        ...base,
        cases: 0,
        meanDice: NaN,
        band: null,
        difference: null,
        verdict: 'no-overlap',
        sentence: `${name} was not scored on the cases the readers read, so it cannot be set against them.`,
      });
      continue;
    }
    const keys = [...perCase.keys()];
    const meanDice = mean(keys.map((k) => perCase.get(k)!));
    const diffs = keys.map((k) => perCase.get(k)! - mean(readerCase.get(k)!.pairDice.map((p) => p.value).filter(Number.isFinite)));
    const difference = pairedDifference(diffs.filter(Number.isFinite));
    out.push({ ...base, cases: keys.length, meanDice, band, difference, ...bandVerdict(name, meanDice, band, difference) });
  }
  return out.sort((a, b) => (Number.isNaN(a.meanDice) ? 1 : Number.isNaN(b.meanDice) ? -1 : b.meanDice - a.meanDice));
}

/** The caveat every comparison with the band carries. */
export const READER_BAND_NOTE =
  'The model is compared with the reference and the readers with each other. A consensus reference averages out single readers’ errors, so agreeing with it is easier than agreeing with one other reader; read a model above the range with that in mind.';
