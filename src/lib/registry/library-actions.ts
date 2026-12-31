/**
 * What Library does to models: add one (task, pathology or the bundled
 * examples), load one for Review, and remove one. The stores keep their own
 * formats (./registry, ./pathology-models, ./catalog); this module keeps them,
 * the shared model cache and the profile's cached-model list in step.
 *
 * Removing a model takes it off the profile's lists. Its file is deleted only
 * when no other profile uses it, as the old "Cached models" list did; saved
 * comparisons, results and monitoring records are never touched.
 */

import { asBytes, type Bytes, type ModelManifest, type PathologyManifest } from '../../types';
import {
  cacheModel,
  cachePathologyModel,
  deleteCachedModel,
  loadCachedModel,
  loadCachedModelBytes,
  loadCachedPathologyModel,
  sha256Hex,
} from '../fs/opfs';
import { bundledModel, bundledPathologyExample, isBundledModelHash } from '../fs/bundled-examples';
import { addProfileModel, profileModelHashes, removeProfileModel } from '../state/model-cache-index';
import type { ModelRecord } from '../state/store';
import { buildModelRecord, type PathologyModelRecord } from '../pathology/model-record';
import { parsePathologyManifest } from '../pathology/manifest';
import { cacheKey, deleteCachedModel as deleteFoundationCopy } from '../foundation/cache';
import { loadFromCache, foundationRuntime, type Device } from '../foundation/runtime';
import { modelLabel, newModelId, useFoundationStore, type LoadedFoundationModel } from '../foundation/store';
import { removeStoredFoundationModel, storedFoundationModels } from '../foundation/profile-state';
import { licenseGate, listLicenseAcks } from '../foundation/license-ack';
import { loadToyDemo, toyDemoManifests } from '../foundation/toy-demo';
import type { FoundationManifest } from '../foundation/manifest';
import { recommendedFoundationModels } from './recommended';
import { validateOnnx, type OnnxValidation } from './onnx-validate';
import { backfillEntryManifest, getEntry, listRegistry, registerModel, removeModel, sidecarFits } from './registry';
import { listFoundationRegistry, registerFoundationModel, removeFoundationModel } from './catalog';
import {
  backfillPathologyManifest,
  listPathologyRegistry,
  pathologySidecarFits,
  registerPathologyModel,
  removePathologyModel,
  type PathologyModelSource,
} from './pathology-models';
import { forgetModelUse, markModelUsed, type LibraryModel } from './library';
import type { DownloadedCatalogueModel } from '../catalogue/download';

/** Optional facts for the model card. */
export interface ModelNotes {
  sourceUrl?: string;
  intendedUse?: string;
  limitations?: string;
}

/** Keep a radiology task model's file and add it to the profile's Library. */
export async function addTaskModel(
  profileId: string,
  input: { bytes: Bytes; manifest: ModelManifest; validation: OnnxValidation; hash?: string; notes?: ModelNotes }
): Promise<string> {
  const hash = input.hash ?? (await sha256Hex(input.bytes));
  await cacheModel(input.bytes, input.manifest).catch((e) => console.warn('[TAMIAS] Could not keep the model file:', e));
  registerModel(profileId, { hash, manifest: input.manifest, validation: input.validation, ...input.notes });
  addProfileModel(profileId, hash);
  return hash;
}

/** Said when browser storage does not keep every member of an ensemble. */
const ENSEMBLE_NOT_KEPT = 'This browser could not keep all the models of this ensemble (its storage may be full), so it was not added.';

/**
 * The ONNX check of an ensemble: every member checked, member 1's details shown. A member
 * whose check finds problems, or whose inputs or outputs differ from member 1's, makes the
 * whole ensemble's check fail; its problems are named by member number.
 */
function ensembleValidation(files: readonly Bytes[]): OnnxValidation {
  const checks = files.map((f) => validateOnnx(f));
  const first = checks[0]!;
  const io = (v: OnnxValidation) => JSON.stringify([v.inputs, v.outputs]);
  const errors = [...first.errors.map((e) => (files.length > 1 ? `Member 1: ${e}` : e))];
  const warnings = [...first.warnings.map((w) => (files.length > 1 ? `Member 1: ${w}` : w))];
  for (const [i, v] of checks.entries()) {
    if (i === 0) continue;
    errors.push(...v.errors.map((e) => `Member ${i + 1}: ${e}`));
    warnings.push(...v.warnings.map((w) => `Member ${i + 1}: ${w}`));
    if (v.ok && first.ok && io(v) !== io(first)) errors.push(`Member ${i + 1} has other inputs or outputs than member 1.`);
  }
  return { ...first, ok: errors.length === 0 && checks.every((v) => v.ok), errors, warnings };
}

