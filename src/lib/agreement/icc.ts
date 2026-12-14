/**
 * Intraclass correlation for continuous values several readers measured on
 * the same cases (volumes, diameters), after Shrout & Fleiss (1979),
 * "Intraclass correlations: uses in assessing rater reliability",
 * Psychological Bulletin 86(2):420-428, from a two-way ANOVA without
 * replication (cases × readers, complete):
 *
 *  - ICC(2,1): two-way random effects, absolute agreement, single reader.
 *    Readers are a sample of readers; a reader who measures everything 10%
 *    larger lowers it.
 *  - ICC(3,1): two-way mixed effects, consistency, single reader. These
 *    readers only; a constant offset between readers does not lower it.
 *
 * Confidence intervals: F-based, for ICC(2,1) with Satterthwaite's degrees
 * of freedom (McGraw & Wong 1996, Psychological Methods 1(1):30-46, as in
 * pingouin and R's irr). Checked against the paper's worked example and
 * pingouin in tests/agreement.test.ts. Pure.
 */
import { ibeta } from '../stats/corrected-tests';

/** P(F ≤ x) for an F distribution with d1, d2 degrees of freedom. */
function fCdf(x: number, d1: number, d2: number): number {
  if (x <= 0) return 0;
  return ibeta((d1 * x) / (d1 * x + d2), d1 / 2, d2 / 2);
}

/** F quantile by bracketing and bisection on {@link fCdf}. */
function fQuantile(p: number, d1: number, d2: number): number {
  let lo = 0;
  let hi = 1;
  while (fCdf(hi, d1, d2) < p) {
    lo = hi;
    hi *= 2;
    if (hi > 1e12) return Infinity;
  }
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (fCdf(mid, d1, d2) < p) lo = mid;
    else hi = mid;
    if (hi - lo <= 1e-14 * Math.max(1, hi)) break;
  }
  return 0.5 * (lo + hi);
}

export interface IccEstimate {
  icc: number;
  low: number;
  high: number;
  /** F test of ICC = 0 (rows against error). */
  f: number;
  /** Why the estimate or its interval is not given, when it is not. */
  note?: string;
  df1: number;
  df2: number;
  p: number;
}

export interface IccResult {
  /** Two-way random effects, absolute agreement, single reader. */
  icc21: IccEstimate;
  /** Two-way mixed effects, consistency, single reader. */
  icc31: IccEstimate;
  cases: number;
  readers: number;
  /** Mean squares: cases (rows), readers (columns), residual. */
  msr: number;
  msc: number;
  mse: number;
}

/**
 * An interval that does not contain its estimate, or whose ends are the
 * wrong way round, is not reported (both ends NaN, with a note).
 */
function checkedInterval(e: IccEstimate): IccEstimate {
  const eps = 1e-12;
  if (Number.isFinite(e.low) && Number.isFinite(e.high) && e.low <= e.icc + eps && e.icc <= e.high + eps) return e;
  return { ...e, low: NaN, high: NaN, note: 'The interval is not reported: its bounds do not bracket the estimate for these data.' };
}

/**
 * No residual variation (MSE = 0): every reader gives every case the same
 * value up to a constant per reader. ICC(3,1) is then 1 exactly, with the
 * interval [1, 1]; ICC(2,1) is still defined from the reader offsets, but
 * its F-based interval needs a residual and is not given. With no variation
 * between cases either, both are undefined (0/0).
 */
function noResidual(m: { n: number; k: number; msr: number; msc: number; df1: number; df2: number }): IccResult {
  const { n, k, msr, msc, df1, df2 } = m;
  const base = { f: Infinity, df1, df2, p: 0 };
  if (msr === 0) {
    const note = 'Undefined: no variation between cases and none between readers beyond a constant (0/0).';
    const none: IccEstimate = { icc: NaN, low: NaN, high: NaN, f: NaN, df1, df2, p: NaN, note };
    return { icc21: none, icc31: none, cases: n, readers: k, msr, msc, mse: 0 };
  }
  const icc2 = msr / (msr + (k * msc) / n);
  return {
    icc31: { icc: 1, low: 1, high: 1, ...base, note: 'Readers agree exactly up to a constant per reader (no residual variation).' },
    icc21: {
      icc: icc2,
      low: NaN,
      high: NaN,
      ...base,
      note: 'No residual variation, so the F-based interval for ICC(2,1) cannot be computed.',
    },
    cases: n,
    readers: k,
    msr,
    msc,
    mse: 0,
  };
}

