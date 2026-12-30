/**
 * Embedding drift: has the distribution of the images themselves changed? The
 * scalar input checks in `drift.ts` only see DICOM header fields; a new
 * reconstruction kernel, a different patient mix or a detector fault can change
 * the pixels without changing any header. Here a reference window and a current
 * window of foundation-model embeddings (one vector per image) are compared
 * three ways:
 *
 *  - MMD² (maximum mean discrepancy, Gretton et al. 2012) with a Gaussian RBF
 *    kernel k(x, y) = exp(−‖x − y‖² / (2σ²)), σ = median pairwise distance of
 *    the pooled sample (median heuristic). Unbiased estimator; p-value from a
 *    seeded permutation test, p = (1 + #{MMD²_perm ≥ MMD²}) / (1 + B).
 *  - Domain classifier (classifier two-sample test, Lopez-Paz & Oquab 2017): an
 *    L2 logistic regression learns to tell reference from current on the
 *    leading principal components; its cross-validated AUC is the effect size
 *    (0.5 = indistinguishable, 1 = fully separable).
 *  - Kolmogorov–Smirnov on each leading principal component, Bonferroni-adjusted
 *    (Rabanser et al. 2019, "Failing loudly").
 *
 * Alarms use the same `DriftAlarm` shape as the other detectors (layer
 * "embedding"), so the Monitoring panel and the HTML report list them together.
 * Pure functions; the panel runs them in the foundation evaluation worker.
 */

import { fromFlat, type Embeddings } from '../foundation/eval/linalg';
import { crossValidateProbe } from '../foundation/eval/probe';
import { auroc } from '../metrics/classification';
import { normalCdf } from '../stats/normal';
import type { DriftAlarm } from './drift';
import { ksTwoSample } from './stats';
import { formatP } from '../ui/format';
import { minOf } from '../stats/extent';

/** Documented defaults. See docs/MONITORING.md, "Embedding drift". */
export const EMBEDDING_DRIFT_DEFAULTS = {
  /** Permutations for the MMD test. */
  permutations: 500,
  /** Hard cap on permutations, whatever is asked for. */
  maxPermutations: 5000,
  /** Each window is subsampled (seeded) to at most this many images: the kernel matrix grows as N². */
  maxPerWindow: 1000,
  /** Fewest images per window before the tests run. */
  minPerWindow: 20,
  seed: 1,
  /** Alarm below this p-value; warning below `pWarning`. */
  alpha: 0.01,
  pWarning: 0.05,
  /** Principal components given to the domain classifier. */
  classifierComponents: 32,
  /** L2 penalty of the domain classifier, on standardised components. */
  lambda: 1e-2,
  folds: 5,
  /** A significant classifier alarms only when its AUC reaches this; below it, a warning. */
  aucAlarm: 0.7,
  /** Principal components tested one by one with KS. */
  ksComponents: 10,
} as const;

export type EmbeddingDriftParameters = { -readonly [K in keyof typeof EMBEDDING_DRIFT_DEFAULTS]: number };

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** mulberry32: small, fast, seedable; the same generator the paired tests use. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleInPlace(a: number[] | Int32Array, rng: () => number): void {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = a[i]!;
    a[i] = a[j]!;
    a[j] = t;
  }
}

function checkWidths(X: Embeddings, Y: Embeddings): void {
  if (X.d !== Y.d) throw new Error(`Embedding widths differ (reference ${X.d}, current ${Y.d}); use one model for both sets.`);
}

function pool(X: Embeddings, Y: Embeddings): Embeddings {
  checkWidths(X, Y);
  const data = new Float64Array((X.n + Y.n) * X.d);
  data.set(X.data, 0);
  data.set(Y.data, X.n * X.d);
  return { n: X.n + Y.n, d: X.d, data };
}