/**
 * Add a downloaded catalogue model (src/lib/catalogue) to the profile's Library. A single
 * network is added as any model. An ensemble is one entry under its run identity, with the
 * ensemble manifest; each member's network is kept in the shared cache by its own SHA-256
 * and listed for the profile, so it stays while any profile uses it. Every member must be
 * kept (Review loads them from browser storage): when one is not, nothing is added and the
 * member files kept for it are removed again, unless something else uses them.
 */
export async function addCatalogueModel(profileId: string, dl: DownloadedCatalogueModel): Promise<string> {
  const { entry, manifest, files } = dl;
  const notes: ModelNotes = { sourceUrl: entry.sourceUrl, intendedUse: entry.intendedUse, limitations: entry.limitations };
  if (!manifest.ensemble) {
    return addTaskModel(profileId, { bytes: files[0]!, manifest, validation: validateOnnx(files[0]!), hash: dl.hash, notes });
  }
  const { ensemble: _e, ...memberManifest } = manifest;
  const listedBefore = new Set(profileModelHashes(profileId));
  const added: string[] = [];
  try {
    for (const [i, member] of manifest.ensemble.members.entries()) {
      // The sidecar of a member file describes that file: the ensemble's settings without the ensemble.
      await cacheModel(files[i]!, { ...memberManifest, name: `${manifest.name} · member ${i + 1}`, sha256: member.sha256 });
      addProfileModel(profileId, member.sha256);
      added.push(member.sha256);
      // cacheModel keeps going when storage refuses a file (a single model still runs): ask whether it is there.
      if (!(await loadCachedModelBytes(member.sha256))) throw new Error(ENSEMBLE_NOT_KEPT);
    }
  } catch (e) {
    const inEnsembles = ensembleMemberHashes(profileId);
    for (const hash of added) {
      if (listedBefore.has(hash) || !!getEntry(profileId, hash) || inEnsembles.has(hash)) continue;
      const { usedElsewhere } = removeProfileModel(profileId, hash);
      if (!usedElsewhere) await deleteCachedModel(hash).catch(() => undefined);
    }
    throw e instanceof Error && e.message === ENSEMBLE_NOT_KEPT ? e : new Error(ENSEMBLE_NOT_KEPT);
  }
  registerModel(profileId, { hash: dl.hash, manifest, validation: ensembleValidation(files), ...notes });
  return dl.hash;
}

/** Hashes of the member files of the profile's ensembles. */
function ensembleMemberHashes(profileId: string): Set<string> {
  const out = new Set<string>();
  for (const e of listRegistry(profileId)) for (const m of e.manifest?.ensemble?.members ?? []) out.add(m.sha256);
  return out;
}

/** Keep a pathology patch model's file and add it to the profile's Library. */
export async function addPathologyModel(
  profileId: string,
  record: PathologyModelRecord,
  validation: OnnxValidation = validateOnnx(record.bytes),
  source?: PathologyModelSource
): Promise<void> {
  await cachePathologyModel(asBytes(record.bytes), record.manifest).catch(() => false);
  registerPathologyModel(profileId, {
    hash: record.hash,
    manifest: record.manifest,
    validation,
    sizeBytes: record.bytes.byteLength,
    ...(source ? { source } : {}),
  });
  addProfileModel(profileId, record.hash);
}

/**
 * Add a pathology model that was loaded in the viewer (an example) unless
 * Library has it already. True when it was added.
 */
export async function rememberPathologyModel(profileId: string, record: PathologyModelRecord): Promise<boolean> {
  if (listPathologyRegistry(profileId).some((e) => e.hash === record.hash)) return false;
  await addPathologyModel(profileId, record);
  return true;
}

/** The example models that come with the app, added to Library: nothing is downloaded. */
export async function addExampleModels(profileId: string): Promise<number> {
  let added = 0;
  const seg = await bundledModel();
  if (!getEntry(profileId, seg.hash)) {
    await addTaskModel(profileId, { bytes: seg.bytes, manifest: seg.manifest, validation: validateOnnx(seg.bytes), hash: seg.hash });
    added += 1;
  }
  const path = await bundledPathologyExample();
  const tissue = await buildModelRecord(path.model.name, path.model.bytes, path.model.manifest);
  if (await rememberPathologyModel(profileId, tissue)) added += 1;
  const { toyDemoFiles } = await import('../foundation/toy-demo-data');
  const files = toyDemoFiles();
  const listed = new Set(listFoundationRegistry(profileId).map((e) => e.hash));
  for (const [i, manifest] of toyDemoManifests().entries()) {
    const hash = await sha256Hex(asBytes(new Uint8Array(await files.encoders[i]!.arrayBuffer())));
    if (listed.has(hash)) continue;
    registerFoundationModel(profileId, { hash, hashKind: 'sha256', manifest });
    added += 1;
  }
  return added;
}

