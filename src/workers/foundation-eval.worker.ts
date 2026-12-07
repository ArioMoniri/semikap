/**
 * Foundation-model evaluation off the main thread: per-model kNN, linear probe,
 * retrieval and RankMe, and per-pair CKA, neighbourhood overlap and paired tests;
 * and embedding drift for monitoring (MMD permutation test, domain classifier,
 * KS on principal components). Pure computation on embeddings the page passes
 * in; no network, no model files.
 */

import * as Comlink from 'comlink';
import { encoderSuite, type EncoderSuiteInput, type EncoderSuiteResult } from '../lib/foundation/eval/benchmark';
import { embeddingDrift, type EmbeddingDriftOptions, type EmbeddingDriftResult } from '../lib/monitor/embedding-drift';

export interface EmbeddingDriftInput {
  reference: { n: number; d: number; data: Float32Array };
  current: { n: number; d: number; data: Float32Array };
  options: Omit<EmbeddingDriftOptions, 'onProgress'>;
}

const api = {
  encoderSuite(input: EncoderSuiteInput, onProgress?: (done: number, total: number) => void): EncoderSuiteResult {
    return encoderSuite(input, onProgress);
  },
  embeddingDrift(input: EmbeddingDriftInput, onProgress?: (done: number, total: number) => void): EmbeddingDriftResult {
    return embeddingDrift(input.reference, input.current, { ...input.options, ...(onProgress ? { onProgress } : {}) });
  },
};

export type FoundationEvalWorkerApi = typeof api;

Comlink.expose(api);