/** Up to `max` rows chosen with `rng`, kept in their original order. */
function subsample(e: Embeddings, max: number, rng: () => number): Embeddings {
  if (e.n <= max) return e;
  const idx = Array.from({ length: e.n }, (_, i) => i);
  shuffleInPlace(idx, rng);
  const keep = idx.slice(0, max).sort((a, b) => a - b);
  const out = new Float64Array(max * e.d);
  keep.forEach((r, i) => out.set(e.data.subarray(r * e.d, (r + 1) * e.d), i * e.d));
  return { n: max, d: e.d, data: out };
}

/** Squared Euclidean distances between all rows, N × N. */
function sqDistances(Z: Embeddings): Float64Array {
  const { n, d, data } = Z;
  const norms = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let j = 0; j < d; j++) s += data[i * d + j]! ** 2;
    norms[i] = s;
  }
  const D = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let k = i + 1; k < n; k++) {
      // Direct differences: the ‖x‖² + ‖y‖² − 2x·y shortcut loses digits for close points.
      let s = 0;
      for (let j = 0; j < d; j++) {
        const t = data[i * d + j]! - data[k * d + j]!;
        s += t * t;
      }
      D[i * n + k] = s;
      D[k * n + i] = s;
    }
  }
  return D;
}

/** Median of the upper-triangle distances (NumPy's median: mean of the two middle values). */
function medianDistance(D: Float64Array, n: number): number {
  const m = (n * (n - 1)) / 2;
  if (m === 0) return NaN;
  const v = new Float64Array(m);
  let o = 0;
  for (let i = 0; i < n; i++) for (let k = i + 1; k < n; k++) v[o++] = Math.sqrt(D[i * n + k]!);
  v.sort();
  return m % 2 === 1 ? v[(m - 1) / 2]! : (v[m / 2 - 1]! + v[m / 2]!) / 2;
}

function positiveBandwidth(sigma: number, D: Float64Array): number {
  if (sigma > 0 && Number.isFinite(sigma)) return sigma;
  // All points identical, or more than half of the pairs: fall back to the mean distance.
  let s = 0;
  let c = 0;
  for (const v of D) {
    if (v > 0) {
      s += Math.sqrt(v);
      c++;
    }
  }
  return c > 0 ? s / c : 1;
}

/** RBF kernel matrix from squared distances, in place. */
function rbfFromSq(D: Float64Array, sigma: number): Float64Array {
  const g = 1 / (2 * sigma * sigma);
  for (let i = 0; i < D.length; i++) D[i] = Math.exp(-D[i]! * g);
  return D;
}

/** MMD²_u from a pooled kernel matrix: rows in `a` against the rest. */
function mmdFromKernel(K: Float64Array, N: number, a: ArrayLike<number>, rowSumTotal: Float64Array, total: number): number {
  const m = a.length;
  const n = N - m;
  // Ordered within-A sum (diagonal excluded) and the A-row totals give the rest.
  let saa = 0;
  let rows = 0;
  for (let p = 0; p < m; p++) {
    const i = a[p]!;
    rows += rowSumTotal[i]!;
    for (let q = p + 1; q < m; q++) saa += K[i * N + a[q]!]!;
  }
  saa *= 2;
  const sab = rows - saa;
  const sbb = total - saa - 2 * sab;
  return saa / (m * (m - 1)) + sbb / (n * (n - 1)) - (2 * sab) / (m * n);
}

// ---------------------------------------------------------------------------
// MMD
// ---------------------------------------------------------------------------

/** Median-heuristic bandwidth σ: the median Euclidean distance between rows of the pooled sample. */
export function medianHeuristic(X: Embeddings, Y: Embeddings): number {
  const Z = pool(X, Y);
  const D = sqDistances(Z);
  return positiveBandwidth(medianDistance(D, Z.n), D);
}

/**
 * Unbiased MMD² with k(x, y) = exp(−‖x − y‖² / (2σ²)):
 * Σ_{i≠j} k(xᵢ, xⱼ) / (m(m−1)) + Σ_{i≠j} k(yᵢ, yⱼ) / (n(n−1)) − 2 Σ k(xᵢ, yⱼ) / (mn).
 */
