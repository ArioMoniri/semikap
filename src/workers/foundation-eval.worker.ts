/**
 * Foundation-model evaluation off the main thread: per-model kNN, linear probe,
 * retrieval and RankMe, and per-pair CKA, neighbourhood overlap and paired tests.
 * Pure computation on embeddings the page passes in; no network, no model files.
 */

import * as Comlink from 'comlink';
import { encoderSuite, type EncoderSuiteInput, type EncoderSuiteResult } from '../lib/foundation/eval/benchmark';

const api = {
  encoderSuite(input: EncoderSuiteInput, onProgress?: (done: number, total: number) => void): EncoderSuiteResult {
    return encoderSuite(input, onProgress);
  },
};

export type FoundationEvalWorkerApi = typeof api;

Comlink.expose(api);
