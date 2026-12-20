/**
 * Keeping the open study's unsaved masks on the device, and offering them
 * back after a reload or a crash (#152). Storage is lib/state/saved-work.ts.
 *
 * - While a study the app can open again (an example, a public archive
 *   study) has masks that are not exported, they are written to the device
 *   a moment after each change. Once every mask is exported, the copy is
 *   removed: exported work is not offered.
 * - Opening another study replaces the open one on purpose (the app asks
 *   first when it has masks): its copy is removed. A copy kept by an earlier
 *   visit stays until it is restored or discarded: new work is not kept
 *   meanwhile, and the strip says so (one copy per profile, never lost).
 * - A segmentation that did not change since the last keep keeps its file;
 *   runs never pile up (lib/state/coalesced-runs.ts).
 * - After a reload, `checkRestoreOffer` reads the profile's copy and the
 *   shell offers "Restore your work on <name>" (components/RestoreWorkNotice).
 *
 * Measurements are not kept: the page still asks before leaving with them.
 */

import { create } from 'zustand';
import { useAppStore } from '../state/store';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { onWorkSaved, segmentationKey, unsavedWork } from '../state/unsaved-work';
import {
  dropSavedWork,
  keepWork,
  savedLabels,
  savedWork,
  studyKey,
  type RestoreTarget,
  type SavedSegmentation,
  type SavedWork,
  type SegmentationToKeep,
} from '../state/saved-work';
import { coalescedRuns } from '../state/coalesced-runs';
import { exampleById } from '../fs/examples';
import type { VolumeGeometry } from './geometry';
import { ohifBridge } from './instance';
import { openIdcSeries, restoreTargetOfOpenStudy, syncSegmentations } from './session';

/** How long after the last change the masks are written. */
const KEEP_DELAY_MS = 800;

interface RestoreOfferState {
  /** Work kept by an earlier visit, offered until restored, discarded or replaced. */
  offer: SavedWork | null;
  /** The profile the offer belongs to. */
  profileId: string | null;
  busy: boolean;
  /** Why the last Restore did not work (shown with the offer). */
  error: string | null;
  /** Why the open study's masks are not kept on this computer now (shown in the strip); null while they are. */
  note: string | null;
}

export const useRestoreOffer = create<RestoreOfferState>(() => ({ offer: null, profileId: null, busy: false, error: null, note: null }));

/** What the strip says when the masks could not be kept. No identifiers: it may be read out or logged. */
export const KEEP_NOTES = {
  failed: 'Could not keep your masks on this computer.',
  pending: 'New masks are not kept on this computer until the earlier work is restored or discarded.',
  tooLarge: 'These masks are too large to keep on this computer.',
} as const;

const setNote = (note: string | null) => {
  if (useRestoreOffer.getState().note !== note) useRestoreOffer.setState({ note });
};

/** Ask for a keep run soon (set while the autosave runs). */
let requestKeep: () => void = () => undefined;
/** True while Restore puts masks back: keeping waits for it. */
let restoring = false;

/**
 * True while the open study's unsaved masks are kept on this computer for
 * Restore your work (the desktop close question says so): the study can be
 * opened again and nothing stopped the last keep.
 */
export function masksKeptForRestore(): boolean {
  return restoreTargetOfOpenStudy() !== null && useRestoreOffer.getState().note === null;
}

const profile = () => useBenchmarkStore.getState().currentProfileId;

/** Read the profile's kept work and offer it (on start, and when the profile changes). */
export async function checkRestoreOffer(profileId: string | null = profile()): Promise<void> {
  const w = await savedWork(profileId).catch(() => null);
  if (profile() !== profileId) return;
  const usable = w && (w.target.kind === 'idc' || exampleById(w.target.exampleId)) ? w : null;
  useRestoreOffer.setState({ offer: usable, profileId, busy: false, error: null });
}

/** Discard (or Settings › Remove): the kept copy is removed and not offered again. */
export async function discardRestoreOffer(opts: { profileId?: string | null } = {}): Promise<void> {
  const profileId = opts.profileId !== undefined ? opts.profileId : useRestoreOffer.getState().profileId;
  useRestoreOffer.setState({ offer: null, error: null });
  await dropSavedWork(profileId).catch(() => undefined);
  if (keptNow?.profileId === profileId) forgetKept();
  // New work waited for this copy to go: keep it now.
  requestKeep();
}

const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b));