export function mmd2Unbiased(X: Embeddings, Y: Embeddings, sigma: number): number {
  const Z = pool(X, Y);
  if (X.n < 2 || Y.n < 2) throw new Error('MMD needs at least 2 items in each window.');
  const N = Z.n;
  const K = rbfFromSq(sqDistances(Z), sigma);
  const { rowSums, total } = kernelSums(K, N);
  return mmdFromKernel(K, N, Array.from({ length: X.n }, (_, i) => i), rowSums, total);
}

function kernelSums(K: Float64Array, N: number): { rowSums: Float64Array; total: number } {
  const rowSums = new Float64Array(N);
  let total = 0;
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let k = 0; k < N; k++) if (k !== i) s += K[i * N + k]!;
    rowSums[i] = s;
    total += s;
  }
  return { rowSums, total };
}

export interface MmdTestOptions {
  permutations?: number;
  seed?: number;
  /** Bandwidth; the median heuristic when omitted. */
  sigma?: number;
  maxPerWindow?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface MmdTestResult {
  mmd2: number;
  sigma: number;
  pValue: number;
  /** Permutations actually run (after the cap). */
  permutations: number;
  /** The requested count was above `maxPermutations`. */
  capped: boolean;
  /** 95th percentile of the permutation distribution: MMD² above it is unusual under no change. */
  nullQuantile95: number;
  seed: number;
  nReference: number;
  nCurrent: number;
  /** A window was larger than `maxPerWindow` and was subsampled. */
  subsampled: boolean;
}

/**
 * MMD² between the windows with a permutation p-value. The RNG is seeded, so
 * the same inputs and seed give the same p-value. Windows above
 * `maxPerWindow` are subsampled first with the same generator.
 */
export function mmdPermutationTest(X0: Embeddings, Y0: Embeddings, opts: MmdTestOptions = {}): MmdTestResult {
  checkWidths(X0, Y0);
  const seed = opts.seed ?? EMBEDDING_DRIFT_DEFAULTS.seed;
  const requested = Math.max(1, Math.floor(opts.permutations ?? EMBEDDING_DRIFT_DEFAULTS.permutations));
  const B = Math.min(requested, EMBEDDING_DRIFT_DEFAULTS.maxPermutations);
  const cap = opts.maxPerWindow ?? EMBEDDING_DRIFT_DEFAULTS.maxPerWindow;
  const rng = mulberry32(seed);
  const X = subsample(X0, cap, rng);
  const Y = subsample(Y0, cap, rng);
  if (X.n < 2 || Y.n < 2) throw new Error('MMD needs at least 2 items in each window.');
  const Z = pool(X, Y);
  const N = Z.n;
  const D = sqDistances(Z);
  const sigma = opts.sigma ?? positiveBandwidth(medianDistance(D, N), D);
  const K = rbfFromSq(D, sigma);
  const { rowSums, total } = kernelSums(K, N);
  const observed = mmdFromKernel(K, N, Array.from({ length: X.n }, (_, i) => i), rowSums, total);

  const perm = new Int32Array(N);
  for (let i = 0; i < N; i++) perm[i] = i;
  const nulls = new Float64Array(B);
  let exceed = 0;
  const every = Math.max(1, Math.floor(B / 50));
  for (let b = 0; b < B; b++) {
    shuffleInPlace(perm, rng);
    const v = mmdFromKernel(K, N, perm.subarray(0, X.n), rowSums, total);
    nulls[b] = v;
    if (v >= observed) exceed++;
    if (opts.onProgress && ((b + 1) % every === 0 || b + 1 === B)) opts.onProgress(b + 1, B);
  }
  nulls.sort();
  return {
    mmd2: observed,
    sigma,
    pValue: (1 + exceed) / (1 + B),
    permutations: B,
    capped: requested > B,
    nullQuantile95: nulls[Math.max(0, Math.ceil(0.95 * B) - 1)]!,
    seed,
    nReference: X.n,
    nCurrent: Y.n,
    subsampled: X.n < X0.n || Y.n < Y0.n,
  };
}

// ---------------------------------------------------------------------------
// PCA
// ---------------------------------------------------------------------------

export interface Pca {
  d: number;
  k: number;
  mean: Float64Array;
  /** k × d, row-major, orthonormal rows; largest |loading| of each row is positive. */
  components: Float64Array;
  /** Variance along each component (divisor N − 1). */
  variances: Float64Array;
  /** Trace of the covariance matrix (divisor N − 1). */
  totalVariance: number;
}

/** Eigen-decomposition of a small symmetric matrix (cyclic Jacobi); eigenvalues descending, vectors as columns. */
function jacobiEigen(A: Float64Array, m: number): { values: Float64Array; vectors: Float64Array } {
  const a = Float64Array.from(A);
  const v = new Float64Array(m * m);
  for (let i = 0; i < m; i++) v[i * m + i] = 1;
  for (let sweep = 0; sweep < 100; sweep++) {
    let off = 0;
    for (let p = 0; p < m; p++) for (let q = p + 1; q < m; q++) off += a[p * m + q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < m; p++) {
      for (let q = p + 1; q < m; q++) {
        const apq = a[p * m + q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const theta = (a[q * m + q]! - a[p * m + p]!) / (2 * apq);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < m; k++) {
          const akp = a[k * m + p]!;
          const akq = a[k * m + q]!;
          a[k * m + p] = c * akp - s * akq;
          a[k * m + q] = s * akp + c * akq;
        }
        for (let k = 0; k < m; k++) {
          const apk = a[p * m + k]!;
          const aqk = a[q * m + k]!;
          a[p * m + k] = c * apk - s * aqk;
          a[q * m + k] = s * apk + c * aqk;
        }
        for (let k = 0; k < m; k++) {
          const vkp = v[k * m + p]!;
          const vkq = v[k * m + q]!;
          v[k * m + p] = c * vkp - s * vkq;
          v[k * m + q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = Array.from({ length: m }, (_, i) => i).sort((x, y) => a[y * m + y]! - a[x * m + x]!);
  const values = new Float64Array(m);
  const vectors = new Float64Array(m * m);
  order.forEach((src, dst) => {
    values[dst] = a[src * m + src]!;
    for (let k = 0; k < m; k++) vectors[k * m + dst] = v[k * m + src]!;
  });
  return { values, vectors };
}

/** Orthonormalise the columns of a d × l matrix (modified Gram–Schmidt), in place. */
function orthonormalColumns(M: Float64Array, d: number, l: number): void {
  for (let c = 0; c < l; c++) {
    for (let p = 0; p < c; p++) {
      let dot = 0;
      for (let j = 0; j < d; j++) dot += M[j * l + c]! * M[j * l + p]!;
      for (let j = 0; j < d; j++) M[j * l + c]! -= dot * M[j * l + p]!;
    }
    let norm = 0;
    for (let j = 0; j < d; j++) norm += M[j * l + c]! ** 2;
    norm = Math.sqrt(norm);
    for (let j = 0; j < d; j++) M[j * l + c] = norm > 1e-300 ? M[j * l + c]! / norm : 0;
  }
}

/** Xc · V for centred rows (n × d) and V (d × l): n × l. */
function times(Xc: Float64Array, n: number, d: number, V: Float64Array, l: number): Float64Array {
  const out = new Float64Array(n * l);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < d; j++) {
      const x = Xc[i * d + j]!;
      if (x === 0) continue;
      for (let c = 0; c < l; c++) out[i * l + c]! += x * V[j * l + c]!;
    }
  }
  return out;
}

/** Xcᵀ · Y for centred rows (n × d) and Y (n × l): d × l. */
function timesT(Xc: Float64Array, n: number, d: number, Y: Float64Array, l: number): Float64Array {
  const out = new Float64Array(d * l);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < d; j++) {
      const x = Xc[i * d + j]!;
      if (x === 0) continue;
      for (let c = 0; c < l; c++) out[j * l + c]! += x * Y[i * l + c]!;
    }
  }
  return out;
}

/**
 * The `k` leading principal components. Randomised subspace iteration (Halko,
 * Martinsson & Tropp 2011) with 10 extra directions and 6 power steps, then a
 * Rayleigh–Ritz step; exact when d ≤ k + 10. Seeded, so repeatable.
 */
export function pcaTopK(X: Embeddings, kWanted: number, opts: { seed?: number } = {}): Pca {
  const { n, d } = X;
  if (n < 2) throw new Error('PCA needs at least 2 items.');
  const k = Math.max(1, Math.min(kWanted, d, n - 1));
  const mean = new Float64Array(d);
  for (let i = 0; i < n; i++) for (let j = 0; j < d; j++) mean[j]! += X.data[i * d + j]!;
  for (let j = 0; j < d; j++) mean[j]! /= n;
  const Xc = new Float64Array(n * d);
  let total = 0;
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < d; j++) {
      const v = X.data[i * d + j]! - mean[j]!;
      Xc[i * d + j] = v;
      total += v * v;
    }
  }
  const l = Math.min(d, k + 10);
  const rng = mulberry32(opts.seed ?? EMBEDDING_DRIFT_DEFAULTS.seed);
  let V: Float64Array = new Float64Array(d * l);
  if (l === d) {
    for (let j = 0; j < d; j++) V[j * l + j] = 1;
  } else {
    for (let i = 0; i < V.length; i++) V[i] = rng() - 0.5;
    orthonormalColumns(V, d, l);
    for (let it = 0; it < 6; it++) {
      V = timesT(Xc, n, d, times(Xc, n, d, V, l), l);
      orthonormalColumns(V, d, l);
    }
  }
  // Rayleigh–Ritz: B = (Xc V)ᵀ (Xc V), l × l.
  const XV = times(Xc, n, d, V, l);
  const Bm = new Float64Array(l * l);
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < l; a++) {
      const xa = XV[i * l + a]!;
      for (let b = a; b < l; b++) Bm[a * l + b]! += xa * XV[i * l + b]!;
    }
  }
  for (let a = 0; a < l; a++) for (let b = 0; b < a; b++) Bm[a * l + b] = Bm[b * l + a]!;
  const { values, vectors } = jacobiEigen(Bm, l);
  const components = new Float64Array(k * d);
  const variances = new Float64Array(k);
  for (let c = 0; c < k; c++) {
    variances[c] = Math.max(0, values[c]!) / (n - 1);
    let big = 0;
    for (let j = 0; j < d; j++) {
      let s = 0;
      for (let a = 0; a < l; a++) s += V[j * l + a]! * vectors[a * l + c]!;
      components[c * d + j] = s;
      if (Math.abs(s) > Math.abs(big)) big = s;
    }
    if (big < 0) for (let j = 0; j < d; j++) components[c * d + j] = -components[c * d + j]!;
  }
  return { d, k, mean, components, variances, totalVariance: total / (n - 1) };
}

