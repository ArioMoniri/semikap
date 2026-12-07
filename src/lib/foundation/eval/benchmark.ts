/**
 * Encoder benchmark: one metric set per model on a labelled image set, and pairwise
 * comparison of two models' embeddings of the same images. The comparison covers both
 * "model against model" (CKA, paired accuracy tests) and "model against itself"
 * (checkpoints or quantisations sharing an embedding space: per-image cosine and
 * kNN-neighbourhood overlap as well).
 */

import { knnLeaveOneOut, knnOverlap, type KnnEvalResult } from './knn';
import type { Embeddings } from './linalg';
import { crossValidateProbe, type ProbeResult } from './probe';
import { comparePairedRuns, type FoundationModelRef, type FoundationRun, type PairedRunComparison } from './records';
import { linearCka, pairedCosine, rankMe, type PairedCosineResult } from './representation';
import { retrievalFromEmbeddings, type RetrievalResult } from './retrieval';
import { closedVqaSummary, exactMatch, tokenF1 } from './text';

export interface VqaPromptConfig {
  closedSuffix?: string;
  openSuffix?: string;
}

/** The text sent with each VQA image: the question, the options for closed items, and the manifest's answer instruction. */
export function vqaPrompt(cfg: VqaPromptConfig | undefined, question: string, options?: readonly string[]): string {
  const q = question.trim();
  if (options && options.length > 0) {
    return `${q}\nOptions: ${options.join(', ')}.\n${cfg?.closedSuffix ?? 'Answer with one of the options only.'}`;
  }
  return `${q}\n${cfg?.openSuffix ?? 'Answer in as few words as possible.'}`;
}

export interface VqaResponse {
  itemId: string;
  question: string;
  answer: string;
  options?: readonly string[];
  response: string;
}

export interface VqaScores {
  /** Per item: closed items by the extracted option, open items by normalised exact match. */
  correct: number[];
  accuracy: number;
  /** Closed items only. */
  closedAccuracy: number;
  yesRatio: number;
  unparsed: number;
  /** Open items only (NaN when there are none). */
  exactMatch: number;
  tokenF1: number;
}

export function scoreVqa(items: readonly VqaResponse[]): VqaScores {
  const closed = items.filter((i) => i.options && i.options.length > 0);
  const open = items.filter((i) => !i.options || i.options.length === 0);
  const cs = closedVqaSummary(closed.map((i) => ({ response: i.response, answer: i.answer, options: i.options! })));
  let ci = 0;
  const correct = items.map((i) => (i.options && i.options.length > 0 ? cs.correct[ci++]! : exactMatch(i.response, i.answer)));
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
  return {
    correct,
    accuracy: mean(correct),
    closedAccuracy: closed.length ? cs.accuracy : NaN,
    yesRatio: cs.yesRatio,
    unparsed: cs.unparsed,
    exactMatch: mean(open.map((i) => exactMatch(i.response, i.answer))),
    tokenF1: mean(open.map((i) => tokenF1(i.response, i.answer))),
  };
}

export interface EncoderBenchmarkOptions {
  k: number;
  temperature?: number | null;
  folds: number;
  lambdas?: number[];
  retrievalKs?: number[];
}

export interface EncoderMetrics {
  n: number;
  d: number;
  classes: number;
  knn: KnnEvalResult;
  probe: ProbeResult;
  retrieval: RetrievalResult;
  rankMe: number;
}

export function evaluateEncoder(emb: Embeddings, labels: readonly number[], opts: EncoderBenchmarkOptions): EncoderMetrics {
  const counts = new Map<number, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  const smallest = Math.min(...counts.values());
  if (counts.size < 2) throw new Error('A benchmark needs at least two classes.');
  if (smallest < 2) throw new Error('Every class needs at least two images (one class has fewer).');
  const folds = Math.min(opts.folds, smallest);
  return {
    n: emb.n,
    d: emb.d,
    classes: counts.size,
    knn: knnLeaveOneOut(emb, labels, { k: Math.min(opts.k, emb.n - 1), temperature: opts.temperature }),
    probe: crossValidateProbe(emb, labels, { folds, lambdas: opts.lambdas, standardize: true }),
    retrieval: retrievalFromEmbeddings(emb, labels, opts.retrievalKs ?? [1, 5]),
    rankMe: rankMe(emb),
  };
}

export interface EncoderComparison {
  cka: number;
  /** Per-image cosine; only when both embeddings share a space (same model, other checkpoint or dtype). */
  cosine: PairedCosineResult | null;
  /** Shared k-nearest neighbours; meaningful across embedding spaces too. */
  knnOverlap: number;
  knn: PairedRunComparison;
  probe: PairedRunComparison;
  retrieval: PairedRunComparison;
}

function asRun(name: string, kind: FoundationRun['kind'], metric: string, values: readonly number[], ids: readonly string[]): FoundationRun {
  return {
    model: { name, version: '', sha256: name, runtime: 'ort', provider: '' },
    kind,
    metric,
    higherIsBetter: true,
    datasetName: '',
    items: values.map((v, i) => ({ itemId: ids[i]!, imageName: ids[i]!, value: v })),
    inferMs: 0,
  };
}

export function compareEncoders(
  a: { emb: Embeddings; metrics: EncoderMetrics },
  b: { emb: Embeddings; metrics: EncoderMetrics },
  ids: readonly string[],
  /** sameSpace: both are checkpoints or quantisations of one model, so embeddings are comparable item by item. */
  opts: { k: number; sameSpace: boolean },
): EncoderComparison {
  const sameSpace = opts.sameSpace && a.emb.d === b.emb.d;
  return {
    cka: linearCka(a.emb, b.emb),
    cosine: sameSpace ? pairedCosine(a.emb, b.emb) : null,
    knnOverlap: knnOverlap(a.emb, b.emb, Math.min(opts.k, a.emb.n - 1)),
    knn: comparePairedRuns(asRun('A', 'knn', 'correct', a.metrics.knn.correct, ids), asRun('B', 'knn', 'correct', b.metrics.knn.correct, ids)),
    probe: comparePairedRuns(
      asRun('A', 'linear-probe', 'correct', a.metrics.probe.correct, ids),
      asRun('B', 'linear-probe', 'correct', b.metrics.probe.correct, ids),
    ),
    retrieval: comparePairedRuns(
      asRun('A', 'retrieval', 'AP', a.metrics.retrieval.perQueryAP, ids),
      asRun('B', 'retrieval', 'AP', b.metrics.retrieval.perQueryAP, ids),
    ),
  };
}

/** Per-item results of one encoder as runs for `toBenchmarkRecords`. */
export function encoderRuns(
  m: EncoderMetrics,
  ids: readonly string[],
  ctx: { model: FoundationModelRef; datasetName: string; inferMs: number },
): FoundationRun[] {
  const mk = (kind: FoundationRun['kind'], metric: string, values: readonly number[]): FoundationRun => ({
    model: ctx.model,
    kind,
    metric,
    higherIsBetter: true,
    datasetName: ctx.datasetName,
    items: values.map((v, i) => ({ itemId: ids[i]!, imageName: ids[i]!, value: v })),
    inferMs: ctx.inferMs,
  });
  return [
    mk('knn', 'correct', m.knn.correct),
    mk('linear-probe', 'correct', m.probe.correct),
    mk('retrieval', 'AP', m.retrieval.perQueryAP),
  ];
}
