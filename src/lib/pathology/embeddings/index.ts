/**
 * An in-memory embedding index for one slide and one encoder (issue #373):
 * L2-normalised rows, exact cosine top-k. Lives in the embedding worker;
 * nothing is stored or sent anywhere.
 */

export interface Neighbour {
  /** Row in the index. */
  index: number;
  /** Cosine similarity, -1 to 1. */
  score: number;
}

export class EmbeddingIndex {
  readonly dim: number;
  private rows: Float32Array;
  private n = 0;

  constructor(dim: number, capacity = 256) {
    if (!Number.isInteger(dim) || dim < 1) throw new Error('An embedding needs at least one dimension.');
    this.dim = dim;
    this.rows = new Float32Array(dim * Math.max(1, capacity));
  }

  get size(): number {
    return this.n;
  }

  /** Append vectors (n × dim, row-major); each is L2-normalised as it is stored. */
  add(vectors: Float32Array): void {
    if (vectors.length % this.dim !== 0) throw new Error(`Expected rows of ${this.dim} values.`);
    const k = vectors.length / this.dim;
    if ((this.n + k) * this.dim > this.rows.length) {
      const grown = new Float32Array(Math.max((this.n + k) * this.dim, this.rows.length * 2));
      grown.set(this.rows.subarray(0, this.n * this.dim));
      this.rows = grown;
    }
    for (let r = 0; r < k; r++) {
      let s = 0;
      for (let j = 0; j < this.dim; j++) s += vectors[r * this.dim + j]! ** 2;
      const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
      const at = (this.n + r) * this.dim;
      for (let j = 0; j < this.dim; j++) this.rows[at + j] = vectors[r * this.dim + j]! * inv;
    }
    this.n += k;
  }

  /** The stored (normalised) row. */
  row(i: number): Float32Array {
    if (i < 0 || i >= this.n) throw new Error('No such row.');
    return this.rows.slice(i * this.dim, (i + 1) * this.dim);
  }

  /** The normalised mean of some rows: the query for a region of several patches. */
  meanOf(indices: readonly number[]): Float32Array {
    if (indices.length === 0) throw new Error('No patch of the index lies in that region.');
    const q = new Float32Array(this.dim);
    for (const i of indices) {
      const at = i * this.dim;
      for (let j = 0; j < this.dim; j++) q[j]! += this.rows[at + j]!;
    }
    let s = 0;
    for (const v of q) s += v * v;
    const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
    for (let j = 0; j < this.dim; j++) q[j]! *= inv;
    return q;
  }

  /** Cosine similarity of every row to `query` (normalised here). */
  scores(query: Float32Array): Float32Array {
    if (query.length !== this.dim) throw new Error(`The query has ${query.length} values, not ${this.dim}.`);
    let s = 0;
    for (const v of query) s += v * v;
    const inv = s > 0 ? 1 / Math.sqrt(s) : 0;
    const out = new Float32Array(this.n);
    for (let i = 0; i < this.n; i++) {
      let dot = 0;
      const at = i * this.dim;
      for (let j = 0; j < this.dim; j++) dot += this.rows[at + j]! * query[j]!;
      out[i] = dot * inv;
    }
    return out;
  }

  /** The `k` rows most similar to `query`, best first; ties keep index order. `exclude` rows are skipped. */
  topK(query: Float32Array, k: number, exclude: ReadonlySet<number> = new Set()): Neighbour[] {
    const s = this.scores(query);
    const order: number[] = [];
    for (let i = 0; i < this.n; i++) if (!exclude.has(i)) order.push(i);
    order.sort((a, b) => s[b]! - s[a]! || a - b);
    return order.slice(0, Math.max(0, k)).map((index) => ({ index, score: s[index]! }));
  }

  /** All rows as one matrix (n × dim, normalised), for training a probe. */
  matrix(indices?: readonly number[]): Float32Array {
    if (!indices) return this.rows.slice(0, this.n * this.dim);
    const out = new Float32Array(indices.length * this.dim);
    indices.forEach((i, r) => out.set(this.rows.subarray(i * this.dim, (i + 1) * this.dim), r * this.dim));
    return out;
  }
}