/** Rows projected on the first `k` components (default: all), n × k. */
function project(X: Embeddings, p: Pca, k = p.k): Embeddings {
  if (X.d !== p.d) throw new Error(`PCA was fitted on width ${p.d}, got ${X.d}.`);
  const out = new Float64Array(X.n * k);
  for (let i = 0; i < X.n; i++) {
    for (let c = 0; c < k; c++) {
      let s = 0;
      for (let j = 0; j < X.d; j++) s += (X.data[i * X.d + j]! - p.mean[j]!) * p.components[c * X.d + j]!;
      out[i * k + c] = s;
    }
  }
  return { n: X.n, d: k, data: out };
}

function column(e: Embeddings, c: number): number[] {
  return Array.from({ length: e.n }, (_, i) => e.data[i * e.d + c]!);
}

// ---------------------------------------------------------------------------
// KS per component
// ---------------------------------------------------------------------------

export interface KsComponent {
  /** 1-based component number. */
  component: number;
  /** Share of the pooled variance along this component. */
  varianceShare: number;
  d: number;
  p: number;
  /** Bonferroni: min(1, p × number of components tested). */
  pAdjusted: number;
}

export interface KsPcaResult {
  components: KsComponent[];
  minPAdjusted: number;
}

/** Two-sample KS on each of the leading principal components of the pooled sample. */
export function ksPcaTest(X: Embeddings, Y: Embeddings, opts: { components?: number; seed?: number; pca?: Pca } = {}): KsPcaResult {
  checkWidths(X, Y);
  const want = opts.components ?? EMBEDDING_DRIFT_DEFAULTS.ksComponents;
  const pca = opts.pca ?? pcaTopK(pool(X, Y), want, opts.seed !== undefined ? { seed: opts.seed } : {});
  const k = Math.min(want, pca.k);
  const px = project(X, pca, k);
  const py = project(Y, pca, k);
  const components: KsComponent[] = [];
  for (let c = 0; c < k; c++) {
    const r = ksTwoSample(column(px, c), column(py, c));
    components.push({
      component: c + 1,
      varianceShare: pca.totalVariance > 0 ? pca.variances[c]! / pca.totalVariance : NaN,
      d: r.d,
      p: r.p,
      pAdjusted: Math.min(1, r.p * k),
    });
  }
  return { components, minPAdjusted: minOf(components.map((c) => c.pAdjusted)) };
}