/** The masks fit the study as it opened now: same voxel grid, spacing and orientation. */
function sameGrid(w: SavedWork, g: VolumeGeometry): boolean {
  if (w.segmentations.some((seg) => seg.dims.some((d, i) => d !== g.dims[i]))) return false;
  if (!w.grid) return true; // kept by an older version: the voxel counts are all it has
  return w.grid.spacing.every((v, i) => near(v, g.spacing[i]!, 1e-3)) && w.grid.direction.every((v, i) => Math.abs(v - (g.direction[i] ?? NaN)) <= 1e-3);
}

async function sameStudyOpen(target: RestoreTarget): Promise<boolean> {
  const open = restoreTargetOfOpenStudy();
  return !!open && useAppStore.getState().volume !== null && (await studyKey(open)) === (await studyKey(target));
}

/** Open the study the work was kept for. False when the reader kept the study that was open. */
async function openTarget(w: SavedWork): Promise<boolean> {
  if (await sameStudyOpen(w.target)) return true;
  if (w.target.kind === 'idc') {
    await openIdcSeries(w.target.studyInstanceUID, w.target.seriesInstanceUID, w.name);
  } else {
    const ex = exampleById(w.target.exampleId);
    if (!ex) throw new Error('This example is no longer in the app.');
    // The example's code loads on first use, as Open › Examples does.
    const { openExample } = await import('../fs/example-open');
    if (!(await openExample(ex))) return false;
  }
  return sameStudyOpen(w.target);
}

/**
 * Restore: open the study again and put its kept masks back, voxel for voxel.
 * Returns how many masks were restored, or null when nothing was done (the
 * reader kept another study open). Throws with a plain message.
 */
export async function restoreKeptWork(): Promise<number | null> {
  const { offer, profileId } = useRestoreOffer.getState();
  if (!offer || !profileId) return null;
  useRestoreOffer.setState({ busy: true, error: null });
  restoring = true;
  try {
    if (!(await openTarget(offer))) {
      useRestoreOffer.setState({ busy: false });
      return null;
    }
    const v = useAppStore.getState().volume!;
    const geometry = await ohifBridge.displaySetGeometry(v.displaySetInstanceUID);
    if (!sameGrid(offer, geometry)) throw new Error('The masks do not fit the study as it opened now.');
    let n = 0;
    for (const seg of offer.segmentations) {
      const labels = await savedLabels(profileId, seg);
      // The reader may have opened another study meanwhile: nothing goes onto it.
      if (useAppStore.getState().volume?.displaySetInstanceUID !== v.displaySetInstanceUID) {
        throw new Error('Another study was opened while the work was restored.');
      }
      const id = await ohifBridge.writeLabelmap({
        labels,
        dims: seg.dims,
        segments: seg.segments,
        name: seg.name,
        displaySetInstanceUID: v.displaySetInstanceUID,
      });
      // A model's segments export as the model's again (AUTOMATIC until someone edits them).
      if (seg.origins?.length) ohifBridge.restoreProvenance(id, new Map(seg.origins.map((o) => [o.index, o.origin])), labels);
      n++;
    }
    syncSegmentations();
    // The copy is this visit's now: the restored masks replace it as they change.
    forgetKept();
    keptNow = { profileId, key: offer.studyKey };
    useRestoreOffer.setState({ offer: null, busy: false, error: null, note: null });
    return n;
  } catch (e) {
    const message = (e as Error).message || 'The work could not be restored.';
    useRestoreOffer.setState({ busy: false, error: message });
    throw e;
  } finally {
    restoring = false;
    requestKeep();
  }
}

/** The study whose masks this visit kept, so its copy goes when it is exported or replaced. */
let keptNow: { profileId: string; key: string } | null = null;
/** What was kept of each segmentation, by id, with the signature it had then: unchanged ones keep their file. */
const keptFiles = new Map<string, { signature: string; saved: SavedSegmentation }>();

function forgetKept(): void {
  keptNow = null;
  keptFiles.clear();
}

/** Changes when the segmentation's voxels, name or segment names change. */
function signatureOf(s: { segmentationId: string; label: string; segments: { index: number; label: string }[] }): string | null {
  const part = ohifBridge.segmentationWork(s.segmentationId);
  return part ? JSON.stringify([part.signature, s.label, s.segments.map((x) => [x.index, x.label])]) : null;
}

