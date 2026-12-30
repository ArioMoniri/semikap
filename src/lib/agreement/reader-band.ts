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
import { mulberry32 } from '../stats/paired-tests';
import { normalCdf, normalQuantile } from '../stats/normal';
import { pushTo } from '../collections/group';
import { maxOf, minOf } from '../stats/extent';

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
    min: minOf(means),
    max: maxOf(means),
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
    pushTo(groups, key, r);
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

// ---------------------------------------------------------------- case-level reads: readers vs an AI

/**
 * Case-level reads (a category per case: a finding present or absent, a
 * grade) from several readers and an AI, cases × readers. Reads come here
 * normalised (lib/benchmark/reads.ts `normalizeRead`); null is no read.
 *
 * The reference is a reference column when there is one, else the readers'
 * majority. With the readers' majority, a reader scored against a majority
 * that includes their own read is partly scored against themselves, so each
 * reader j is scored against the majority of the other readers (ref₋ⱼ), and
 * the AI against that same ref₋ⱼ on the same cases: the cases where reader j
 * and the AI both read and ref₋ⱼ is not a tie. δⱼ is the AI's agreement
 * minus reader j's on those cases; the difference is the mean of δⱼ over
 * the readers, with a 95% BCa case bootstrap (cases resampled, everything
 * recomputed, seeded). The AI's point on the readers' range is its mean
 * agreement over the ref₋ⱼ, so the point minus the readers' mean is the
 * difference. An AI exchangeable with the readers then comes out level with
 * them (tests/readers-null-sim.test.ts).
 *
 * With a reference column, everyone is scored against it on the same cases,
 * and the difference is per case: the AI right (1) or wrong (0) minus the
 * share of the readers with a read there who are right, with a t interval.
 */
export interface ReadsInput {
  readers: string[];
  values: ReadonlyArray<ReadonlyArray<string | null>>;
  ai: ReadonlyArray<string | null>;
  /** A reference read per case; absent: the readers' majority. */
  reference?: ReadonlyArray<string | null> | null;
}

export interface ReaderScore {
  reader: string;
  /** Share of this reader's cases where the read matches the reference. */
  agreement: number;
  /** The AI's agreement with the same reference on the same cases. */
  ai: number;
  /** Cases where the reader and the AI both read and there is a reference (no tie). */
  cases: number;
}

export interface ReadersDifference {
  /** The AI minus the readers (agreement, 0 to 1). */
  mean: number;
  low: number;
  high: number;
  /** Cases in the table (bootstrap) or cases with a difference (t). */
  n: number;
  method: 'bootstrap' | 't';
}

export interface ReadersVsAi {
  reference: 'column' | 'consensus';
  readers: ReaderScore[];
  /** The AI's point: its mean agreement over the readers' references; cases with an AI read and a reference. */
  ai: { agreement: number; cases: number };
  /** Reader-pair agreement: per pair, the share of cases both read where they agree; its range. */
  pairs: ReaderBand | null;
  difference: ReadersDifference | null;
  /** Cases with an AI read and a reference for at least one reader's comparison. */
  sharedCases: number;
}

/** Case resamples for the bootstrap interval, and its fixed seed (the same table gives the same interval). */
export const READERS_BOOTSTRAP_SAMPLES = 2000;
export const READERS_BOOTSTRAP_SEED = 12345;

const read = (v: string | null | undefined): string | null => (v === null || v === undefined || v === '' ? null : v);

/** The read most readers gave; null with no read or a tie at the top. */
export function majorityRead(reads: ReadonlyArray<string | null | undefined>): string | null {
  const n = new Map<string, number>();
  for (const r of reads) {
    const k = read(r);
    if (k !== null) n.set(k, (n.get(k) ?? 0) + 1);
  }
  let best: string | null = null;
  let top = 0;
  let tie = false;
  for (const [k, c] of n) {
    if (c > top) [best, top, tie] = [k, c, false];
    else if (c === top) tie = true;
  }
  return tie ? null : best;
}

const avg = (xs: readonly number[]) => (xs.length ? mean(xs) : NaN);

/** How the consensus bootstrap runs; `onProgress` hears how many resamples are done (it changes no result). */
export interface ReadersOptions {
  samples?: number;
  seed?: number;
  interval?: 'percentile' | 'bca';
  onProgress?: (done: number, total: number) => void;
}

