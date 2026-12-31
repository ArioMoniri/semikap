/**
 * Pathology patch models in Library. Review › Pathology › Run picks from
 * this list, so a model added once is there after a reload.
 *
 * The index is per profile in localStorage, like the radiology registry
 * (./registry) and the foundation index (./catalog), under its own key so
 * neither of those ever lists a patch model. The bytes and manifest sit in
 * the shared model cache (lib/fs/opfs.ts, keyed by SHA-256), and the hash
 * joins the profile's cached-model list (lib/state/model-cache-index.ts),
 * so deleting a profile frees bytes no other profile uses.
 */

import { profileScope, type KVStore } from '../workspace/profiles';
import type { PathologyManifest } from '../../types';
import type { OnnxValidation } from './onnx-validate';
import { entryIds, modelId, validationSummary, type RegistryEntry } from './registry';

export interface PathologyRegistryEntry {
  /** SHA-256 of the .onnx bytes. */
  hash: string;
  name: string;
  version: string;
  license: string;
  task: PathologyManifest['output']['type'];
  /** Microns per pixel the model expects, and its patch size. */
  mpp: number;
  patch: [number, number];
  addedAt: string;
  sizeBytes?: number;
  validation: RegistryEntry['validation'];
  /**
   * The manifest as this profile added it; the model runs with this one (the
   * shared `<hash>.pathology.json` is read only for older entries, then copied here).
   */
  manifest?: PathologyManifest;
  /** Earlier `name@version` ids of this file, when it was added again under another name. */
  aliases?: string[];
  /** Where it came from, for a model added from the pathology catalogue (lib/pathology/model-catalog.ts). */
  source?: PathologyModelSource;
}

/** Provenance of a catalogue model: repository, commit, file, and the licence as it was read. */
export interface PathologyModelSource {
  catalogueId: string;
  repo: string;
  revision: string;
  path: string;
  licenceUrl: string;
  licenceChecked: string;
}

const BASE_KEY = 'tamias.registry.pathology.v1';

function keyFor(profileId: string): string {
  return profileScope(profileId).key(BASE_KEY);
}

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

/** The profile's pathology models, newest first. */
export function listPathologyRegistry(profileId: string, store: KVStore | null = defaultStore()): PathologyRegistryEntry[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(keyFor(profileId)) ?? '[]');
    return Array.isArray(parsed) ? (parsed as PathologyRegistryEntry[]) : [];
  } catch {
    return [];
  }
}

/** Add (or refresh) a pathology model; idempotent by hash, and it keeps the day it was first added. */
export function registerPathologyModel(
  profileId: string,
  input: { hash: string; manifest: PathologyManifest; validation: OnnxValidation; sizeBytes?: number; source?: PathologyModelSource },
  store: KVStore | null = defaultStore()
): PathologyRegistryEntry {
  const all = listPathologyRegistry(profileId, store);
  const previous = all.find((e) => e.hash === input.hash);
  const m = input.manifest;
  const entry: PathologyRegistryEntry = {
    hash: input.hash,
    name: m.name,
    version: m.version,
    license: m.license,
    task: m.output.type,
    mpp: m.mpp,
    patch: m.patch,
    addedAt: previous?.addedAt ?? new Date().toISOString(),
    ...(input.sizeBytes !== undefined ? { sizeBytes: input.sizeBytes } : {}),
    validation: validationSummary(input.validation),
    manifest: m,
    ...((input.source ?? previous?.source) ? { source: input.source ?? previous!.source } : {}),
  };
  const aliases = previous ? entryIds(previous).filter((id) => id !== modelId(m)) : [];
  if (aliases.length) entry.aliases = aliases;
  store?.setItem(keyFor(profileId), JSON.stringify([entry, ...all.filter((e) => e.hash !== input.hash)]));
  return entry;
}

export function removePathologyModel(profileId: string, hash: string, store: KVStore | null = defaultStore()): void {
  const all = listPathologyRegistry(profileId, store);
  if (all.some((e) => e.hash === hash)) store?.setItem(keyFor(profileId), JSON.stringify(all.filter((e) => e.hash !== hash)));
}

/**
 * Whether the shared `<hash>.pathology.json` is the manifest this entry was
 * added with: same name, version and task type (see sidecarFits in ./registry).
 */
export function pathologySidecarFits(entry: Pick<PathologyRegistryEntry, 'name' | 'version' | 'task'>, manifest: PathologyManifest): boolean {
  return entry.name === manifest.name && entry.version === manifest.version && entry.task === manifest.output.type;
}

/**
 * Keep `manifest` in an entry written before entries kept their manifest; one
 * that has one keeps it, and one that does not fit (`pathologySidecarFits`) is not kept.
 */
export function backfillPathologyManifest(
  profileId: string,
  hash: string,
  manifest: PathologyManifest,
  store: KVStore | null = defaultStore()
): void {
  const all = listPathologyRegistry(profileId, store);
  const i = all.findIndex((e) => e.hash === hash);
  if (i < 0 || all[i]!.manifest || !pathologySidecarFits(all[i]!, manifest)) return;
  all[i] = { ...all[i]!, manifest };
  store?.setItem(keyFor(profileId), JSON.stringify(all));
}
