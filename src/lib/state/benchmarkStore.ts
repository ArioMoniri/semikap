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
import { loadReaderCases, saveReaderCases } from './profile-data';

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

  /** Reader-to-reader agreement per case, for the reader band; kept per profile. */
  readerCases: ReaderCaseAgreement[];
  /** Add a case's reader agreement (keyed by its pseudonymous case key), replacing an earlier one for the same case. */
  addReaderCase(c: ReaderCaseAgreement): void;
  clearReaderCases(): void;
  /** Read the profile's saved reader cases (on start and on a profile switch). */
  showReaderCasesOf(profileId: string | null): Promise<void>;

  records: BenchmarkRecord[];
  /**
   * The active profile's records have been read (or set) since it became
   * active: until then an empty list means "not read yet", not "none".
   */
  recordsRead: boolean;
  setRecords(r: BenchmarkRecord[]): void;
  addRecord(r: BenchmarkRecord): void;

  /** Bump to force profile/registry-backed components to re-read storage. */
  tick: number;
  bump(): void;
}

/** Save a profile's reader cases; storage trouble keeps them for the session only. */
function persistReaderCases(profileId: string | null, cases: readonly ReaderCaseAgreement[]): void {
  if (!profileId) return;
  saveReaderCases(profileId, cases).catch((e: unknown) => console.warn('[TAMIAS] Could not save the reader range:', e));
}

export const useBenchmarkStore = create<BenchmarkState>((set, get) => ({
  currentProfileId: ensureLocalDefaultProfile(),
  // The previous profile's records go in the same update: a screen that reads
  // the id and the records together never sees the new id with old records.
  // The caller loads the new profile's records next (WorkspacePicker).
  setCurrentProfile: (id) => set({ currentProfileId: id, reference: null, readerCases: [], records: [], recordsRead: false }),

  reference: null,
  setReference: (r) => set({ reference: r }),

  readerCases: [],
  addReaderCase: (c) => {
    const next = [...get().readerCases.filter((x) => x.caseId !== c.caseId), c];
    set({ readerCases: next });
    persistReaderCases(get().currentProfileId, next);
  },
  clearReaderCases: () => {
    set({ readerCases: [] });
    persistReaderCases(get().currentProfileId, []);
  },
  showReaderCasesOf: async (profileId) => {
    const cases = profileId ? await loadReaderCases(profileId).catch(() => []) : [];
    // A later switch wins over a slow read.
    if (get().currentProfileId === profileId) set({ readerCases: cases });
  },

  records: [],
  recordsRead: false,
  setRecords: (r) => set({ records: r, recordsRead: true }),
  addRecord: (r) => set((s) => ({ records: [...s.records, r] })),

  tick: 0,
  bump: () => set((s) => ({ tick: s.tick + 1 })),
}));