export function readersVsAi(input: ReadsInput, opts: ReadersOptions = {}): ReadersVsAi {
  const column = !!input.reference;
  const nCases = input.values.length;
  const k = input.readers.length;
  const refFor = (i: number, j: number) =>
    column ? read(input.reference![i]) : majorityRead((input.values[i] ?? []).filter((_, other) => other !== j));

  // Per case and reader: whether both are judged against reader j's reference, and the AI's and the reader's 1/0.
  const judged: boolean[][] = [];
  const aiRight: number[][] = [];
  const readerRight: number[][] = [];
  for (let i = 0; i < nCases; i++) {
    const a = read(input.ai[i]);
    judged.push([]);
    aiRight.push([]);
    readerRight.push([]);
    for (let j = 0; j < k; j++) {
      const r = read(input.values[i]?.[j]);
      const ref = a === null || r === null ? null : refFor(i, j);
      judged[i]!.push(ref !== null);
      aiRight[i]!.push(ref !== null && a === ref ? 1 : 0);
      readerRight[i]!.push(ref !== null && r === ref ? 1 : 0);
    }
  }

  const readers: ReaderScore[] = input.readers.map((reader, j) => {
    let n = 0;
    let ai = 0;
    let own = 0;
    for (let i = 0; i < nCases; i++) {
      if (!judged[i]![j]) continue;
      n++;
      ai += aiRight[i]![j]!;
      own += readerRight[i]![j]!;
    }
    return { reader, agreement: n ? own / n : NaN, ai: n ? ai / n : NaN, cases: n };
  });
  const scored = readers.filter((x) => x.cases > 0);
  const sharedCases = judged.filter((row) => row.some(Boolean)).length;

  // Reader pairs: 1 when both read the case the same, 0 when not.
  const agreements: ReaderCaseAgreement[] = [];
  for (let i = 0; i < nCases; i++) {
    const pairDice: ReaderCaseAgreement['pairDice'] = [];
    const readBy: string[] = [];
    for (let a = 0; a < k; a++) {
      const ra = read(input.values[i]?.[a]);
      if (ra === null) continue;
      readBy.push(input.readers[a]!);
      for (let b = a + 1; b < k; b++) {
        const rb = read(input.values[i]?.[b]);
        if (rb !== null) pairDice.push({ a: input.readers[a]!, b: input.readers[b]!, value: ra === rb ? 1 : 0 });
      }
    }
    if (pairDice.length) agreements.push({ caseId: String(i), readers: readBy, pairDice });
  }

  let difference: ReadersDifference | null = null;
  if (column) {
    // Per case: the AI right minus the share right of the readers with a read there.
    const diffs: number[] = [];
    for (let i = 0; i < nCases; i++) {
      const js = judged[i]!.flatMap((on, j) => (on ? [j] : []));
      if (js.length) diffs.push(aiRight[i]![js[0]!]! - avg(js.map((j) => readerRight[i]![j]!)));
    }
    if (diffs.length) {
      const d = pairedDifference(diffs);
      difference = { mean: d.mean, low: d.low, high: d.high, n: d.n, method: 't' };
    }
  } else if (scored.length) {
    difference = { ...consensusBootstrap(judged, aiRight, readerRight, opts), n: nCases, method: 'bootstrap' };
  }

  return {
    reference: column ? 'column' : 'consensus',
    readers,
    ai: { agreement: avg(scored.map((x) => x.ai)), cases: sharedCases },
    pairs: readerBand(agreements),
    difference,
    sharedCases,
  };
}

/**
 * The mean over readers of δⱼ (the AI minus reader j on reader j's cases),
 * and its 95% interval from resampling the cases with replacement (seeded
 * mulberry32). The interval is BCa: the percentiles (the rule of
 * stats/paired-tests.ts bootstrapDiffCI) shifted for the resamples' bias
 * and for skew, from a leave-one-case-out jackknife (Efron 1987). With 3
 * readers the plain percentile interval said "above" by chance about 6% of
 * the time on 30 cases, against 2.5% (issue #116); `interval: 'percentile'`
 * keeps it for comparison. A resample where a reader has no case leaves
 * that reader out of that resample's mean.
 */
