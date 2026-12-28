/**
 * The continuous-agreement engine (#288 E2): how far one set of numbers
 * agrees with another on the same units, a product's against a reference.
 * Used for scored endpoints (Ki-67 %, H-score, PD-L1 TPS) in
 * `results/scored.ts` and for H1's count agreement per slide in
 * `results/detection.ts`; there is no second copy. A difference is
 * product − reference.
 *
 * - {@link limitsOfAgreement}: Bland & Altman (1986) bias and limits of
 *   agreement bias ± z·SD (z the 1 − α/2 normal quantile), with intervals:
 *   for the bias the Student-t interval bias ± t·SD/√n, and for each limit
 *   Bland & Altman (1999, Stat Methods Med Res 8:135) limit ± t·SD·√(1/n +
 *   z²/(2(n − 1))), t on n − 1 degrees of freedom. On the log scale the
 *   differences are log(product + c) − log(reference + c) for the offset c
 *   the caller fixes (0.5 for H1's counts; the plan's for a scored
 *   endpoint), for values that span orders of magnitude; exp of the bias and
 *   limits is then a ratio.
 * - {@link linCcc}: Lin's (1989, Biometrics 45:255) concordance correlation
 *   coefficient ρc = 2·s_xy / (s_x² + s_y² + (x̄ − ȳ)²), with 1/n moments as
 *   Lin defines them. {@link linCccInterval} adds the Fisher-z interval with
 *   Lin's standard error (with the 2000 correction, Biometrics 56:324-325).
 * - {@link iccA1}: ICC(A,1) of McGraw & Wong (1996), {@link ICC_A1_FORM},
 *   with its F-based interval (Satterthwaite's degrees of freedom), from
 *   `agreement/icc.ts`.
 * - {@link continuousAgreement}: all of these on rows of a study, each with
 *   a cluster bootstrap (whole patients, or single units, as the caller
 *   says), seeded, and in sorted unit order so shuffled rows give the same
 *   numbers.
 *
 * A value that cannot be estimated is NaN (an interval: null), never 0.
 * Pure module.
 */
import { clusterRowsBootstrap, type ClusterBootstrapStat } from '../stats/cluster-bootstrap';
import { normalQuantile } from '../stats/normal';
import { studentTQuantile } from '../stats/paired-t';
import { intraclassCorrelation } from './icc';

/** How a difference is taken: product − reference, or the difference of logs after adding `offset`. */
export type DifferenceScale = { scale: 'linear' } | { scale: 'log'; offset: number };

export interface LimitsOfAgreement {
  n: number;
  /** Mean of the differences. */
  bias: number;
  /** Standard deviation of the differences (n − 1). NaN below 2 pairs. */
  sd: number;
  /** The normal quantile the limits use. */
  z: number;
  loaLow: number;
  loaHigh: number;
  /** Student-t interval of the bias; null below 2 pairs. */
  biasCi: [number, number] | null;
  /** Bland & Altman (1999) intervals of the limits; null below 3 pairs. */
  loaLowCi: [number, number] | null;
  loaHighCi: [number, number] | null;
}

function differences(ref: readonly number[], prod: readonly number[], d: DifferenceScale): number[] {
  if (ref.length !== prod.length) throw new Error('Agreement needs one product value per reference value.');
  return ref.map((r, i) => (d.scale === 'linear' ? prod[i]! - r : Math.log(prod[i]! + d.offset) - Math.log(r + d.offset)));
}

/** Bland-Altman bias, limits and their (1 − α) intervals. */
export function limitsOfAgreement(ref: readonly number[], prod: readonly number[], alpha: number, d: DifferenceScale): LimitsOfAgreement {
  const diffs = differences(ref, prod, d);
  const n = diffs.length;
  const z = normalQuantile(1 - alpha / 2);
  let sum = 0;
  for (const v of diffs) sum += v;
  const bias = n === 0 ? NaN : sum / n;
  let sq = 0;
  for (const v of diffs) sq += (v - bias) * (v - bias);
  const sd = n < 2 ? NaN : Math.sqrt(sq / (n - 1));
  const loaLow = bias - z * sd;
  const loaHigh = bias + z * sd;
  let biasCi: [number, number] | null = null;
  let loaLowCi: [number, number] | null = null;
  let loaHighCi: [number, number] | null = null;
  if (n >= 2) {
    const t = studentTQuantile(1 - alpha / 2, n - 1);
    const seBias = sd / Math.sqrt(n);
    biasCi = [bias - t * seBias, bias + t * seBias];
    if (n >= 3) {
      const seLoa = sd * Math.sqrt(1 / n + (z * z) / (2 * (n - 1)));
      loaLowCi = [loaLow - t * seLoa, loaLow + t * seLoa];
      loaHighCi = [loaHigh - t * seLoa, loaHigh + t * seLoa];
    }
  }
  return { n, bias, sd, z, loaLow, loaHigh, biasCi, loaLowCi, loaHighCi };
}