// ---------------------------------------------------------------------------
// Domain classifier
// ---------------------------------------------------------------------------

export interface DomainClassifierOptions {
  components?: number;
  lambda?: number;
  folds?: number;
  /** Shuffle the pooled items (seeded) before dealing them to folds (default true). */
  shuffle?: boolean;
  seed?: number;
  pca?: Pca;
}

export interface DomainClassifierResult {
  /** Cross-validated AUC for "current" against "reference". */
  auc: number;
  /** Hanley–McNeil 95% interval. */
  low: number;
  high: number;
  /** One-sided p-value for AUC > 0.5 (Mann–Whitney normal approximation; approximate for cross-validated scores). */
  pValue: number;
  /** Out-of-fold accuracy at probability 0.5. */
  accuracy: number;
  folds: number;
  components: number;
  lambda: number;
}

function hanleyMcNeil(auc: number, n1: number, n2: number): { low: number; high: number } {
  const q1 = auc / (2 - auc);
  const q2 = (2 * auc * auc) / (1 + auc);
  const se = Math.sqrt((auc * (1 - auc) + (n1 - 1) * (q1 - auc * auc) + (n2 - 1) * (q2 - auc * auc)) / (n1 * n2));
  return { low: Math.max(0, auc - 1.959963984540054 * se), high: Math.min(1, auc + 1.959963984540054 * se) };
}

