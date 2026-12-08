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
import type { ConsensusInput, ConsensusMethod } from '../lib/consensus/fusion';
import { buildConsensusWithRecord, type ConsensusRecord, type ConsensusSummary } from '../lib/consensus/record';

export interface MetricsApi {
  computeSegmentation(input: ScoreInputs): Promise<MultiLabelResult>;
  computeReaderAgreement(readers: ReaderMask[], grid: PairGrid): Promise<SegmentationAgreement>;
  /** The readers' masks are transferred in (not copied) and the consensus mask transferred back. */
  computeConsensus(
    inputs: ConsensusInput[],
    method: ConsensusMethod,
    grid: PairGrid
  ): Promise<{ summary: ConsensusSummary; record: ConsensusRecord }>;
}

const api: MetricsApi = {
  async computeSegmentation(input: ScoreInputs): Promise<MultiLabelResult> {
    return scoreSegmentation(input);
  },
  async computeReaderAgreement(readers, grid) {
    return segmentationAgreement(readers, grid);
  },
  async computeConsensus(inputs, method, grid) {
    const out = await buildConsensusWithRecord(inputs, method, grid);
    return Comlink.transfer(out, [out.summary.mask.buffer]);
  },
};

Comlink.expose(api);