function consensusBootstrap(
  judged: readonly (readonly boolean[])[],
  aiRight: readonly (readonly number[])[],
  readerRight: readonly (readonly number[])[],
  opts: ReadersOptions
): { mean: number; low: number; high: number } {
  const n = judged.length;
  const k = judged[0]?.length ?? 0;
  // Case-by-reader matrices: whether case i is judged against reader j's
  // reference, and the AI right minus reader j right there (-1, 0 or 1).
  // Every sum below is a sum of these integers, so it is exact in any order:
  // the same doubles as summing case by case, and a leave-one-out sum is the
  // total minus the case (issue #161: O(n k) per jackknife instead of O(n² k)).
  const on = new Uint8Array(n * k);
  const delta = new Int8Array(n * k);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < k; j++) {
      if (!judged[i]![j]) continue;
      on[i * k + j] = 1;
      delta[i * k + j] = aiRight[i]![j]! - readerRight[i]![j]!;
    }
  }
  const sum = new Float64Array(k);
  const cnt = new Int32Array(k);
  // The mean over readers with a case of their mean δ, as mean() adds them: in reader order.
  const statistic = (): number => {
    let s = 0;
    let m = 0;
    for (let j = 0; j < k; j++) {
      if (cnt[j]! > 0) {
        s += sum[j]! / cnt[j]!;
        m++;
      }
    }
    return m ? s / m : NaN;
  };
  const add = (i: number) => {
    const o = i * k;
    for (let j = 0; j < k; j++) {
      if (!on[o + j]) continue;
      cnt[j]!++;
      sum[j]! += delta[o + j]!;
    }
  };
  for (let i = 0; i < n; i++) add(i);
  const totalSum = Float64Array.from(sum);
  const totalCnt = Int32Array.from(cnt);
  const observed = statistic();
  const rng = mulberry32(opts.seed ?? READERS_BOOTSTRAP_SEED);
  const samples = opts.samples ?? READERS_BOOTSTRAP_SAMPLES;
  const stats: number[] = [];
  const every = Math.max(1, Math.floor(samples / 50));
  for (let b = 0; b < samples; b++) {
    // The same random stream as before: n draws per resample, in order.
    sum.fill(0);
    cnt.fill(0);
    for (let t = 0; t < n; t++) add((rng() * n) | 0);
    const x = statistic();
    if (Number.isFinite(x)) stats.push(x);
    if (opts.onProgress && (b + 1) % every === 0) opts.onProgress(b + 1, samples);
  }
  if (n < 2 || stats.length === 0) return { mean: observed, low: NaN, high: NaN };
  stats.sort((x, y) => x - y);
  const q = (p: number) => stats[Math.min(stats.length - 1, Math.max(0, Math.round(p * (stats.length - 1))))]!;
  if (opts.interval === 'percentile') return { mean: observed, low: q(0.025), high: q(0.975) };
  // BCa: bias from the share of resamples below the estimate, acceleration from the case jackknife.
  const below = stats.filter((x) => x < observed).length + 0.5 * stats.filter((x) => x === observed).length;
  const z0 = normalQuantile(Math.min(1 - 1e-9, Math.max(1e-9, below / stats.length)));
  const jack: number[] = [];
  for (let leave = 0; leave < n; leave++) {
    const o = leave * k;
    for (let j = 0; j < k; j++) {
      cnt[j] = totalCnt[j]! - on[o + j]!;
      sum[j] = totalSum[j]! - delta[o + j]!;
    }
    const x = statistic();
    if (Number.isFinite(x)) jack.push(x);
  }
  const jm = mean(jack);
  const s2 = jack.reduce((acc, x) => acc + (jm - x) ** 2, 0);
  const s3 = jack.reduce((acc, x) => acc + (jm - x) ** 3, 0);
  const a = s2 > 0 ? s3 / (6 * s2 ** 1.5) : 0;
  const adj = (alpha: number) => {
    const z = normalQuantile(alpha);
    return normalCdf(z0 + (z0 + z) / (1 - a * (z0 + z)));
  };
  return { mean: observed, low: q(adj(0.025)), high: q(adj(0.975)) };
}