/**
 * Classifier two-sample test: logistic regression (L2, standardised features)
 * on the leading principal components, k-fold cross-validated, scored by AUC.
 */
export function domainClassifierTest(X: Embeddings, Y: Embeddings, opts: DomainClassifierOptions = {}): DomainClassifierResult {
  checkWidths(X, Y);
  const seed = opts.seed ?? EMBEDDING_DRIFT_DEFAULTS.seed;
  const folds = opts.folds ?? EMBEDDING_DRIFT_DEFAULTS.folds;
  const lambda = opts.lambda ?? EMBEDDING_DRIFT_DEFAULTS.lambda;
  const want = opts.components ?? EMBEDDING_DRIFT_DEFAULTS.classifierComponents;
  if (Math.min(X.n, Y.n) < folds) throw new Error(`The domain classifier needs at least ${folds} items in each window.`);
  const Z = pool(X, Y);
  const pca = opts.pca ?? pcaTopK(Z, want, { seed });
  const k = Math.min(want, pca.k);
  const P = project(Z, pca, k);
  const order = Array.from({ length: Z.n }, (_, i) => i);
  if (opts.shuffle ?? true) shuffleInPlace(order, mulberry32(seed ^ 0x9e3779b9));
  const data = new Float64Array(Z.n * k);
  const labels: number[] = [];
  order.forEach((src, dst) => {
    data.set(P.data.subarray(src * k, (src + 1) * k), dst * k);
    labels.push(src < X.n ? 0 : 1);
  });
  const probe = crossValidateProbe(fromFlat(data, Z.n, k), labels, { folds, lambdas: [lambda], standardize: true });
  const scores = probe.probabilities.map((p) => p[1]!);
  const auc = auroc(labels, scores);
  const n1 = Y.n;
  const n0 = X.n;
  const z = (auc - 0.5) / Math.sqrt((n0 + n1 + 1) / (12 * n0 * n1));
  return { auc, ...hanleyMcNeil(auc, n1, n0), pValue: normalCdf(-z), accuracy: probe.accuracy, folds, components: k, lambda };
}

