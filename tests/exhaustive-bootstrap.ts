/**
 * An exhaustive-bootstrap reference for tests (#288 E9). Test code only.
 *
 * On small data every bootstrap resample can be listed. Drawing m clusters
 * with replacement out of m gives the multiset with counts c₁ … c_m
 * (Σcᵢ = m) in m! / (c₁! ⋯ c_m!) of the m^m equally likely ordered draws, and
 * there are C(2m − 1, m) multisets (Fisher & Hall 1991, "Bootstrap algorithms
 * for small samples", J. Stat. Plan. Inference 27: 157–169). With strata, the
 * strata are drawn independently, so the weight is the product. Evaluating the
 * statistic on every multiset with its weight gives the ideal bootstrap
 * distribution (B = ∞) exactly, as the limit the app's seeded bootstrap must
 * approach. No random numbers are needed, so no generator has to match.
 *
 * Weights are kept as whole numbers of ordered draws (at most 8⁸ here), so
 * shares and cumulative shares are exact ratios of integers.
 *
 * Quantile rule. Every bootstrap in the app sorts its finite draws and reads a
 * percentile limit at one order statistic (nearest rank, index
 * round(p · (N − 1)), 0-based); the benchmark median interval floors and ceils
 * that index, and the rank figure interpolates (Hyndman & Fan type 7). As
 * N → ∞ all three tend to the same value of the ideal distribution: the
 * smallest atom x with F(x) > p (the left-continuous inverse of F, except
 * where F(x) = p exactly, where a finite B may land on either neighbour).
 * {@link ExactDistribution.quantile} is that limit, and
 * {@link ExactDistribution.window} the atoms a run with N finite draws may
 * return within the Monte Carlo tolerance {@link mcTolerance}.
 */
import { normalCdf, normalQuantile } from '../src/lib/stats/normal';

/** One value of the ideal bootstrap distribution, with the number of ordered draws that give it. */
export interface Atom {
  value: number;
  weight: number;
}

/** Atoms closer than this (relative) are one value: the same ratio summed in another order. */
const SAME = 1e-12;
const same = (a: number, b: number) =>
  Math.abs(a - b) <= SAME * Math.max(1, Math.abs(a), Math.abs(b));

/** The ideal bootstrap distribution of a statistic, conditional on a finite value (as the app drops the rest). */
export class ExactDistribution {
  /** Every ordered draw, finite or not: ∏ m_s^{m_s}. */
  readonly total: number;
  /** Distinct multisets listed. */
  readonly multisets: number;
  /** Ordered draws whose statistic is not finite (the app's degenerate draws). */
  readonly degenerate: number;
  /** Finite values, ascending, equal values merged. */
  readonly atoms: readonly Atom[];
  /** Ordered draws with a finite value. */
  readonly finite: number;
  private readonly cum: number[];

  constructor(total: number, multisets: number, degenerate: number, raw: Atom[]) {
    this.total = total;
    this.multisets = multisets;
    this.degenerate = degenerate;
    raw.sort((a, b) => a.value - b.value);
    const atoms: Atom[] = [];
    for (const a of raw) {
      const last = atoms[atoms.length - 1];
      if (last && same(last.value, a.value)) last.weight += a.weight;
      else atoms.push({ ...a });
    }
    this.atoms = atoms;
    this.finite = total - degenerate;
    let s = 0;
    this.cum = atoms.map((a) => (s += a.weight));
  }

  /** Share of all ordered draws that are degenerate. */
  get degenerateShare(): number {
    return this.degenerate / this.total;
  }

  /** P(T ≤ x) among finite draws. */
  cdf(x: number): number {
    let w = 0;
    for (let i = 0; i < this.atoms.length; i++)
      if (this.atoms[i]!.value <= x || same(this.atoms[i]!.value, x)) w = this.cum[i]!;
    return w / this.finite;
  }

  /** P(T < x) and P(T = x) among finite draws. */
  below(x: number): { less: number; equal: number } {
    let less = 0;
    let equal = 0;
    for (const a of this.atoms) {
      if (same(a.value, x)) equal += a.weight;
      else if (a.value < x) less += a.weight;
    }
    return { less: less / this.finite, equal: equal / this.finite };
  }

