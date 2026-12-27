/**
 * Per-profile model registry.
 *
 * Model bytes live in the shared, content-addressed OPFS cache
 * (`src/lib/fs/opfs.ts`) so identical files are stored once. The *registry* is a
 * per-profile index that records which models a user has adopted, along with the
 * manifest summary, tags, and the ONNX validation verdict. The index is stored
 * in localStorage under a profile-scoped key; storage is injectable for tests.
 */

import { profileScope, type KVStore } from '../workspace/profiles';
import type { InferenceSpec, ModelManifest, NormalizationSpec, TtaSpec } from '../../types';
import type { OnnxValidation, TensorInfo } from './onnx-validate';
import { assessCompatibility, type CompatStatus } from './onnx-compat';

/**
 * Where a registered model came from. `added`: added with its manifest on the
 * Models page. `viewer`: loaded in Radiology's model picker (registered
 * automatically, see ./sync). Entries written before the tag existed read as
 * `added`.
 */
export type ModelSource = 'added' | 'viewer';

export const MODEL_SOURCE_LABELS: Readonly<Record<ModelSource | 'foundation' | 'recommended', string>> = {
  added: 'Added with manifest',
  viewer: 'Loaded in Radiology',
  foundation: 'Loaded in Foundation models',
  recommended: 'Recommended, not downloaded',
};

/** How the input is prepared before the network sees it (from the manifest). */
export interface PreprocessingProfile {
  spacing: [number, number, number];
  orientation: string;
  normalization: NormalizationSpec;
  inference: InferenceSpec;
  tta?: TtaSpec;
}

/** How the network output becomes the result (from the manifest and the inference worker). */
export interface PostprocessingProfile {
  outputType: ModelManifest['output']['type'];
  labels: Record<number, string>;
  steps: string;
}

/** Summary of the browser-runtime check (./onnx-compat) at registration time. */
export interface RuntimeCheckSummary {
  wasm: CompatStatus;
  webgpu: CompatStatus;
  cpuFallbackOps: string[];
  precision: string;
  quantized: boolean;
  volumePipelineFits: boolean;
  normalisation: string;
  notes: string[];
}

/** Tensor descriptor as stored (precision name and shape). */
export type StoredTensor = Pick<TensorInfo, 'name' | 'elemTypeName' | 'shape'>;

export interface RegistryEntry {
  /** SHA-256 of the .onnx bytes — key into the OPFS model cache. */
  hash: string;
  /** Task the model performs (from the manifest's output type; missing on older entries). */
  task?: ModelManifest['output']['type'];
  /** How the model entered the registry (missing on older entries: read as `added`). */
  source?: ModelSource;
  name: string;
  version: string;
  license: string;
  modality: ModelManifest['modality'];
  addedAt: string;
  /** Provenance URL for the model (doc §4.1). */
  sourceUrl?: string;
  /** Free-text intended use + limitations (doc §4.1, feeds the model card). */
  intendedUse?: string;
  limitations?: string;
  /** ONNX structural validation summary at registration time. */
  validation: {
    ok: boolean;
    irVersion?: number;
    opsets: { domain: string; version: number }[];
    inputs: string[];
    outputs: string[];
    /** First input's declared shape + precision (doc §4.2). */
    inputShape?: (number | string)[];
    precision?: string;
    /** Distinct operator types in the graph. */
    opTypes?: string[];
    /** Every input and output tensor (missing on older entries). */
    inputTensors?: StoredTensor[];
    outputTensors?: StoredTensor[];
    producer?: string;
    nodeCount?: number;
    errorCount: number;
    warningCount: number;
  };
  /** Pre- and post-processing profile (missing on older entries). */
  preprocessing?: PreprocessingProfile;
  postprocessing?: PostprocessingProfile;
  /** Browser-runtime check (missing on older entries). */
  runtime?: RuntimeCheckSummary;
  tags?: string[];
  /**
   * The manifest as this profile added it; the model runs with this one. The
   * shared `<hash>.meta.json` next to the cached file belongs to no profile
   * (two profiles can add the same file with different manifests), so it is
   * read only for entries written before this field, and copied here then.
   */
  manifest?: ModelManifest;
  /** Earlier `name@version` ids of this file, when it was added again under another name. */
  aliases?: string[];
}