// ---------------------------------------------------------------------------
// All three, with alarms
// ---------------------------------------------------------------------------

export interface EmbeddingDriftOptions extends Partial<EmbeddingDriftParameters> {
  /** Model label, for alarm messages and the report. */
  model?: string;
  /** Names of the two sets. */
  reference?: string;
  current?: string;
  onProgress?: (done: number, total: number) => void;
}

export interface EmbeddingDriftResult {
  model?: string;
  reference: string;
  current: string;
  /** Images used per window (after subsampling) and the embedding width. */
  nReference: number;
  nCurrent: number;
  d: number;
  /** Original window sizes, before subsampling. */
  totalReference: number;
  totalCurrent: number;
  mmd: MmdTestResult;
  classifier: DomainClassifierResult;
  ks: KsPcaResult;
  /** First two principal components of every image used, [pc1, pc2, pc1, pc2, …], for a scatter plot. */
  projection: { reference: number[]; current: number[]; varianceShare: [number, number] };
  alarms: DriftAlarm[];
  parameters: EmbeddingDriftParameters;
}

function fmt(n: number, digits = 3): string {
  return Number.isFinite(n) ? n.toFixed(digits) : 'n/a';
}


/**
 * Compare a reference and a current window of image embeddings with MMD², a
 * domain classifier and per-component KS, and turn the results into drift
 * alarms (layer "embedding"). Both windows are subsampled to `maxPerWindow`
 * first, with the seeded generator.
 */