/** Bias and SD of the differences, without the quantiles (for the bootstrap draws). */
function biasSd(ref: readonly number[], prod: readonly number[], d: DifferenceScale): { bias: number; sd: number } {
  const n = ref.length;
  const diffs = differences(ref, prod, d);
  let s = 0;
  for (const v of diffs) s += v;
  const bias = s / n;
  let q = 0;
  for (const v of diffs) q += (v - bias) * (v - bias);
  return { bias, sd: n < 2 ? NaN : Math.sqrt(q / (n - 1)) };
}

interface Moments {
  n: number;
  mx: number;
  my: number;
  sx2: number;
  sy2: number;
  sxy: number;
}

function moments(x: readonly number[], y: readonly number[]): Moments {
  if (x.length !== y.length) throw new Error('Lin’s CCC needs pairs.');
  const n = x.length;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    sx += x[i]!;
    sy += y[i]!;
  }
  const mx = sx / n;
  const my = sy / n;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i]! - mx;
    const b = y[i]! - my;
    xx += a * a;
    yy += b * b;
    xy += a * b;
  }
  return { n, mx, my, sx2: xx / n, sy2: yy / n, sxy: xy / n };
}

function cccOf(m: Moments): number {
  const den = m.sx2 + m.sy2 + (m.mx - m.my) * (m.mx - m.my);
  return m.n === 0 || den === 0 ? NaN : (2 * m.sxy) / den;
}

/** Lin's concordance correlation coefficient; NaN with no pairs or when both sides are one same constant. */
export function linCcc(x: readonly number[], y: readonly number[]): number {
  return cccOf(moments(x, y));
}

export interface LinCccInterval {
  estimate: number;
  pearson: number;
  low: number;
  high: number;
}

/**
 * Lin's CCC with its Fisher-z (1 − α) interval. The bounds are NaN below 3
 * pairs, when a side does not vary (Pearson's r, which the standard error
 * needs, is undefined), and when ρc is ±1 (z is infinite).
 */
export function linCccInterval(x: readonly number[], y: readonly number[], alpha: number): LinCccInterval {
  const m = moments(x, y);
  const p = cccOf(m);
  const r = m.sx2 > 0 && m.sy2 > 0 ? m.sxy / Math.sqrt(m.sx2 * m.sy2) : NaN;
  const out = { estimate: p, pearson: r, low: NaN, high: NaN };
  if (m.n < 3 || !Number.isFinite(p) || !Number.isFinite(r) || r === 0 || Math.abs(p) >= 1) return out;
  const u = (m.my - m.mx) / Math.pow(m.sx2 * m.sy2, 0.25);
  const v =
    ((1 - r * r) * p * p * (1 - p * p)) / (r * r) + (2 * p * p * p * (1 - p) * u * u) / r - (p * p * p * p * u * u * u * u) / (2 * r * r);
  const sep = Math.sqrt(v / (m.n - 2));
  const se = sep / (1 - p * p);
  const zt = Math.atanh(p);
  const q = normalQuantile(1 - alpha / 2);
  if (!Number.isFinite(se)) return out;
  return { ...out, low: Math.tanh(zt - q * se), high: Math.tanh(zt + q * se) };
}

/** The form of the ICC this engine reports, in words, so no reader has to guess which of the ten it is. */
export const ICC_A1_FORM =
  'ICC(A,1): two-way random effects, absolute agreement, single measure (McGraw & Wong 1996; Shrout & Fleiss ICC(2,1)). A constant offset between product and reference lowers it.';

