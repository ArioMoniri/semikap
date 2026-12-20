/**
 * The active profile's saved comparisons, for the Evaluate list, a
 * comparison's page and the command palette. A profile switch empties the
 * list in the same update as the switch (no screen shows another profile's
 * comparisons) and then reads the new profile's.
 *
 * Tests: tests/comparisons.test.ts.
 */

import { create } from 'zustand';
import {
  createComparison,
  deleteComparison,
  freezeComparison,
  listComparisons,
  renameComparison,
  unfreezeComparison,
  type Comparison,
  type NewComparison,
} from '../benchmark/comparisons';
import type { FrozenState } from '../benchmark/freeze';
import type { AsyncKV } from './profile-data';
import { useBenchmarkStore } from './benchmarkStore';
import { forgetCaseMasks } from '../benchmark/case-masks';

interface ComparisonState {
  /** Whose list this is. */
  profileId: string | null;
  /** Newest first. */
  list: Comparison[];
  /** The list has been read for `profileId`. */
  loaded: boolean;
  /** Read the list of a profile (on start and on a profile switch). */
  load(profileId: string | null): Promise<void>;
  /**
   * Save a comparison into `profileId` (the profile a run started in), or the
   * open profile. It is listed only while that profile is still open.
   */
  create(input: NewComparison, profileId?: string): Promise<Comparison>;
  rename(id: string, name: string): Promise<void>;
  /** Freeze one comparison with what lib/benchmark/freeze.ts pinned. */
  freeze(id: string, frozen: FrozenState): Promise<void>;
  /** Unfreeze it, if `definitionId` is still its freeze: its settings can change again. */
  unfreeze(id: string, definitionId: string): Promise<void>;
  /** Delete one comparison, or several (clearing their results). */
  remove(id: string | readonly string[]): Promise<void>;
}

/** Storage behind the store; tests swap in memoryKV(). */
let backing: AsyncKV | undefined;
export function setComparisonStorage(kv: AsyncKV | undefined): void {
  backing = kv;
}

export const useComparisonStore = create<ComparisonState>((set, get) => ({
  profileId: null,
  list: [],
  loaded: false,
  load: async (profileId) => {
    set({ profileId, list: [], loaded: false });
    const list = profileId ? await listComparisons(profileId, backing).catch(() => []) : [];
    // A later switch wins over a slow read.
    if (get().profileId === profileId) set({ list, loaded: true });
  },
  create: async (input, into) => {
    const profileId = into ?? get().profileId;
    if (!profileId) throw new Error('No profile is open. Choose one in the profile menu, then try again.');
    const c = await createComparison(profileId, input, { store: backing });
    if (get().profileId === profileId) set({ list: [c, ...get().list.filter((x) => x.id !== c.id)] });
    return c;
  },
  rename: async (id, name) => {
    const profileId = get().profileId;
    if (!profileId) return;
    const c = await renameComparison(profileId, id, name, { store: backing });
    if (c && get().profileId === profileId) set({ list: [c, ...get().list.filter((x) => x.id !== id)] });
  },
  freeze: async (id, frozen) => {
    const profileId = get().profileId;
    if (!profileId) return;
    const c = await freezeComparison(profileId, id, frozen, { store: backing });
    if (c && get().profileId === profileId) set({ list: [c, ...get().list.filter((x) => x.id !== id)] });
  },
  unfreeze: async (id, definitionId) => {
    const profileId = get().profileId;
    if (!profileId) return;
    const c = await unfreezeComparison(profileId, id, definitionId, { store: backing });
    if (c && get().profileId === profileId) set({ list: [c, ...get().list.filter((x) => x.id !== id)] });
  },
  remove: async (id) => {
    const profileId = get().profileId;
    if (!profileId) return;
    await deleteComparison(profileId, id, backing);
    const gone = new Set(typeof id === 'string' ? [id] : id);
    // The cases kept for its "Open in Review" go too, unless another comparison still lists them.
    const recordIds = (cs: Comparison[]) => cs.flatMap((c) => (c.results.store === 'benchmark-records' ? c.results.recordIds : []));
    const still = new Set(recordIds(get().list.filter((c) => !gone.has(c.id))));
    forgetCaseMasks(recordIds(get().list.filter((c) => gone.has(c.id))).filter((r) => !still.has(r)));
    if (get().profileId === profileId) set({ list: get().list.filter((x) => !gone.has(x.id)) });
  },
}));

/**
 * Follow the active profile: the switch clears the list at once, then the
 * new profile's comparisons are read. Started once, by the first screen that
 * shows comparisons (and by tests).
 */
let following: (() => void) | null = null;
export function followActiveProfile(): () => void {
  if (following) return following;
  const unsubscribe = useBenchmarkStore.subscribe((s, prev) => {
    if (s.currentProfileId !== prev.currentProfileId) void useComparisonStore.getState().load(s.currentProfileId);
  });
  void useComparisonStore.getState().load(useBenchmarkStore.getState().currentProfileId);
  following = () => {
    unsubscribe();
    following = null;
  };
  return following;
}