export function embeddingDrift(X0: Embeddings, Y0: Embeddings, opts: EmbeddingDriftOptions = {}): EmbeddingDriftResult {
  checkWidths(X0, Y0);
  const parameters: EmbeddingDriftParameters = { ...EMBEDDING_DRIFT_DEFAULTS };
  for (const key of Object.keys(EMBEDDING_DRIFT_DEFAULTS) as (keyof EmbeddingDriftParameters)[]) {
    const v = opts[key];
    if (typeof v === 'number' && Number.isFinite(v)) parameters[key] = v;
  }
  parameters.permutations = Math.min(Math.max(1, Math.floor(parameters.permutations)), EMBEDDING_DRIFT_DEFAULTS.maxPermutations);
  const minN = Math.max(parameters.minPerWindow, parameters.folds, 3);
  if (X0.n < minN || Y0.n < minN) {
    throw new Error(`Embedding drift needs at least ${minN} images in each set (reference ${X0.n}, current ${Y0.n}).`);
  }
  const rng = mulberry32(parameters.seed);
  const X = subsample(X0, parameters.maxPerWindow, rng);
  const Y = subsample(Y0, parameters.maxPerWindow, rng);
  const reference = opts.reference ?? 'reference';
  const current = opts.current ?? 'current';

  const mmd = mmdPermutationTest(X, Y, {
    permutations: parameters.permutations,
    seed: parameters.seed,
    maxPerWindow: parameters.maxPerWindow,
    ...(opts.onProgress ? { onProgress: opts.onProgress } : {}),
  });
  const Z = pool(X, Y);
  const pca = pcaTopK(Z, Math.max(parameters.classifierComponents, parameters.ksComponents, 2), { seed: parameters.seed });
  const classifier = domainClassifierTest(X, Y, {
    components: parameters.classifierComponents,
    lambda: parameters.lambda,
    folds: parameters.folds,
    seed: parameters.seed,
    pca,
  });
  const ks = ksPcaTest(X, Y, { components: parameters.ksComponents, pca });

  const k2 = Math.min(2, pca.k);
  const px = project(X, pca, k2);
  const py = project(Y, pca, k2);
  const flat = (e: Embeddings) => Array.from({ length: e.n }, (_, i) => [e.data[i * k2]!, k2 > 1 ? e.data[i * k2 + 1]! : 0]).flat();
  const share = (c: number) => (c < pca.k && pca.totalVariance > 0 ? pca.variances[c]! / pca.totalVariance : 0);

  const alarms: DriftAlarm[] = [];
  const base = { layer: 'embedding' as const, ...(opts.model ? { field: opts.model } : {}) };
  const sets = `${current} (${Y.n} images) against ${reference} (${X.n})`;
  const severity = (p: number): 'alarm' | 'warning' | null => (p < parameters.alpha ? 'alarm' : p < parameters.pWarning ? 'warning' : null);

  const sm = severity(mmd.pValue);
  if (sm) {
    alarms.push({
      ...base,
      severity: sm,
      method: 'mmd',
      statistic: mmd.mmd2,
      threshold: sm === 'alarm' ? parameters.alpha : parameters.pWarning,
      compared: 'p-value',
      pValue: mmd.pValue,
      statisticName: 'MMD²',
      message: `Embedding distribution shifted (MMD): ${sets}, MMD² ${fmt(mmd.mmd2, 4)} (95th percentile under no change ${fmt(mmd.nullQuantile95, 4)}), permutation p ${formatP(mmd.pValue)} from ${mmd.permutations} permutations.`,
    });
  }
  const sc = severity(classifier.pValue);
  if (sc) {
    const strong = classifier.auc >= parameters.aucAlarm;
    const alpha = sc === 'alarm' ? parameters.alpha : parameters.pWarning;
    alarms.push({
      ...base,
      severity: sc === 'alarm' && strong ? 'alarm' : 'warning',
      method: 'domain-classifier',
      statistic: classifier.auc,
      threshold: parameters.aucAlarm,
      compared: 'statistic',
      pValue: classifier.pValue,
      alpha,
      statisticName: 'AUC',
      message:
        `A classifier tells ${current} from ${reference}: cross-validated AUC ${fmt(classifier.auc)} (95% CI ${fmt(classifier.low)}–${fmt(classifier.high)}), ` +
        `p ${formatP(classifier.pValue)}${strong ? '' : `; below ${parameters.aucAlarm}, so a small shift`} ` +
        `(alarm when AUC ≥ ${parameters.aucAlarm} and p < α = ${parameters.alpha}).`,
    });
  }
  const sk = severity(ks.minPAdjusted);
  if (sk) {
    const worst = [...ks.components].sort((a, b) => a.pAdjusted - b.pAdjusted)[0]!;
    alarms.push({
      ...base,
      severity: sk,
      method: 'ks-pca',
      statistic: worst.d,
      threshold: sk === 'alarm' ? parameters.alpha : parameters.pWarning,
      compared: 'p-value',
      pValue: worst.pAdjusted,
      pUnadjusted: worst.p,
      pAdjustment: 'bonferroni',
      statisticName: 'KS D',
      message: `Principal component ${worst.component} (${fmt(100 * worst.varianceShare, 1)}% of variance) differs between ${current} and ${reference}: KS D ${fmt(worst.d)}, p ${formatP(worst.p)}, Bonferroni-adjusted over ${ks.components.length} components ${formatP(worst.pAdjusted)}.`,
    });
  }
  alarms.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'alarm' ? -1 : 1));

  return {
    ...(opts.model ? { model: opts.model } : {}),
    reference,
    current,
    nReference: X.n,
    nCurrent: Y.n,
    d: X.d,
    totalReference: X0.n,
    totalCurrent: Y0.n,
    mmd,
    classifier,
    ks,
    projection: { reference: flat(px), current: flat(py), varianceShare: [share(0), share(1)] },
    alarms,
    parameters,
  };
}
