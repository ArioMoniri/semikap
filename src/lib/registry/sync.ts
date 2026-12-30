/**
 * Keeps the per-profile registry and profile data in step with what the user
 * loads, so no panel has to remember to do it:
 *
 *  - a model loaded in the Model picker is registered (source `viewer`) in the
 *    active profile and becomes selectable in Batch runs, and is remembered as
 *    the profile's last used model;
 *  - a foundation model loaded (Library's Add model sheet, Review, the toy
 *    demo) is added to the profile's list;
 *  - either becomes the first of the profile's recent models (Review's picker);
 *  - the open study is remembered (IDC: study/series UIDs; local: name only).
 *
 * Started once from main.tsx. The pure steps are exported for tests.
 */

import { useAppStore, type ModelRecord, type VolumeRecord } from '../state/store';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { useFoundationStore, type LoadedFoundationModel } from '../foundation/store';
import { saveLastModel, saveOpenStudy, type AsyncKV, type OpenStudyRef } from '../state/profile-data';
import type { KVStore } from '../workspace/profiles';
import { validateOnnx } from './onnx-validate';
import { getEntry, registerModel, type RegistryEntry } from './registry';
import { listFoundationRegistry, registerFoundationModel } from './catalog';
import { markModelUsed } from './library';
import { nextTask } from '../ohif/next-task';

/**
 * Register a model loaded in the viewer. A model already in the registry keeps
 * its entry (and its source); validation runs only for new models.
 * Returns the new entry, or null when nothing changed.
 */
export function registerLoadedModel(profileId: string, model: ModelRecord, store?: KVStore | null): RegistryEntry | null {
  if (getEntry(profileId, model.hash, store)) return null;
  return registerModel(
    profileId,
    { hash: model.hash, manifest: model.manifest, validation: validateOnnx(model.bytes), source: 'viewer' },
    store,
  );
}

/**
 * Record a loaded foundation model; false when it was already listed. An entry
 * written before Library kept manifests gets its manifest now.
 */
export function registerLoadedFoundation(profileId: string, m: LoadedFoundationModel, store?: KVStore | null): boolean {
  const listed = listFoundationRegistry(profileId, store).find((e) => e.hash === m.info.sha256);
  if (listed?.manifest) return false;
  registerFoundationModel(profileId, { hash: m.info.sha256, hashKind: m.info.hashKind, manifest: m.manifest }, store);
  return !listed;
}

/** The reference kept for an open study: UIDs for IDC, the name only for local files. */
export function studyRef(v: VolumeRecord, at = new Date()): OpenStudyRef {
  const openedAt = at.toISOString();
  if (v.origin === 'idc') {
    return {
      origin: 'idc',
      name: v.name,
      studyInstanceUID: v.studyInstanceUID,
      ...(v.seriesInstanceUID ? { seriesInstanceUID: v.seriesInstanceUID } : {}),
      openedAt,
    };
  }
  return { origin: 'local', name: v.name, openedAt };
}

/** Subscribe the registry and profile data to the app stores. Returns an unsubscribe function. */
export function startModelRegistrySync(opts: { kv?: AsyncKV; store?: KVStore | null } = {}): () => void {
  const profile = () => useBenchmarkStore.getState().currentProfileId;
  const bump = () => useBenchmarkStore.getState().bump();

  const offModel = useAppStore.subscribe((s, prev) => {
    const model = s.model;
    const id = profile();
    if (!model || !id || model === prev.model) return;
    // Validation parses the whole graph; keep it off the load click.
    setTimeout(() => {
      try {
        if (registerLoadedModel(id, model, opts.store)) bump();
      } catch (e) {
        console.warn('[TAMIAS] Could not register the loaded model:', e);
      }
    }, 0);
    markModelUsed(id, model.hash, opts.store);
    void saveLastModel(id, { hash: model.hash, name: model.manifest.name, version: model.manifest.version }, opts.kv);
  });

  const offStudy = useAppStore.subscribe((s, prev) => {
    const id = profile();
    if (!s.volume || !id || s.volume === prev.volume) return;
    const v = s.volume;
    const p = prev.volume;
    if (p && p.origin === v.origin && p.name === v.name && p.studyInstanceUID === v.studyInstanceUID && p.seriesInstanceUID === v.seriesInstanceUID) return;
    // Saved in a task after the one that shows the study (#240).
    const ref = studyRef(v);
    void nextTask().then(() => saveOpenStudy(id, ref, opts.kv));
  });

  const offFoundation = useFoundationStore.subscribe((s, prev) => {
    const id = profile();
    if (!id || s.models === prev.models) return;
    let changed = false;
    for (const m of s.models) {
      if (prev.models.includes(m)) continue;
      changed = registerLoadedFoundation(id, m, opts.store) || changed;
      markModelUsed(id, m.info.sha256, opts.store);
    }
    if (changed) bump();
  });

  return () => {
    offModel();
    offStudy();
    offFoundation();
  };
}