  /** Mean and variance of T among finite draws. */
  moments(): { mean: number; variance: number } {
    let m = 0;
    for (const a of this.atoms) m += a.value * a.weight;
    m /= this.finite;
    let v = 0;
    for (const a of this.atoms) v += (a.value - m) ** 2 * a.weight;
    return { mean: m, variance: v / this.finite };
  }

  private index(p: number): number {
    // Smallest atom with F(x) > p, compared in whole numbers of draws.
    const target = p * this.finite;
    for (let i = 0; i < this.atoms.length; i++) if (this.cum[i]! > target) return i;
    return this.atoms.length - 1;
  }

  /** The B = ∞ limit of the app's percentile rule at level p. */
  quantile(p: number): number {
    return this.atoms[this.index(p)]!.value;
  }

  /**
   * The values a run with Monte Carlo tolerance `eps` (in probability) may
   * return at level p: from the limit at p − eps to the limit at p + eps.
   * `exact` is true when that is a single atom, so the run must return it.
   */
  window(p: number, eps: number): { low: number; high: number; exact: boolean; margin: number } {
    const lo = this.index(Math.max(0, p - eps));
    const hi = this.index(Math.min(1, p + eps));
    const i = this.index(p);
    // How far p is from the nearest jump of F, in probability.
    const margin = Math.min(
      Math.abs(this.cum[i]! / this.finite - p),
      i > 0 ? Math.abs(p - this.cum[i - 1]! / this.finite) : Infinity
    );
    return { low: this.atoms[lo]!.value, high: this.atoms[hi]!.value, exact: lo === hi, margin };
  }

  /** Two-sided bootstrap p-value against `v`, as the app counts it: min(1, 2 · min(P(T ≤ v), P(T ≥ v))). */
  pValue(v: number): number {
    let leq = 0;
    let geq = 0;
    for (const a of this.atoms) {
      if (a.value <= v || same(a.value, v)) leq += a.weight;
      if (a.value >= v || same(a.value, v)) geq += a.weight;
    }
    return Math.min(1, (2 * Math.min(leq, geq)) / this.finite);
  }

  /** Kolmogorov distance between this distribution and the empirical one of `draws` (finite values). */
  ksDistance(draws: readonly number[]): number {
    const s = [...draws].sort((a, b) => a - b);
    let worst = 0;
    let j = 0;
    for (let i = 0; i < this.atoms.length; i++) {
      const x = this.atoms[i]!.value;
      while (j < s.length && (s[j]! < x || same(s[j]!, x))) j++;
      worst = Math.max(worst, Math.abs(j / s.length - this.cum[i]! / this.finite));
    }
    return worst;
  }

  /**
   * BCa levels (Efron 1987) from the ideal distribution: the bias correction
   * z₀ = Φ⁻¹(P(T < θ̂) + ½ P(T = θ̂)) with `ties: 'mid'` (the app's
   * reader-band rule), or Φ⁻¹(P(T < θ̂)) with `ties: 'below'` (R's boot), and
   * the acceleration a from leave-one-out values. The interval is
   * `quantile(level)` at the returned levels.
   */
  bcaLevels(
    observed: number,
    jackknife: readonly number[],
    alphas: readonly number[],
    ties: 'mid' | 'below' = 'mid'
  ): { z0: number; a: number; levels: number[] } {
    const b = this.below(observed);
    const share = b.less + (ties === 'mid' ? 0.5 * b.equal : 0);
    const z0 = normalQuantile(share);
    const a = acceleration(jackknife);
    return { z0, a, levels: alphas.map((al) => bcaLevel(z0, a, al)) };
  }
}

/** Jackknife acceleration Σ(θ̄ − θ₍ᵢ₎)³ / (6 (Σ(θ̄ − θ₍ᵢ₎)²)^{3/2}); 0 when the values do not vary. */
export function acceleration(jackknife: readonly number[]): number {
  const m = jackknife.reduce((s, x) => s + x, 0) / jackknife.length;
  let s2 = 0;
  let s3 = 0;
  for (const x of jackknife) {
    s2 += (m - x) ** 2;
    s3 += (m - x) ** 3;
  }
  return s2 > 0 ? s3 / (6 * s2 ** 1.5) : 0;
}

