/**
 * Agreement between two or more readers who each give a case a category
 * (or a number), with ratings missing where a reader did not read a case.
 *
 * Input is a cases × readers matrix; `null` or `undefined` is a missing
 * rating. Categories compare by their text (`1` and `'1'` are the same);
 * when every category is a number, `1` and `1.0` are the same too.
 *
 *  - Fleiss' kappa (Fleiss 1971), in Gwet's form for missing ratings
 *    (Gwet 2014, Handbook of Inter-Rater Reliability, 4th ed., ch. 2 and 5):
 *    pa averages the agreeing pairs per case over cases with at least two
 *    ratings; pe = Σ_k π_k², π_k the mean share of category k per case.
 *  - Gwet's AC1 (Gwet 2008): the same pa, with pe = Σ_k π_k(1 − π_k)/(q − 1).
 *    Unlike kappa it does not collapse when one category dominates.
 *  - Krippendorff's alpha (Krippendorff 2004; 2011, "Computing
 *    Krippendorff's alpha-reliability"), nominal or interval: 1 − D_o / D_e
 *    over the pairable values (cases with two or more ratings).
 *
 * The standard errors are Gwet's linearised variance estimators, with a
 * Student-t interval on n − 1 degrees of freedom and the upper bound capped
 * at 1, as in Gwet's irrCAC package. Tests check every value against
 * published examples and irrCAC (tests/agreement.test.ts). Pure.
 */
import { studentTQuantile } from '../stats/paired-t';

export type Rating = string | number | null | undefined;

export interface ChanceCorrected {
  coefficient: number;
  /** Observed agreement. */
  pa: number;
  /** Agreement expected by chance. */
  pe: number;
  /** Standard error (Gwet's variance estimator); NaN with fewer than two cases. */
  se: number;
  /** Confidence interval, upper bound capped at 1. */
  low: number;
  high: number;
  /** Cases with at least one rating. */
  cases: number;
  /** Cases with two or more ratings (the ones that carry agreement). */
  pairedCases: number;
  categories: string[];
  /** Why the coefficient (and its interval) is undefined, when it is. */
  undefinedReason?: string;
}

interface Counts {
  categories: string[];
  /** Per case: ratings per category. */
  r: number[][];
  /** Per case: number of ratings. */
  ri: number[];
}

const keyOf = (v: Rating): string | null => (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? null : String(v).trim() || null);

/**
 * When every category is a number, "1", "1.0" and "01" are one category:
 * the text is replaced by the number's own text. Otherwise text is kept as is.
 */
function numericNormaliser(keys: Iterable<string>): (k: string) => string {
  const all = [...keys];
  const numeric = all.length > 0 && all.every((k) => k.trim() !== '' && Number.isFinite(Number(k)));
  return numeric ? (k) => String(Number(k)) : (k) => k;
}

function countRatings(ratings: readonly (readonly Rating[])[], categories?: readonly (string | number)[]): Counts {
  const raw = new Set<string>(categories?.map(String));
  for (const row of ratings) for (const v of row) {
    const k = keyOf(v);
    if (k !== null) raw.add(k);
  }
  const norm = numericNormaliser(raw);
  const seen = new Set([...raw].map(norm));
  categories = categories ? [...new Set(categories.map((c) => norm(String(c))))] : undefined;
  const cats = categories ? categories.map(String) : [...seen].sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  for (const k of seen) if (!cats.includes(k)) throw new Error(`Rating "${k}" is not one of the categories given.`);
  const index = new Map(cats.map((c, i) => [c, i]));
  const r: number[][] = [];
  const ri: number[] = [];
  for (const row of ratings) {
    const counts = new Array<number>(cats.length).fill(0);
    let n = 0;
    for (const v of row) {
      const raw = keyOf(v);
      if (raw === null) continue;
      counts[index.get(norm(raw))!]!++;
      n++;
    }
    // Cases nobody rated carry nothing.
    if (n === 0) continue;
    r.push(counts);
    ri.push(n);
  }
  return { categories: cats, r, ri };
}

/**
 * Shared core of Fleiss' kappa and AC1: pa, π, and the per-case terms of
 * Gwet's variance; `chance` gives pe and each case's pe term from π.
 */
