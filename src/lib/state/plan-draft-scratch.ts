/**
 * A scratch copy of a study's plan draft (#258 P2), written synchronously on
 * every edit. The study store (IndexedDB) stays the source of truth, but its
 * writes are asynchronous: a reload or a closed tab right after typing can
 * tear the page down before the write starts. The scratch copy survives
 * that, and the plan form restores it on the next load, saves it to the
 * store and clears it.
 *
 * Plan text only (title, intended use, settings); never patient data. The
 * key ends with the profile's suffix (`profileScope`), so deleting the
 * profile removes it with the profile's other keys.
 */
import { sessionKV, type SyncKV } from '../fs/storage-probe';
import { PLAN_SCHEMA, type AnalysisPlan } from '../plan/plan';
import { profileScope } from '../workspace/profiles';

const BASE = 'tamias.plan-draft-scratch.v1';

export interface DraftScratch {
  /** Increases with each edit; a save clears the copy only up to the edit it saved. */
  rev: number;
  plan: AnalysisPlan;
}

const keyOf = (profileId: string, studyId: string) => profileScope(profileId).key(`${BASE}.${studyId}`);

/** The unsaved edit of a study's draft, or null. */
export function readDraftScratch(profileId: string, studyId: string, kv: SyncKV = sessionKV()): DraftScratch | null {
  try {
    const raw = kv.getItem(keyOf(profileId, studyId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<DraftScratch>;
    if (typeof v.rev !== 'number' || !v.plan || v.plan.schema !== PLAN_SCHEMA) return null;
    return v as DraftScratch;
  } catch {
    return null;
  }
}

/** Keep an edit at once. A storage that refuses is ignored: the store's save still runs. */
export function writeDraftScratch(profileId: string, studyId: string, plan: AnalysisPlan, rev: number, kv: SyncKV = sessionKV()): void {
  try {
    kv.setItem(keyOf(profileId, studyId), JSON.stringify({ rev, plan }));
  } catch {
    // Nothing to do: the IndexedDB save is the one that counts.
  }
}

/** The store has the edit `rev`: drop the copy unless a newer edit is waiting. */
export function clearDraftScratch(profileId: string, studyId: string, rev: number, kv: SyncKV = sessionKV()): void {
  const cur = readDraftScratch(profileId, studyId, kv);
  if (cur && cur.rev > rev) return;
  try {
    kv.removeItem(keyOf(profileId, studyId));
  } catch {
    // Ignored, as above.
  }
}
