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
 *   visit stays until it is restored, discarded, or new work replaces it.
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
  type SavedWork,
} from '../state/saved-work';
import { exampleById } from '../fs/examples';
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
}

export const useRestoreOffer = create<RestoreOfferState>(() => ({ offer: null, profileId: null, busy: false, error: null }));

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
  try {
    if (!(await openTarget(offer))) {
      useRestoreOffer.setState({ busy: false });
      return null;
    }
    const v = useAppStore.getState().volume!;
    const geometry = await ohifBridge.displaySetGeometry(v.displaySetInstanceUID);
    for (const seg of offer.segmentations) {
      if (seg.dims.some((d, i) => d !== geometry.dims[i])) {
        throw new Error(`${seg.name} does not fit the study as it opened now.`);
      }
    }
    let n = 0;
    for (const seg of offer.segmentations) {
      const labels = await savedLabels(profileId, seg);
      await ohifBridge.writeLabelmap({
        labels,
        dims: seg.dims,
        segments: seg.segments,
        name: seg.name,
        displaySetInstanceUID: v.displaySetInstanceUID,
      });
      n++;
    }
    syncSegmentations();
    useRestoreOffer.setState({ offer: null, busy: false, error: null });
    return n;
  } catch (e) {
    const message = (e as Error).message || 'The work could not be restored.';
    useRestoreOffer.setState({ busy: false, error: message });
    throw e;
  }
}

/** The study whose masks this visit kept, so its copy goes when it is exported or replaced. */
let keptNow: { profileId: string; key: string } | null = null;

async function keepNow(): Promise<void> {
  const profileId = profile();
  if (!profileId) return;
  if (keptNow && keptNow.profileId !== profileId) keptNow = null; // the other profile's copy stays theirs
  const { volume, segmentations } = useAppStore.getState();
  // No study open (the viewer lost it, the profile changed): the copy stays, for Restore.
  if (!volume) return;
  const target = restoreTargetOfOpenStudy();
  const key = target ? await studyKey(target) : null;
  // Another study opened in its place: the reader closed it on purpose.
  if (keptNow && keptNow.key !== key) {
    await dropSavedWork(profileId, { studyKey: keptNow.key });
    keptNow = null;
  }
  if (!target || !key) return;
  const unsaved = new Set(unsavedWork());
  const open = segmentations.filter((s) => unsaved.has(segmentationKey(s.segmentationId)));
  if (open.length === 0) {
    // Everything exported (or nothing drawn yet): nothing to offer.
    if (keptNow?.key === key) await dropSavedWork(profileId, { studyKey: key });
    keptNow = null;
    return;
  }
  const read = [];
  for (const s of open) {
    try {
      const r = await ohifBridge.readSegmentation(s.segmentationId);
      read.push({ name: s.label, dims: r.dims, segments: r.segments, labels: r.labels });
    } catch {
      /* removed meanwhile, or not a labelmap: nothing to keep of it */
    }
  }
  if (read.length === 0) return;
  // The study may have changed while the masks were read: the next change keeps them.
  if (useAppStore.getState().volume?.displaySetInstanceUID !== volume.displaySetInstanceUID) return;
  const result = await keepWork(profileId, { target, name: volume.name, segmentations: read });
  if (result !== 'kept') return;
  keptNow = { profileId, key };
  // New work replaced what an earlier visit kept.
  if (useRestoreOffer.getState().offer) useRestoreOffer.setState({ offer: null, error: null });
}

/** Follow the open study and keep its unsaved masks on the device. Returns the stop function. */
export function startWorkAutosave(): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      chain = chain.then(keepNow).catch((e: unknown) => console.warn('[TAMIAS] Could not keep the masks on this device:', (e as Error).message));
    }, KEEP_DELAY_MS);
  };
  const offStore = useAppStore.subscribe((s, prev) => {
    if (s.volume !== prev.volume || s.segmentations !== prev.segmentations) schedule();
  });
  const offSaved = onWorkSaved(schedule);
  const offProfile = useBenchmarkStore.subscribe((s, prev) => {
    if (s.currentProfileId !== prev.currentProfileId) void checkRestoreOffer(s.currentProfileId);
  });
  return () => {
    clearTimeout(timer);
    offStore();
    offSaved();
    offProfile();
  };
}
