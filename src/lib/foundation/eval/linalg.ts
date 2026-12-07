/**
 * Small dense linear-algebra helpers for embedding evaluation. Embeddings are stored
 * row-major in one typed array: item i occupies data[i·d … i·d + d).
 *
 * Everything is plain TypeScript in float64 so results match NumPy to ~1e-12 on the
 * sizes TAMIAS evaluates in the browser (hundreds to a few thousand items, d ≤ 1536).
 */

export interface Embeddings {
  /** Number of items (rows). */
  n: number;
  /** Embedding width (columns). */
  d: number;
  data: Float32Array | Float64Array;
}

export function fromRows(rows: readonly (readonly number[])[]): Embeddings {
  const n = rows.length;
  const d = n === 0 ? 0 : rows[0]!.length;
  const data = new Float64Array(n * d);
  rows.forEach((r, i) => {
    if (r.length !== d) throw new Error(`Row ${i} has ${r.length} values, expected ${d}.`);
    data.set(r, i * d);
  });
  return { n, d, data };
}

export function fromFlat(data: Float32Array | Float64Array, n: number, d: number): Embeddings {
  if (data.length !== n * d) throw new Error(`Expected ${n}×${d} = ${n * d} values, got ${data.length}.`);
  return { n, d, data };
}

export function row(e: Embeddings, i: number): Float64Array {
  return Float64Array.from(e.data.subarray(i * e.d, (i + 1) * e.d));
}

export function selectRows(e: Embeddings, idx: readonly number[]): Embeddings {
  const out = new Float64Array(idx.length * e.d);
  idx.forEach((r, i) => out.set(e.data.subarray(r * e.d, (r + 1) * e.d), i * e.d));
  return { n: idx.length, d: e.d, data: out };
}

/** Rows scaled to unit L2 norm (zero rows stay zero). */
export function l2NormalizeRows(e: Embeddings): Embeddings {
  const out = new Float64Array(e.n * e.d);
  for (let i = 0; i < e.n; i++) {
    let s = 0;
    for (let j = 0; j < e.d; j++) s += e.data[i * e.d + j]! ** 2;
    const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
    for (let j = 0; j < e.d; j++) out[i * e.d + j] = e.data[i * e.d + j]! * inv;
  }
  return { n: e.n, d: e.d, data: out };
}

/** Columns with their mean removed. */
export function centerColumns(e: Embeddings): Embeddings {
  const mean = new Float64Array(e.d);
  for (let i = 0; i < e.n; i++) for (let j = 0; j < e.d; j++) mean[j]! += e.data[i * e.d + j]!;
  for (let j = 0; j < e.d; j++) mean[j]! /= Math.max(1, e.n);
  const out = new Float64Array(e.n * e.d);
  for (let i = 0; i < e.n; i++) for (let j = 0; j < e.d; j++) out[i * e.d + j] = e.data[i * e.d + j]! - mean[j]!;
  return { n: e.n, d: e.d, data: out };
}

export interface Standardizer {
  mean: Float64Array;
  /** Population standard deviation; columns with zero spread get 1. */
  scale: Float64Array;
}

/** Fit a z-score standardiser (population std, as scikit-learn's StandardScaler). */
export function fitStandardizer(e: Embeddings): Standardizer {
  const mean = new Float64Array(e.d);
  const scale = new Float64Array(e.d);
  for (let i = 0; i < e.n; i++) for (let j = 0; j < e.d; j++) mean[j]! += e.data[i * e.d + j]!;
  for (let j = 0; j < e.d; j++) mean[j]! /= e.n;
  for (let i = 0; i < e.n; i++) for (let j = 0; j < e.d; j++) scale[j]! += (e.data[i * e.d + j]! - mean[j]!) ** 2;
  for (let j = 0; j < e.d; j++) {
    const s = Math.sqrt(scale[j]! / e.n);
    scale[j] = s > 0 ? s : 1;
  }
  return { mean, scale };
}

export function applyStandardizer(e: Embeddings, s: Standardizer): Embeddings {
  const out = new Float64Array(e.n * e.d);
  for (let i = 0; i < e.n; i++)
    for (let j = 0; j < e.d; j++) out[i * e.d + j] = (e.data[i * e.d + j]! - s.mean[j]!) / s.scale[j]!;
  return { n: e.n, d: e.d, data: out };
}

/** Gram matrix X·Xᵀ (n × n), row-major. */
export function gramRows(e: Embeddings): Float64Array {
  const { n, d, data } = e;
  const g = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let k = i; k < n; k++) {
      let s = 0;
      for (let j = 0; j < d; j++) s += data[i * d + j]! * data[k * d + j]!;
      g[i * n + k] = s;
      g[k * n + i] = s;
    }
  }
  return g;
}

/** Covariance-style product Xᵀ·Y (dx × dy), row-major. Requires equal row counts. */
export function crossProduct(x: Embeddings, y: Embeddings): Float64Array {
  const out = new Float64Array(x.d * y.d);
  for (let i = 0; i < x.n; i++) {
    for (let a = 0; a < x.d; a++) {
      const xv = x.data[i * x.d + a]!;
      if (xv === 0) continue;
      for (let b = 0; b < y.d; b++) out[a * y.d + b]! += xv * y.data[i * y.d + b]!;
    }
  }
  return out;
}

/**
 * Eigenvalues of a symmetric matrix (cyclic Jacobi rotations). Accurate to machine
 * precision; O(m³) per sweep, so keep m ≲ 1000.
 */
export function symmetricEigenvalues(matrix: Float64Array, m: number, maxSweeps = 100): Float64Array {
  const a = Float64Array.from(matrix);
  for (let sweep = 0; sweep < maxSweeps; sweep++) {
    let off = 0;
    for (let p = 0; p < m; p++) for (let q = p + 1; q < m; q++) off += a[p * m + q]! ** 2;
    if (off < 1e-30) break;
    for (let p = 0; p < m; p++) {
      for (let q = p + 1; q < m; q++) {
        const apq = a[p * m + q]!;
        if (Math.abs(apq) < 1e-300) continue;
        const app = a[p * m + p]!;
        const aqq = a[q * m + q]!;
        const theta = (aqq - app) / (2 * apq);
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
      }
    }
  }
  const ev = new Float64Array(m);
  for (let i = 0; i < m; i++) ev[i] = a[i * m + i]!;
  return ev.sort().reverse();
}

/** Singular values of an n × d matrix, via the eigenvalues of the smaller Gram matrix. */
export function singularValues(e: Embeddings): Float64Array {
  let gram: Float64Array;
  let m: number;
  if (e.n <= e.d) {
    gram = gramRows(e);
    m = e.n;
  } else {
    gram = crossProduct(e, e);
    m = e.d;
  }
  return symmetricEigenvalues(gram, m).map((v) => Math.sqrt(Math.max(0, v)));
}

export function frobeniusSq(a: Float64Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! ** 2;
  return s;
}

export function cosineSimilarityMatrix(a: Embeddings, b: Embeddings): Float64Array {
  if (a.d !== b.d) throw new Error(`Embedding widths differ (${a.d} vs ${b.d}).`);
  const an = l2NormalizeRows(a);
  const bn = l2NormalizeRows(b);
  const s = new Float64Array(a.n * b.n);
  for (let i = 0; i < a.n; i++) {
    for (let k = 0; k < b.n; k++) {
      let v = 0;
      for (let j = 0; j < a.d; j++) v += an.data[i * a.d + j]! * bn.data[k * a.d + j]!;
      s[i * b.n + k] = v;
    }
  }
  return s;
}