/**
 * ICC(2,1) and ICC(3,1) from a cases × readers matrix of numbers. Cases
 * with any missing value are left out (the two-way ANOVA needs complete rows).
 */
export function intraclassCorrelation(values: readonly (readonly (number | null | undefined)[])[], confidence = 0.95): IccResult {
  const rows = values.filter((r) => r.every((v) => typeof v === 'number' && Number.isFinite(v))) as number[][];
  const n = rows.length;
  const k = rows[0]?.length ?? 0;
  if (rows.some((r) => r.length !== k)) throw new Error('Every case needs a value from every reader.');
  if (n < 2 || k < 2) throw new Error('The ICC needs at least two cases and two readers with complete values.');
  const grand = rows.flat().reduce((s, v) => s + v, 0) / (n * k);
  const rowMeans = rows.map((r) => r.reduce((s, v) => s + v, 0) / k);
  const colMeans = Array.from({ length: k }, (_, j) => rows.reduce((s, r) => s + r[j]!, 0) / n);
  const ssr = k * rowMeans.reduce((s, m) => s + (m - grand) ** 2, 0);
  const ssc = n * colMeans.reduce((s, m) => s + (m - grand) ** 2, 0);
  const sst = rows.flat().reduce((s, v) => s + (v - grand) ** 2, 0);
  // Rounding can leave a tiny residual where readers agree exactly: treat it as none.
  const sseRaw = sst - ssr - ssc;
  const sse = Math.abs(sseRaw) <= 1e-12 * Math.max(1, sst) ? 0 : sseRaw;
  const msr = ssr / (n - 1);
  const msc = ssc / (k - 1);
  const mse = sse / ((n - 1) * (k - 1));
  const a = (1 - confidence) / 2;
  const df1 = n - 1;
  const df2 = (n - 1) * (k - 1);

  if (mse === 0) return noResidual({ n, k, msr, msc, df1, df2 });

  const f = msr / mse;
  const p = 1 - fCdf(f, df1, df2);

  // ICC(3,1) and its exact interval.
  const icc3 = (msr - mse) / (msr + (k - 1) * mse);
  const fl = f / fQuantile(1 - a, df1, df2);
  const fu = f * fQuantile(1 - a, df2, df1);
  const icc31 = checkedInterval({ icc: icc3, low: (fl - 1) / (fl + k - 1), high: (fu - 1) / (fu + k - 1), f, df1, df2, p });

  // ICC(2,1), with Satterthwaite's approximate degrees of freedom.
  const icc2 = (msr - mse) / (msr + (k - 1) * mse + (k * (msc - mse)) / n);
  const fj = msc / mse;
  const vn = (k - 1) * (n - 1) * (k * icc2 * fj + n * (1 + (k - 1) * icc2) - k * icc2) ** 2;
  const vd = (n - 1) * k * k * icc2 * icc2 * fj * fj + (n * (1 + (k - 1) * icc2) - k * icc2) ** 2;
  const v = vn / vd;
  const fs = fQuantile(1 - a, n - 1, v);
  const fi = fQuantile(1 - a, v, n - 1);
  const low2 = (n * (msr - fs * mse)) / (fs * (k * msc + (k * n - k - n) * mse) + n * msr);
  const high2 = (n * (fi * msr - mse)) / (k * msc + (k * n - k - n) * mse + n * fi * msr);
  const icc21 = checkedInterval({ icc: icc2, low: low2, high: high2, f, df1, df2, p });

  return { icc21, icc31, cases: n, readers: k, msr, msc, mse };
}
