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
import { sliceAgreementAll, type SliceAgreementResult, type SliceAxis } from '../lib/agreement/slice-agreement';
import type { ConsensusInput, ConsensusMethod } from '../lib/consensus/fusion';
import { buildConsensusWithRecord, type ConsensusRecord, type ConsensusSummary } from '../lib/consensus/record';

export interface MetricsApi {
  computeSegmentation(input: ScoreInputs): Promise<MultiLabelResult>;
  computeReaderAgreement(readers: ReaderMask[], grid: PairGrid): Promise<SegmentationAgreement>;
  /** Agreement for the whole volume and slice by slice along `axis`, from one transfer of the masks. */
  computeReaderAgreementBySlice(
    readers: ReaderMask[],
    grid: PairGrid,
    axis: SliceAxis
  ): Promise<{ agreement: SegmentationAgreement; slices: SliceAgreementResult }>;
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
  async computeReaderAgreementBySlice(readers, grid, axis) {
    return { agreement: segmentationAgreement(readers, grid), slices: sliceAgreementAll(readers, grid.dims, axis) };
  },
  async computeConsensus(inputs, method, grid) {
    const out = await buildConsensusWithRecord(inputs, method, grid);
    return Comlink.transfer(out, [out.summary.mask.buffer]);
  },
};

Comlink.expose(api);