/** The id results and comparisons use for a model: `name@version`. */
export function modelId(e: { name: string; version: string }): string {
  return `${e.name}@${e.version}`;
}

/** The ids an entry has had, its current one first. */
export function entryIds(e: { name: string; version: string; aliases?: readonly string[] }): string[] {
  return [...new Set([modelId(e), ...(e.aliases ?? [])])];
}

const BASE_KEY = 'tamias.registry.v1';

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

/** All registry entries for a profile (newest first). */
export function listRegistry(profileId: string, store: KVStore | null = defaultStore()): RegistryEntry[] {
  if (!store) return [];
  try {
    const raw = store.getItem(keyFor(profileId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as RegistryEntry[]) : [];
  } catch {
    return [];
  }
}

function write(profileId: string, entries: RegistryEntry[], store: KVStore | null): void {
  store?.setItem(keyFor(profileId), JSON.stringify(entries));
}

export interface RegisterInput {
  hash: string;
  manifest: ModelManifest;
  validation: OnnxValidation;
  tags?: string[];
  sourceUrl?: string;
  intendedUse?: string;
  limitations?: string;
  /** Default `added`. A re-registration keeps the first source. */
  source?: ModelSource;
  /**
   * When it was added; now by default (a model found in browser storage keeps
   * the day it was stored). A file added again keeps the day it was first added.
   */
  addedAt?: string;
}

/** The stored summary of an ONNX check (./onnx-validate), as registry entries keep it. */
export function validationSummary(validation: OnnxValidation): RegistryEntry['validation'] {
  const tensor = (t: TensorInfo): StoredTensor => ({ name: t.name, elemTypeName: t.elemTypeName, shape: t.shape });
  return {
    ok: validation.ok,
    ...(validation.irVersion !== undefined ? { irVersion: validation.irVersion } : {}),
    opsets: validation.opsets,
    inputs: validation.inputs,
    outputs: validation.outputs,
    ...(validation.inputTensors[0]?.shape.length ? { inputShape: validation.inputTensors[0]!.shape } : {}),
    ...(validation.inputTensors[0]?.elemType ? { precision: validation.inputTensors[0]!.elemTypeName } : {}),
    ...(validation.opTypes.length ? { opTypes: validation.opTypes } : {}),
    ...(validation.nodeCount !== undefined ? { nodeCount: validation.nodeCount } : {}),
    inputTensors: validation.inputTensors.map(tensor),
    outputTensors: validation.outputTensors.map(tensor),
    ...(validation.producer ? { producer: validation.producer } : {}),
    errorCount: validation.errors.length,
    warningCount: validation.warnings.length,
  };
}

/** The stored summary of the browser-runtime check (./onnx-compat). */
function runtimeSummary(validation: OnnxValidation): RuntimeCheckSummary {
  const compat = assessCompatibility(validation);
  return {
    wasm: compat.wasm.status,
    webgpu: compat.webgpu.status,
    cpuFallbackOps: compat.webgpu.cpuFallbackOps,
    precision: compat.precision,
    quantized: compat.quantized,
    volumePipelineFits: compat.volumePipeline.fits,
    normalisation: compat.normalisation,
    notes: [
      ...new Set([...compat.wasm.notes, ...compat.webgpu.notes, ...(compat.volumePipeline.fits ? [] : [compat.volumePipeline.note])]),
    ],
  };
}

/** Pre- and post-processing profiles from a manifest (none when it is partial). */
function profilesFrom(manifest: ModelManifest): Pick<RegistryEntry, 'preprocessing' | 'postprocessing'> {
  if (!manifest.output || !manifest.normalization || !manifest.inference) return {};
  return {
    preprocessing: {
      spacing: manifest.spacing,
      orientation: manifest.orientation ?? 'native',
      normalization: manifest.normalization,
      inference: manifest.inference,
      ...(manifest.tta ? { tta: manifest.tta } : {}),
    },
    postprocessing: {
      outputType: manifest.output.type,
      labels: manifest.output.labels,
      steps:
        manifest.output.type === 'detection'
          ? `${manifest.output.decoder} box decoding on each image: top ${manifest.output.topK}, score above ${manifest.output.scoreThreshold}, boxes mapped back to image pixels`
          : manifest.output.type === 'instance-segmentation'
            ? `${manifest.output.decoder} instance decoding on each image (${manifest.output.export}): score above ${manifest.output.scoreThreshold}, ${manifest.output.nms.type} NMS, masks resized to image pixels`
            : 'argmax over output channels, then nearest-neighbour resampling to the source grid',
    },
  };
}

/**
 * Register (or update) a model for a profile. Idempotent by hash — re-registering
 * the same file refreshes its entry and moves it to the front. The new manifest
 * gives the name and version; the day it was first added, its notes and tags
 * stay unless this registration sets them, and an earlier name is kept in
 * `aliases` so comparisons recorded under it still find the model.
 */
export function registerModel(
  profileId: string,
  input: RegisterInput,
  store: KVStore | null = defaultStore()
): RegistryEntry {
  const previous = getEntry(profileId, input.hash, store);
  const { manifest, validation } = input;
  const sourceUrl = input.sourceUrl || previous?.sourceUrl;
  const intendedUse = input.intendedUse || previous?.intendedUse;
  const limitations = input.limitations || previous?.limitations;
  const tags = input.tags ?? previous?.tags;
  const aliases = previous ? entryIds(previous).filter((id) => id !== modelId(manifest)) : [];
  const entry: RegistryEntry = {
    hash: input.hash,
    ...(manifest.output ? { task: manifest.output.type } : {}),
    source: previous?.source ?? input.source ?? 'added',
    name: input.manifest.name,
    version: input.manifest.version,
    license: input.manifest.license,
    modality: input.manifest.modality,
    addedAt: previous?.addedAt ?? input.addedAt ?? new Date().toISOString(),
    ...(sourceUrl ? { sourceUrl } : {}),
    ...(intendedUse ? { intendedUse } : {}),
    ...(limitations ? { limitations } : {}),
    validation: validationSummary(validation),
    ...profilesFrom(manifest),
    runtime: runtimeSummary(validation),
    ...(tags ? { tags } : {}),
    manifest,
    ...(aliases.length ? { aliases } : {}),
  };
  const rest = listRegistry(profileId, store).filter((e) => e.hash !== input.hash);
  write(profileId, [entry, ...rest], store);
  return entry;
}

/**
 * Whether the shared cache sidecar's manifest is the one this entry was added
 * with: same name, version and modality. Until round 1 of Library every add
 * rewrote the sidecar, so for older data it can hold another profile's
 * manifest for the same file; one that does not fit is never used or kept.
 */
export function sidecarFits(entry: Pick<RegistryEntry, 'name' | 'version' | 'modality'>, manifest: ModelManifest): boolean {
  return entry.name === manifest.name && entry.version === manifest.version && entry.modality === manifest.modality;
}

/**
 * Keep `manifest` in an entry written before entries kept their manifest
 * (read once from the shared cache sidecar). An entry that has one keeps it,
 * and a manifest that does not fit the entry (`sidecarFits`) is not kept.
 */
export function backfillEntryManifest(
  profileId: string,
  hash: string,
  manifest: ModelManifest,
  store: KVStore | null = defaultStore()
): void {
  const all = listRegistry(profileId, store);
  const i = all.findIndex((e) => e.hash === hash);
  if (i < 0 || all[i]!.manifest || !sidecarFits(all[i]!, manifest)) return;
  all[i] = { ...all[i]!, manifest };
  write(profileId, all, store);
}

/** Remove a model from a profile's registry (does not evict shared cache bytes). */
export function removeModel(profileId: string, hash: string, store: KVStore | null = defaultStore()): void {
  write(
    profileId,
    listRegistry(profileId, store).filter((e) => e.hash !== hash),
    store
  );
}

export function getEntry(
  profileId: string,
  hash: string,
  store: KVStore | null = defaultStore()
): RegistryEntry | null {
  return listRegistry(profileId, store).find((e) => e.hash === hash) ?? null;
}

/** The source of an entry, reading untagged (older) entries as `added`. */
export function entrySource(e: RegistryEntry): ModelSource {
  return e.source ?? 'added';
}
