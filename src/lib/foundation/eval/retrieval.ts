/**
 * Retrieval metrics. For a query, the gallery is ranked by cosine similarity and an
 * item is relevant when it shares the query's label.
 *
 *   R@k = 1[some relevant item in the top k]
 *   AP  = (1/R) Σ_k P@k · rel_k          (R = number of relevant items)
 *   mAP = mean AP over queries
 */

import { cosineSimilarityMatrix, type Embeddings } from './linalg';

/** Average precision of one ranked relevance list (0/1 per rank). */
export function averagePrecision(relevance: readonly number[]): number {
  let hits = 0;
  let sum = 0;
  relevance.forEach((r, i) => {
    if (r) {
      hits++;
      sum += hits / (i + 1);
    }
  });
  return hits === 0 ? 0 : sum / hits;
}

/** 1 when at least one relevant item is in the top k. */
export function recallAtK(relevance: readonly number[], k: number): number {
  return relevance.slice(0, k).some((r) => r) ? 1 : 0;
}

export interface RetrievalResult {
  mAP: number;
  recallAtK: Record<number, number>;
  perQueryAP: number[];
}

/** Leave-one-out retrieval: every item queries all others. */
export function retrievalFromEmbeddings(
  emb: Embeddings,
  labels: readonly (number | string)[],
  ks: readonly number[] = [1, 5, 10],
): RetrievalResult {
  if (labels.length !== emb.n) throw new Error(`Retrieval: ${labels.length} labels for ${emb.n} items.`);
  const sims = cosineSimilarityMatrix(emb, emb);
  const perQueryAP: number[] = [];
  const hits: Record<number, number> = {};
  for (const k of ks) hits[k] = 0;
  for (let q = 0; q < emb.n; q++) {
    const order: number[] = [];
    for (let j = 0; j < emb.n; j++) if (j !== q) order.push(j);
    order.sort((a, b) => sims[q * emb.n + b]! - sims[q * emb.n + a]! || a - b);
    const rel = order.map((j) => (labels[j] === labels[q] ? 1 : 0));
    perQueryAP.push(averagePrecision(rel));
    for (const k of ks) hits[k]! += recallAtK(rel, k);
  }
  const recall: Record<number, number> = {};
  for (const k of ks) recall[k] = hits[k]! / emb.n;
  return {
    mAP: perQueryAP.reduce((a, b) => a + b, 0) / Math.max(1, emb.n),
    recallAtK: recall,
    perQueryAP,
  };
}