async function keepNow(): Promise<void> {
  const profileId = profile();
  if (!profileId) return;
  // Restore is putting masks back: it asks for a keep when it is done.
  if (restoring) return;
  if (keptNow && keptNow.profileId !== profileId) forgetKept(); // the other profile's copy stays theirs
  const { volume, segmentations } = useAppStore.getState();
  // No study open (the viewer lost it, the profile changed): the copy stays, for Restore.
  if (!volume) return;
  const target = restoreTargetOfOpenStudy();
  const key = target ? await studyKey(target) : null;
  // Another study opened in its place: the reader closed it on purpose.
  if (keptNow && keptNow.key !== key) {
    await dropSavedWork(profileId, { studyKey: keptNow.key });
    forgetKept();
  }
  if (!target || !key) {
    setNote(null);
    return;
  }
  const unsaved = new Set(unsavedWork());
  const open = segmentations.filter((s) => unsaved.has(segmentationKey(s.segmentationId)));
  if (open.length === 0) {
    // Everything exported (or nothing drawn yet): nothing to offer.
    if (keptNow?.key === key) await dropSavedWork(profileId, { studyKey: key });
    forgetKept();
    setNote(null);
    return;
  }
  // An earlier visit's copy is still offered: it is not replaced (keepWork would refuse anyway).
  if (useRestoreOffer.getState().offer && !keptNow) {
    setNote(KEEP_NOTES.pending);
    return;
  }
  const read: SegmentationToKeep[] = [];
  /** The id and signature of each entry of `read`. */
  const ids: { id: string; signature: string | null }[] = [];
  for (const s of open) {
    const signature = signatureOf(s);
    const before = keptFiles.get(s.segmentationId);
    if (signature !== null && before?.signature === signature) {
      const { name, dims, segments, origins } = before.saved;
      read.push({ name, dims, segments, ...(origins ? { origins } : {}), reuse: before.saved });
      ids.push({ id: s.segmentationId, signature });
      continue;
    }
    try {
      const r = await ohifBridge.readSegmentation(s.segmentationId);
      const origins = await ohifBridge.segmentOrigins(s.segmentationId).catch(() => null);
      read.push({
        name: s.label,
        dims: r.dims,
        segments: r.segments,
        labels: r.labels,
        ...(origins?.size ? { origins: [...origins].map(([index, origin]) => ({ index, origin })) } : {}),
      });
      ids.push({ id: s.segmentationId, signature });
    } catch {
      /* removed meanwhile, or not a labelmap: nothing to keep of it */
    }
  }
  if (read.length === 0) return;
  const geometry = await ohifBridge.displaySetGeometry(volume.displaySetInstanceUID).catch(() => null);
  // The study may have changed while the masks were read: the next change keeps them.
  if (useAppStore.getState().volume?.displaySetInstanceUID !== volume.displaySetInstanceUID) return;
  const result = await keepWork(
    profileId,
    { target, name: volume.name, ...(geometry ? { grid: { spacing: geometry.spacing, direction: geometry.direction } } : {}), segmentations: read },
    { replaces: keptNow?.key ?? null }
  );
  switch (result.status) {
    case 'kept': {
      keptNow = { profileId, key };
      keptFiles.clear();
      result.saved.segmentations.forEach((saved, i) => {
        const { id, signature } = ids[i]!;
        if (signature !== null) keptFiles.set(id, { signature, saved });
      });
      setNote(null);
      return;
    }
    case 'stale':
      // A kept file went missing: read everything again.
      keptFiles.clear();
      return keepNow();
    case 'pending':
      setNote(KEEP_NOTES.pending);
      return;
    case 'too-large':
      forgetKept();
      setNote(KEEP_NOTES.tooLarge);
      return;
    case 'failed':
      // The copy before this attempt (if any) stays as it was.
      keptFiles.clear();
      setNote(KEEP_NOTES.failed);
      console.warn('[TAMIAS] Could not keep the masks on this device.');
      return;
    case 'no-storage':
      return;
  }
}

/** Follow the open study and keep its unsaved masks on the device. Returns the stop function. */
export function startWorkAutosave(): () => void {
  const runs = coalescedRuns(keepNow, {
    delayMs: KEEP_DELAY_MS,
    onError: () => {
      setNote(KEEP_NOTES.failed);
      console.warn('[TAMIAS] Could not keep the masks on this device.');
    },
  });
  const schedule = () => runs.request();
  requestKeep = schedule;
  const offStore = useAppStore.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.segmentations !== prev.segmentations) schedule();
  });
  const offSaved = onWorkSaved(schedule);
  const offProfile = useBenchmarkStore.subscribe((s, prev) => {
    if (s.currentProfileId !== prev.currentProfileId) void checkRestoreOffer(s.currentProfileId);
  });
  return () => {
    runs.stop();
    if (requestKeep === schedule) requestKeep = () => undefined;
    offStore();
    offSaved();
    offProfile();
  };
}
