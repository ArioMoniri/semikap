/**
 * One list of every model a profile has added or loaded, whatever the panel:
 * segmentation models from the Benchmark panel or the Model picker (the
 * registry in ./registry) and foundation models loaded in Review › Run (Library), plus
 * the curated recommendations not yet loaded. Each row says where it came from.
 *
 * Foundation models are indexed per profile in localStorage (name, version,
 * licence, hash); their weights stay in the Foundation cache.
 */

import { profileScope, type KVStore } from '../workspace/profiles';
import { licenseAttention, type FoundationManifest, type LicenseInfo } from '../foundation/manifest';
import { entrySource, listRegistry, MODEL_SOURCE_LABELS, type ModelSource, type RegistryEntry } from './registry';
import { recommendedFoundationModels } from './recommended';

export interface FoundationRegistryEntry {
  /** SHA-256 of the main ONNX file, or a fingerprint over the files (see `hashKind`). */
  hash: string;
  hashKind?: 'sha256' | 'fingerprint';
  name: string;
  version: string;
  task: FoundationManifest['task'];
  runtime: FoundationManifest['runtime'];
  license: LicenseInfo;
  hfRepo?: string;
  addedAt: string;
  /**
   * The manifest, so Library can load the model again from a stored copy or
   * ask for its files (missing on entries written before Library kept it).
   */
  manifest?: FoundationManifest;
}

const FOUNDATION_KEY = 'tamias.registry.foundation.v1';

function defaultStore(): KVStore | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* sandboxed */
  }
  return null;
}

export function listFoundationRegistry(profileId: string, store: KVStore | null = defaultStore()): FoundationRegistryEntry[] {
  if (!store) return [];
  try {
    const parsed = JSON.parse(store.getItem(profileScope(profileId).key(FOUNDATION_KEY)) ?? '[]');
    return Array.isArray(parsed) ? (parsed as FoundationRegistryEntry[]) : [];
  } catch {
    return [];
  }
}

/** Record a loaded foundation model for the profile (idempotent by hash; newest first). */
export function registerFoundationModel(
  profileId: string,
  input: { hash: string; hashKind?: 'sha256' | 'fingerprint'; manifest: FoundationManifest },
  store: KVStore | null = defaultStore(),
): FoundationRegistryEntry {
  const m = input.manifest;
  const entry: FoundationRegistryEntry = {
    hash: input.hash,
    ...(input.hashKind ? { hashKind: input.hashKind } : {}),
    name: m.name,
    version: m.version,
    task: m.task,
    runtime: m.runtime,
    license: m.license,
    ...(m.source ? { hfRepo: m.source.hfRepo } : {}),
    addedAt: new Date().toISOString(),
    manifest: m,
  };
  const rest = listFoundationRegistry(profileId, store).filter((e) => e.hash !== input.hash);
  store?.setItem(profileScope(profileId).key(FOUNDATION_KEY), JSON.stringify([entry, ...rest]));
  return entry;
}

/** Take a foundation model off the profile's list (its stored copy is handled by the caller). */
export function removeFoundationModel(profileId: string, hash: string, store: KVStore | null = defaultStore()): void {
  const all = listFoundationRegistry(profileId, store);
  if (all.some((e) => e.hash === hash)) {
    store?.setItem(profileScope(profileId).key(FOUNDATION_KEY), JSON.stringify(all.filter((e) => e.hash !== hash)));
  }
}

export type ModelListingSource = ModelSource | 'foundation' | 'recommended';

export interface ModelListing {
  /** Hash for added/loaded models; `recommended:<id>` for recommendations. */
  key: string;
  name: string;
  version: string;
  task: 'segmentation' | FoundationManifest['task'];
  source: ModelListingSource;
  sourceLabel: string;
  /** Licence as shown (SPDX id or name). */
  license: string;
  /** Restrictions to badge: "gated", "non-commercial", "no derivatives". */
  licenseFlags: string[];
  /** Hugging Face repo, when known. */
  hfRepo?: string;
  /** Segmentation models whose bytes are in the device cache: selectable for a batch run. */
  batchReady: boolean;
  /** The registry entry, for segmentation models. */
  entry?: RegistryEntry;
}

/** Licence restrictions inferred from an SPDX-like string (segmentation manifests carry only a string). */
export function flagsFromSpdx(license: string): string[] {
  const s = license.toUpperCase();
  const flags: string[] = [];
  if (/(^|[-_ ])NC([-_ ]|$)/.test(s) || s.includes('NON-COMMERCIAL') || s.includes('NONCOMMERCIAL')) flags.push('non-commercial');
  if (/(^|[-_ ])ND([-_ ]|$)/.test(s) || s.includes('NO-DERIVATIVES')) flags.push('no derivatives');
  return flags;
}

export const ATTENTION_TEXT: Record<string, string> = { gated: 'gated', 'non-commercial': 'non-commercial', 'no-derivatives': 'no derivatives' };

/**
 * Every model of the profile in one list: segmentation models (Benchmark panel
 * and Model picker), then foundation models, then, unless `includeRecommended`
 * is false, the curated recommendations that have not been loaded yet.
 */
export function listModels(
  profileId: string,
  opts: { includeRecommended?: boolean; store?: KVStore | null } = {},
): ModelListing[] {
  const store = opts.store === undefined ? defaultStore() : opts.store;
  const seg: ModelListing[] = listRegistry(profileId, store).map((e) => ({
    key: e.hash,
    name: e.name,
    version: e.version,
    task: 'segmentation',
    source: entrySource(e),
    sourceLabel: MODEL_SOURCE_LABELS[entrySource(e)],
    license: e.license,
    licenseFlags: flagsFromSpdx(e.license),
    batchReady: true,
    entry: e,
  }));
  const fnd = listFoundationRegistry(profileId, store);
  const fndRows: ModelListing[] = fnd.map((e) => ({
    key: e.hash,
    name: e.name,
    version: e.version,
    task: e.task,
    source: 'foundation',
    sourceLabel: MODEL_SOURCE_LABELS.foundation,
    license: e.license.spdx ?? e.license.name,
    licenseFlags: licenseAttention(e.license).map((w) => ATTENTION_TEXT[w.kind] ?? w.kind),
    ...(e.hfRepo ? { hfRepo: e.hfRepo } : {}),
    batchReady: false,
  }));
  const rows = [...seg, ...fndRows];
  if (opts.includeRecommended === false) return rows;
  const loadedRepos = new Set(fnd.map((e) => e.hfRepo?.toLowerCase()).filter(Boolean));
  for (const r of recommendedFoundationModels()) {
    const repo = r.manifest.source?.hfRepo;
    if (repo && loadedRepos.has(repo.toLowerCase())) continue;
    rows.push({
      key: `recommended:${r.id}`,
      name: r.manifest.name,
      version: r.manifest.version,
      task: r.task,
      source: 'recommended',
      sourceLabel: MODEL_SOURCE_LABELS.recommended,
      license: r.license.spdx ?? r.license.name,
      licenseFlags: r.licenseAttention.map((w) => ATTENTION_TEXT[w.kind] ?? w.kind),
      ...(repo ? { hfRepo: repo } : {}),
      batchReady: false,
    });
  }
  return rows;
}