/** Said when a model's manifest for this profile is not known and has to be chosen again. */
export const CONFIRM_SETTINGS = 'This model’s settings need to be confirmed for this profile.';

/**
 * Loading a Library model for Review: loaded, its file is gone, or its
 * settings (manifest) must be confirmed first. `file` is the model file from
 * browser storage, to give the Add model sheet with nothing else: the shared
 * sidecar may be another profile's manifest, so it is not offered.
 */
export type ModelLoad<T> = { kind: 'loaded'; model: T } | { kind: 'missing' } | { kind: 'confirm'; file: File };

const asFile = (bytes: Bytes, name: string) => new File([bytes as Uint8Array<ArrayBuffer>], name);

/**
 * A radiology task model of the profile's Library, ready for the viewer. It
 * runs with the manifest this profile added it with (its registry entry).
 * An entry written before entries kept manifests reads the shared cache
 * sidecar only when the sidecar fits it (same name, version and modality),
 * and keeps it from then on; otherwise, as for a file the profile has no
 * entry for, its settings must be confirmed. The example model that comes
 * with the app loads from the app when browser storage does not have it, and
 * is kept there for next time.
 */
export async function loadTaskModel(profileId: string, hash: string): Promise<ModelLoad<ModelRecord>> {
  const entry = getEntry(profileId, hash);
  const spec = entry?.manifest?.ensemble;
  if (entry?.manifest && spec) {
    // An ensemble: every member from browser storage (each checked against its hash there), or none.
    const members: Bytes[] = [];
    for (const m of spec.members) {
      const b = await loadCachedModelBytes(m.sha256);
      if (!b) return { kind: 'missing' };
      members.push(b);
    }
    return {
      kind: 'loaded',
      model: {
        source: { name: `${entry.manifest.name} (cached)`, hint: `Browser storage · ${spec.members.length} members`, bytes: members[0]! },
        bytes: members[0]!,
        hash,
        manifest: entry.manifest,
        members,
      },
    };
  }
  let bytes = await loadCachedModelBytes(hash);
  let manifest = entry?.manifest ?? null;
  if (!bytes && isBundledModelHash(hash)) {
    const seg = await bundledModel();
    bytes = seg.bytes;
    if (!manifest && (!entry || sidecarFits(entry, seg.manifest))) manifest = seg.manifest;
    await cacheModel(seg.bytes, seg.manifest).catch(() => undefined);
    addProfileModel(profileId, hash);
  }
  if (!bytes) return { kind: 'missing' };
  if (!manifest) {
    const cached = await loadCachedModel(hash).catch(() => null);
    const sidecar = cached?.meta.manifest;
    if (!entry || !sidecar || !sidecarFits(entry, sidecar)) {
      return { kind: 'confirm', file: asFile(bytes, `${entry?.name ?? 'model'}.onnx`) };
    }
    manifest = sidecar;
    backfillEntryManifest(profileId, hash, manifest);
  }
  return {
    kind: 'loaded',
    model: {
      source: { name: `${manifest.name} (cached)`, hint: `Browser storage · ${hash.slice(0, 12)}`, bytes },
      bytes,
      hash,
      manifest,
    },
  };
}

/**
 * A pathology model of the profile's Library, with the manifest this profile
 * added it with; for an older entry, the shared sidecar only when it fits
 * (same name, version and task type), as for task models.
 */
export async function loadPathologyModel(profileId: string, hash: string): Promise<ModelLoad<PathologyModelRecord>> {
  const entry = listPathologyRegistry(profileId).find((e) => e.hash === hash);
  let bytes: Bytes | null;
  let manifest: PathologyManifest;
  if (entry?.manifest) {
    bytes = await loadCachedModelBytes(hash);
    manifest = entry.manifest;
  } else {
    bytes = await loadCachedModelBytes(hash);
    if (!bytes) return { kind: 'missing' };
    const cached = await loadCachedPathologyModel(hash).catch(() => null);
    let sidecar: PathologyManifest | null = null;
    try {
      sidecar = cached ? parsePathologyManifest(cached.manifest as PathologyManifest) : null;
    } catch {
      sidecar = null;
    }
    if (!entry || !sidecar || !pathologySidecarFits(entry, sidecar)) {
      return { kind: 'confirm', file: asFile(bytes, `${entry?.name ?? 'model'}.onnx`) };
    }
    manifest = sidecar;
    backfillPathologyManifest(profileId, hash, manifest);
  }
  if (!bytes) return { kind: 'missing' };
  return { kind: 'loaded', model: { fileName: `${manifest.name}.onnx`, bytes, hash, manifest } };
}

