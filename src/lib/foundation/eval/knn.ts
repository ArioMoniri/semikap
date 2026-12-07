/**
 * k-nearest-neighbour classification on frozen embeddings (DINO protocol).
 *
 * Similarity is cosine, s_ij = ẑ_i · ẑ_j. The k most similar training items vote for
 * their class with weight exp(s_ij / τ) (τ = 0.07 by default); with τ = null every
 * neighbour counts once. Ties between neighbours keep the lower training index, and
 * ties between classes keep the lower class index, so results are deterministic.
 */

import { cosineSimilarityMatrix, type Embeddings } from './linalg';

export interface KnnOptions {
  k: number;
  /** Softmax temperature τ for the vote weights; null for an unweighted majority. */
  temperature?: number | null;
}

export interface KnnResult {
  predictions: number[];
  /** Training indices of the k neighbours of each query, most similar first. */
  neighbours: number[][];
}

function checkK(k: number): void {
  if (!Number.isInteger(k) || k < 1) throw new Error(`kNN: k must be a positive integer, got ${k}.`);
}

function topK(sims: Float64Array, offset: number, count: number, k: number, exclude: number): number[] {
  const idx: number[] = [];
  for (let j = 0; j < count; j++) if (j !== exclude) idx.push(j);
  idx.sort((a, b) => sims[offset + b]! - sims[offset + a]! || a - b);
  return idx.slice(0, k);
}

function vote(neigh: number[], sims: Float64Array, offset: number, labels: readonly number[], tau: number | null): number {
  const votes = new Map<number, number>();
  for (const j of neigh) {
    const w = tau === null ? 1 : Math.exp(sims[offset + j]! / tau);
    votes.set(labels[j]!, (votes.get(labels[j]!) ?? 0) + w);
  }
  let best = -1;
  let bestW = -Infinity;
  for (const [c, w] of [...votes.entries()].sort((a, b) => a[0] - b[0])) {
    if (w > bestW) {
      best = c;
      bestW = w;
    }
  }
  return best;
}

export function knnClassify(
  train: Embeddings,
  trainLabels: readonly number[],
  query: Embeddings,
  opts: KnnOptions,
): KnnResult {
  checkK(opts.k);
  if (trainLabels.length !== train.n) {
    throw new Error(`kNN: ${trainLabels.length} labels for ${train.n} training items.`);
  }
  const tau = opts.temperature === undefined ? 0.07 : opts.temperature;
  const sims = cosineSimilarityMatrix(query, train);
  const predictions: number[] = [];
  const neighbours: number[][] = [];
  for (let i = 0; i < query.n; i++) {
    const neigh = topK(sims, i * train.n, train.n, opts.k, -1);
    neighbours.push(neigh);
    predictions.push(vote(neigh, sims, i * train.n, trainLabels, tau));
  }
  return { predictions, neighbours };
}

export interface KnnEvalResult {
  accuracy: number;
  predictions: number[];
  /** 1 where the item was classified correctly, for paired tests. */
  correct: number[];
}

/** Leave-one-out kNN accuracy over one labelled set. */
export function knnLeaveOneOut(emb: Embeddings, labels: readonly number[], opts: KnnOptions): KnnEvalResult {
  checkK(opts.k);
  if (labels.length !== emb.n) throw new Error(`kNN: ${labels.length} labels for ${emb.n} items.`);
  if (emb.n < 2) throw new Error('kNN: need at least two items.');
  const tau = opts.temperature === undefined ? 0.07 : opts.temperature;
  const sims = cosineSimilarityMatrix(emb, emb);
  const predictions: number[] = [];
  for (let i = 0; i < emb.n; i++) {
    const neigh = topK(sims, i * emb.n, emb.n, opts.k, i);
    predictions.push(vote(neigh, sims, i * emb.n, labels, tau));
  }
  const correct = predictions.map((p, i) => (p === labels[i] ? 1 : 0));
  return { accuracy: correct.reduce<number>((a, b) => a + b, 0) / emb.n, predictions, correct };
}

/**
 * Mean fraction of shared k-nearest neighbours between two embeddings of the same
 * items, (1/N) Σ |N_k^a(i) ∩ N_k^b(i)| / k. 1 means both models see the same
 * neighbourhoods (for example a model and its quantised copy).
 */
export function knnOverlap(a: Embeddings, b: Embeddings, k: number): number {
  checkK(k);
  if (a.n !== b.n) throw new Error('kNN overlap: both embeddings must cover the same inputs.');
  const sa = cosineSimilarityMatrix(a, a);
  const sb = cosineSimilarityMatrix(b, b);
  let total = 0;
  for (let i = 0; i < a.n; i++) {
    const na = new Set(topK(sa, i * a.n, a.n, k, i));
    const nb = topK(sb, i * b.n, b.n, k, i);
    total += nb.filter((j) => na.has(j)).length / k;
  }
  return total / a.n;
}
