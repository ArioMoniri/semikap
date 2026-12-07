/**
 * Small, self-contained state store for the benchmarking feature. Kept separate
 * from the main 1000-line app store so the feature is isolated and the main
 * store stays focused on viewer/inference concerns.
 *
 * Holds:
 *  - the active local profile id (the "logged-in" user),
 *  - a captured reference snapshot (ground-truth or a prior model output) to
 *    score subsequent runs against,
 *  - the loaded benchmark records for the active profile,
 *  - a tick counter to nudge components to re-read localStorage-backed lists
 *    (profiles / registry) after a mutation.
 */

import { create } from 'zustand';
import type { BenchmarkRecord } from '../benchmark/types';
import type { ReaderCaseAgreement } from '../agreement/reader-band';
import type { ConsensusRecord } from '../consensus/record';
import { ensureLocalDefaultProfile } from '../workspace/profiles';

export interface ReferenceSnapshot {
  /** Where the reference came from. */
  source: 'result' | 'volume';
  /** Human label (e.g. file name or "Model A output"). */
  label: string;
  /** Label mask (0 = background). */
  mask: Uint8Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  /** Label value → name (from the model manifest or the viewer segmentation), when known. */
  segmentNames?: Record<number, string>;
  /** Set when the reference is a consensus of readers: its fingerprinted record. */
  consensus?: ConsensusRecord;
}

interface BenchmarkState {
  currentProfileId: string | null;
  setCurrentProfile(id: string | null): void;

  reference: ReferenceSnapshot | null;
  setReference(r: ReferenceSnapshot | null): void;

  /** Reader-to-reader agreement per case, for the reader band (this session). */
  readerCases: ReaderCaseAgreement[];
  /** Add a case's reader agreement, replacing an earlier one for the same case. */
  addReaderCase(c: ReaderCaseAgreement): void;
  clearReaderCases(): void;

  records: BenchmarkRecord[];
  setRecords(r: BenchmarkRecord[]): void;
  addRecord(r: BenchmarkRecord): void;

  /** Bump to force profile/registry-backed components to re-read storage. */
  tick: number;
  bump(): void;
}

export const useBenchmarkStore = create<BenchmarkState>((set) => ({
  currentProfileId: ensureLocalDefaultProfile(),
  setCurrentProfile: (id) => set({ currentProfileId: id, reference: null, readerCases: [] }),

  reference: null,
  setReference: (r) => set({ reference: r }),

  readerCases: [],
  addReaderCase: (c) => set((s) => ({ readerCases: [...s.readerCases.filter((x) => x.caseId !== c.caseId), c] })),
  clearReaderCases: () => set({ readerCases: [] }),

  records: [],
  setRecords: (r) => set({ records: r }),
  addRecord: (r) => set((s) => ({ records: [...s.records, r] })),

  tick: 0,
  bump: () => set((s) => ({ tick: s.tick + 1 })),
}));