/** The manifest Library knows for a foundation model: its own, or the recommended one with the same repository. */
export function foundationManifestOf(m: LibraryModel): FoundationManifest | null {
  if (m.foundation?.manifest) return m.foundation.manifest;
  const repo = m.hfRepo?.toLowerCase();
  return recommendedFoundationModels().find((r) => repo && r.manifest.source?.hfRepo.toLowerCase() === repo)?.manifest ?? null;
}

export type FoundationLoad =
  | { kind: 'loaded'; model: LoadedFoundationModel; images?: File[] }
  /** Not in memory and no copy kept here: its files must be chosen again. */
  | { kind: 'needs-files'; manifest: FoundationManifest | null };

/**
 * Make a Library foundation model ready to run: the one in memory, the toy
 * demo (with its example images), or a copy kept in browser storage.
 */
export async function ensureFoundationLoaded(m: LibraryModel, device: Device): Promise<FoundationLoad> {
  const inMemory = useFoundationStore.getState().models.find((x) => x.info.sha256 === m.key);
  if (m.toyDemo) {
    if (inMemory) {
      const { toyDemoFiles } = await import('../foundation/toy-demo-data');
      return { kind: 'loaded', model: inMemory, images: toyDemoFiles().images };
    }
    const index = toyDemoManifests().findIndex((t) => t.name === m.name);
    const demo = await loadToyDemo(index > 0 ? 2 : 1, device);
    const model = demo.models.find((x) => x.manifest.name === m.name) ?? demo.models[0]!;
    // Only the encoder asked for stays loaded.
    for (const other of demo.models) {
      if (other === model) continue;
      await foundationRuntime().unload(other.id);
      useFoundationStore.getState().remove(other.id);
    }
    return { kind: 'loaded', model, images: demo.images };
  }
  if (inMemory) return { kind: 'loaded', model: inMemory };
  const manifest = foundationManifestOf(m);
  const profileId = useFoundationStore.getState().profileId;
  if (!manifest || !profileId) return { kind: 'needs-files', manifest };
  const allowed = licenseGate(manifest, listLicenseAcks(profileId)).allowed.cache;
  const files = allowed && storedFoundationModels(profileId).includes(cacheKey(manifest)) ? await loadFromCache(manifest) : null;
  if (!files) return { kind: 'needs-files', manifest };
  const id = newModelId(manifest);
  const info = await foundationRuntime().load(id, manifest, files, device);
  if (useFoundationStore.getState().profileId !== profileId) {
    await foundationRuntime().unload(id);
    throw new Error('The profile changed while the model was loading, so it was not kept.');
  }
  const model = { id, manifest, info, label: modelLabel(manifest) };
  useFoundationStore.getState().add(model);
  return { kind: 'loaded', model };
}

/** Record that a model was used in Review (the picker lists it first). */
export function noteModelUsed(profileId: string | null, key: string): void {
  if (profileId) markModelUsed(profileId, key);
}

/**
 * Take a model out of the profile's Library. Its file goes only when no other
 * profile uses it; a foundation model in memory is unloaded.
 */
export async function removeLibraryModel(profileId: string, m: LibraryModel): Promise<void> {
  forgetModelUse(profileId, m.key);
  if (m.family === 'foundation') {
    removeFoundationModel(profileId, m.key);
    const store = useFoundationStore.getState();
    for (const loaded of store.models.filter((x) => x.info.sha256 === m.key)) {
      await foundationRuntime().unload(loaded.id).catch(() => undefined);
      store.remove(loaded.id);
    }
    const manifest = foundationManifestOf(m);
    if (manifest && !m.toyDemo) {
      const key = cacheKey(manifest);
      if (storedFoundationModels(profileId).includes(key)) {
        const { usedElsewhere } = removeStoredFoundationModel(profileId, key);
        if (!usedElsewhere) await deleteFoundationCopy(key).catch(() => undefined);
      }
    }
    return;
  }
  const members = m.viewer === 'pathology' ? [] : (getEntry(profileId, m.key)?.manifest?.ensemble?.members ?? []).map((x) => x.sha256);
  if (m.viewer === 'pathology') removePathologyModel(profileId, m.key);
  else removeModel(profileId, m.key);
  // An ensemble has no file of its own: its members' files are what is kept.
  const files = members.length ? members : [m.key];
  const inEnsembles = ensembleMemberHashes(profileId);
  for (const hash of files) {
    // The same file may also be listed as the other viewer's model, or be a member of another ensemble.
    const stillListed = listPathologyRegistry(profileId).some((e) => e.hash === hash) || !!getEntry(profileId, hash) || inEnsembles.has(hash);
    if (stillListed) continue;
    const { usedElsewhere } = removeProfileModel(profileId, hash);
    if (!usedElsewhere) await deleteCachedModel(hash).catch(() => undefined);
  }
  if (members.length) removeProfileModel(profileId, m.key);
}
