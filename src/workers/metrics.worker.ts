/// <reference lib="webworker" />
/**
 * Metrics worker — runs segmentation scoring (including the O(surfaceA·surfaceB)
 * HD95/ASSD surface metrics), agreement between readers and consensus
 * building off the main thread so the UI stays responsive on large volumes.
 * Thin Comlink wrapper over the pure cores.
 */
import * as Comlink from 'comlink';
import { scoreSegmentation, type ScoreInputs } from '../lib/metrics/score';
import type { MultiLabelResult } from '../lib/metrics/segmentation';
import { segmentationAgreement, type PairGrid, type ReaderMask, type SegmentationAgreement } from '../lib/agreement/segmentation';
import { buildConsensus, type ConsensusInput, type ConsensusMethod, type ConsensusResult } from '../lib/consensus/fusion';

/** A consensus without STAPLE's per-voxel probabilities (too large to send back). */
export type ConsensusSummary = Omit<ConsensusResult, 'probability'>;

export interface MetricsApi {
  computeSegmentation(input: ScoreInputs): Promise<MultiLabelResult>;
  computeReaderAgreement(readers: ReaderMask[], grid: PairGrid): Promise<SegmentationAgreement>;
  computeConsensus(inputs: ConsensusInput[], method: ConsensusMethod): Promise<ConsensusSummary>;
}

const api: MetricsApi = {
  async computeSegmentation(input: ScoreInputs): Promise<MultiLabelResult> {
    return scoreSegmentation(input);
  },
  async computeReaderAgreement(readers, grid) {
    return segmentationAgreement(readers, grid);
  },
  async computeConsensus(inputs, method) {
    const { method: m, mask, labels, staple, dropped } = buildConsensus(inputs, method);
    const out: ConsensusSummary = { method: m, mask, labels, dropped, ...(staple ? { staple } : {}) };
    return Comlink.transfer(out, [mask.buffer]);
  },
};

Comlink.expose(api);