export interface IccA1 {
  estimate: number;
  /** F-based (1 − α) interval with Satterthwaite's degrees of freedom; NaN when it is not given (see `note`). */
  low: number;
  high: number;
  /** The F test of ICC = 0 (rows against error). */
  f: number;
  df1: number;
  df2: number;
  note: string | null;
}

/**
 * ICC(A,1) of reference and product on the same units, from the two-way
 * ANOVA of `agreement/icc.ts` (cases × 2 raters). NaN below 2 pairs.
 */
export function iccA1(ref: readonly number[], prod: readonly number[], alpha: number): IccA1 {
  if (ref.length !== prod.length) throw new Error('The ICC needs pairs.');
  if (ref.length < 2) return { estimate: NaN, low: NaN, high: NaN, f: NaN, df1: NaN, df2: NaN, note: 'The ICC needs at least 2 units.' };
  const e = intraclassCorrelation(
    ref.map((r, i) => [r, prod[i]!]),
    1 - alpha,
  ).icc21;
  return { estimate: e.icc, low: e.low, high: e.high, f: e.f, df1: e.df1, df2: e.df2, note: e.note ?? null };
}

/** ICC(A,1) alone, NaN where it is undefined (for the bootstrap draws). */
function iccOnly(ref: readonly number[], prod: readonly number[]): number {
  if (ref.length < 2) return NaN;
  return intraclassCorrelation(ref.map((r, i) => [r, prod[i]!])).icc21.icc;
}

export interface ContinuousAgreementOptions<T> {
  /** The reference's and the product's value of a row. */
  ref: (row: T) => number;
  prod: (row: T) => number;
  /** How Bland-Altman differences are taken. Lin's CCC and the ICC always read the values as they are. */
  differences: DifferenceScale;
  alpha: number;
  /** The cluster bootstrap: what is resampled, each row's sort key, B and the seed. */
  bootstrap: { clusterOf: (row: T) => string; unitKey: (row: T) => string; B: number; seed: number };
  /** Also compute ICC(A,1) (scored endpoints; H1's counts do not report it). */
  icc: boolean;
}

export interface ContinuousAgreementStats {
  n: number;
  limits: LimitsOfAgreement;
  ccc: LinCccInterval;
  icc: IccA1 | null;
  /** A cluster bootstrap of each statistic; percentile limits. */
  boot: {
    bias: ClusterBootstrapStat;
    loaLow: ClusterBootstrapStat;
    loaHigh: ClusterBootstrapStat;
    ccc: ClusterBootstrapStat;
    icc: ClusterBootstrapStat | null;
  };
}

/**
 * Bland-Altman, Lin's CCC and (when asked) ICC(A,1) of the rows, with their
 * analytic intervals and a cluster bootstrap of each. The rows must be the
 * ones with both values; the caller decides which those are.
 */
export function continuousAgreement<T>(rows: readonly T[], o: ContinuousAgreementOptions<T>): ContinuousAgreementStats {
  const refOf = (rs: readonly T[]) => rs.map(o.ref);
  const prodOf = (rs: readonly T[]) => rs.map(o.prod);
  const ref = refOf(rows);
  const prod = prodOf(rows);
  const limits = limitsOfAgreement(ref, prod, o.alpha, o.differences);
  const z = limits.z;
  const opts = { ...o.bootstrap, alpha: o.alpha };
  const boot = (stat: (draw: readonly T[]) => number) => clusterRowsBootstrap(rows, stat, opts);
  const ofBiasSd = (stat: (b: { bias: number; sd: number }) => number) => boot((draw) => stat(biasSd(refOf(draw), prodOf(draw), o.differences)));
  const cccBoot = boot((draw) => linCcc(refOf(draw), prodOf(draw)));
  const biasBoot = ofBiasSd((b) => b.bias);
  const lowBoot = ofBiasSd((b) => b.bias - z * b.sd);
  const highBoot = ofBiasSd((b) => b.bias + z * b.sd);
  const iccBoot = o.icc ? boot((draw) => iccOnly(refOf(draw), prodOf(draw))) : null;
  return {
    n: rows.length,
    limits,
    ccc: linCccInterval(ref, prod, o.alpha),
    icc: o.icc ? iccA1(ref, prod, o.alpha) : null,
    boot: { bias: biasBoot, loaLow: lowBoot, loaHigh: highBoot, ccc: cccBoot, icc: iccBoot },
  };
}