/** The BCa level for nominal level α: Φ(z₀ + (z₀ + z_α) / (1 − a (z₀ + z_α))). */
export function bcaLevel(z0: number, a: number, alpha: number): number {
  const z = normalQuantile(alpha);
  return normalCdf(z0 + (z0 + z) / (1 - a * (z0 + z)));
}

/** Every composition of m into m non-negative parts, with its multinomial weight m!/∏cᵢ!. */
function compositions(m: number): { counts: number[]; weight: number }[] {
  const fact = [1];
  for (let i = 1; i <= m; i++) fact.push(fact[i - 1]! * i);
  const out: { counts: number[]; weight: number }[] = [];
  const c = new Array<number>(m).fill(0);
  const rec = (i: number, left: number) => {
    if (i === m - 1) {
      c[i] = left;
      let w = fact[m]!;
      for (const x of c) w /= fact[x]!;
      out.push({ counts: [...c], weight: Math.round(w) });
      return;
    }
    for (let x = left; x >= 0; x--) {
      c[i] = x;
      rec(i + 1, left - x);
    }
  };
  if (m > 0) rec(0, m);
  return out;
}

/** C(2m − 1, m): the number of distinct bootstrap resamples of m items. */
export function multisetCount(m: number): number {
  let r = 1;
  for (let i = 1; i <= m; i++) r = (r * (m - 1 + i)) / i;
  return Math.round(r);
}

/**
 * The ideal bootstrap distribution of `statistic`, resampling `groupSizes[s]`
 * clusters with replacement within each group (stratum) s. `statistic` gets,
 * per group, the count of times each of its clusters was drawn.
 */
export function exhaustiveBootstrap(
  groupSizes: readonly number[],
  statistic: (counts: readonly (readonly number[])[]) => number
): ExactDistribution {
  return exhaustiveBootstrapMany(groupSizes, (c) => [statistic(c)])[0]!;
}

/** {@link exhaustiveBootstrap} of several statistics at once (one pass over the multisets). */
export function exhaustiveBootstrapMany(
  groupSizes: readonly number[],
  statistics: (counts: readonly (readonly number[])[]) => readonly number[]
): ExactDistribution[] {
  const per = groupSizes.map((m) => compositions(m));
  let total = 1;
  for (const m of groupSizes) total *= m ** m;
  const raw: Atom[][] = [];
  const degenerate: number[] = [];
  let multisets = 0;
  const picked: number[][] = [];
  const rec = (g: number, weight: number) => {
    if (g === per.length) {
      multisets++;
      const vs = statistics(picked);
      vs.forEach((v, i) => {
        raw[i] ??= [];
        degenerate[i] ??= 0;
        if (Number.isFinite(v)) raw[i]!.push({ value: v, weight });
        else degenerate[i]! += weight;
      });
      return;
    }
    for (const comp of per[g]!) {
      picked[g] = comp.counts;
      rec(g + 1, weight * comp.weight);
    }
  };
  rec(0, 1);
  return raw.map((r, i) => new ExactDistribution(total, multisets, degenerate[i]!, r));
}

/** The items of one group repeated as often as they were drawn, in group order. */
export function expand<T>(items: readonly T[], counts: readonly number[]): T[] {
  const out: T[] = [];
  items.forEach((x, i) => {
    for (let k = 0; k < counts[i]!; k++) out.push(x);
  });
  return out;
}

/**
 * Monte Carlo tolerance, in probability, for a percentile read from `n`
 * finite draws: 6 binomial standard errors at level p (a fixed seed is
 * deterministic, but a correct bootstrap with any seed falls outside this
 * about once in 10⁹ checks).
 */
export function mcTolerance(p: number, n: number): number {
  return 6 * Math.sqrt((p * (1 - p)) / n);
}

/** Dvoretzky–Kiefer–Wolfowitz bound on the Kolmogorov distance of `n` draws, at probability 10⁻⁹ of being exceeded. */
export function dkwTolerance(n: number): number {
  return Math.sqrt(Math.log(2e9) / (2 * n));
}

/** The app's percentile rule on sorted finite draws: index round(p · (N − 1)), 0-based. */
export function nearestRank(sorted: readonly number[], p: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]!;
}