function chanceCorrected(
  ratings: readonly (readonly Rating[])[],
  opts: { categories?: readonly (string | number)[]; confidence?: number },
  chance: (pi: number[], q: number) => { pe: number; peCase: (counts: number[], ri: number) => number }
): ChanceCorrected {
  const { categories, r, ri } = countRatings(ratings, opts.categories);
  const n = r.length;
  const q = categories.length;
  const paired = ri.filter((x) => x >= 2).length;
  if (paired === 0) throw new Error('Agreement needs at least one case with two or more ratings.');
  const paCase = r.map((counts, i) => (ri[i]! >= 2 ? counts.reduce((s, c) => s + c * (c - 1), 0) / (ri[i]! * (ri[i]! - 1)) : 0));
  const pa = paCase.reduce((s, x) => s + x, 0) / paired;
  if (q < 2) {
    // One category only: chance agreement is 1 and the coefficient is 0/0.
    return {
      coefficient: NaN,
      pa,
      pe: 1,
      se: NaN,
      low: NaN,
      high: NaN,
      cases: n,
      pairedCases: paired,
      categories,
      undefinedReason: `Every rating is "${categories[0] ?? ''}", so agreement expected by chance is 1 and the coefficient is undefined. Declare the categories (for example yes, no) to get AC1.`,
    };
  }
  const pi = categories.map((_, k) => r.reduce((s, counts, i) => s + counts[k]! / ri[i]!, 0) / n);
  const { pe, peCase } = chance(pi, q);
  if (pe >= 1 - 1e-12) {
    return {
      coefficient: NaN,
      pa,
      pe,
      se: NaN,
      low: NaN,
      high: NaN,
      cases: n,
      pairedCases: paired,
      categories,
      undefinedReason: 'Agreement expected by chance is 1 (every rating falls in one category), so the coefficient is undefined (0/0).',
    };
  }
  const coefficient = (pa - pe) / (1 - pe);
  // Gwet's linearised variance (sampling fraction 0: an infinite population of cases).
  let ss = 0;
  for (let i = 0; i < n; i++) {
    const kappaI = ((n / paired) * (paCase[i]! - (ri[i]! >= 2 ? pe : 0))) / (1 - pe);
    const x = kappaI - (2 * (1 - coefficient) * (peCase(r[i]!, ri[i]!) - pe)) / (1 - pe);
    ss += (x - coefficient) ** 2;
  }
  const se = n > 1 ? Math.sqrt(ss / (n * (n - 1))) : NaN;
  const conf = opts.confidence ?? 0.95;
  const t = n > 1 ? studentTQuantile(1 - (1 - conf) / 2, n - 1) : NaN;
  return {
    coefficient,
    pa,
    pe,
    se,
    low: coefficient - t * se,
    high: Math.min(1, coefficient + t * se),
    cases: n,
    pairedCases: paired,
    categories,
  };
}

/** Fleiss' kappa for two or more readers (cases × readers; null = not rated). */
export function fleissKappa(
  ratings: readonly (readonly Rating[])[],
  opts: { categories?: readonly (string | number)[]; confidence?: number } = {}
): ChanceCorrected {
  return chanceCorrected(ratings, opts, (pi) => ({
    pe: pi.reduce((s, p) => s + p * p, 0),
    peCase: (counts, ri) => counts.reduce((s, c, k) => s + c * pi[k]!, 0) / ri,
  }));
}

/** Gwet's AC1 for two or more readers (cases × readers; null = not rated). */
export function gwetAC1(
  ratings: readonly (readonly Rating[])[],
  opts: { categories?: readonly (string | number)[]; confidence?: number } = {}
): ChanceCorrected {
  return chanceCorrected(ratings, opts, (pi, q) => ({
    pe: pi.reduce((s, p) => s + p * (1 - p), 0) / (q - 1),
    peCase: (counts, ri) => counts.reduce((s, c, k) => s + c * (1 - pi[k]!), 0) / (ri * (q - 1)),
  }));
}

export type AlphaLevel = 'nominal' | 'interval';

export interface AlphaResult {
  alpha: number;
  level: AlphaLevel;
  /** Observed and expected disagreement. */
  observed: number;
  expected: number;
  /** Pairable values: ratings in cases with two or more ratings. */
  pairable: number;
  pairedCases: number;
  /** Why alpha is undefined, when it is. */
  undefinedReason?: string;
}

/**
 * Krippendorff's alpha (cases × readers; null = not rated). Interval needs
 * numbers. Every pair of ratings within a case counts, weighted 1/(m − 1)
 * for a case with m ratings; D_e uses every pair of pairable values.
 */
export function krippendorffAlpha(ratings: readonly (readonly Rating[])[], level: AlphaLevel): AlphaResult {
  const norm = numericNormaliser(ratings.flatMap((row) => row.map(keyOf).filter((v): v is string => v !== null)));
  const units: string[][] = [];
  for (const row of ratings) {
    const vals = row.map(keyOf).filter((v): v is string => v !== null).map(norm);
    if (vals.length >= 2) units.push(vals);
  }
  const all = units.flat();
  const n = all.length;
  if (n < 2) throw new Error('Krippendorff’s alpha needs at least one case with two or more ratings.');
  let num: (s: string) => number = () => 0;
  if (level === 'interval') {
    num = (s) => {
      const x = Number(s);
      if (!Number.isFinite(x)) throw new Error(`Interval alpha needs numbers; "${s}" is not one.`);
      return x;
    };
  }
  /** Σ over ordered pairs i ≠ j of δ²(v_i, v_j). */
  const pairSum = (vals: string[]): number => {
    if (level === 'nominal') {
      const c = new Map<string, number>();
      for (const v of vals) c.set(v, (c.get(v) ?? 0) + 1);
      let same = 0;
      for (const k of c.values()) same += k * k;
      return vals.length * vals.length - same;
    }
    const xs = vals.map(num);
    const s = xs.reduce((a, b) => a + b, 0);
    const s2 = xs.reduce((a, b) => a + b * b, 0);
    return 2 * (xs.length * s2 - s * s);
  };
  const observed = units.reduce((acc, u) => acc + pairSum(u) / (u.length - 1), 0) / n;
  const expected = pairSum(all) / (n * (n - 1));
  return {
    // No variation at all: alpha is undefined (Krippendorff 2011).
    alpha: expected === 0 ? NaN : 1 - observed / expected,
    level,
    observed,
    expected,
    pairable: n,
    pairedCases: units.length,
    ...(expected === 0 ? { undefinedReason: 'Every value is the same, so there is no disagreement to expect by chance and alpha is undefined (0/0).' } : {}),
  };
}
