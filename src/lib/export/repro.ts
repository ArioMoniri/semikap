import type { Bytes, EnsembleAggregation, ModelManifest, RunResult } from '../../types';
import { sha256Hex } from '../fs/opfs';
import { asBytes } from '../../types';
import { ensembleDigestInput, ensembleRunName } from '../inference/manifest';

/**
 * Reproducibility bundle: a single JSON document that captures everything
 * needed to re-run the same inference identically months later.
 *
 * Captures:
 *  - input file name + SHA-256 (we don't include the bytes; that's PHI)
 *  - model manifest + ONNX SHA-256; for an ensemble, the run identity (the
 *    members' digest, with the TTA marker when mirror TTA ran), whether TTA
 *    ran and every member's SHA-256
 *  - inference parameters (resolved spacing, patch, overlap, blend, provider)
 *  - per-label voxel counts and resulting volumes (mL), and how many voxels
 *    of the image had no value (NaN) and were filled as background
 *  - timing
 *  - app version + build commit (from Vite define)
 *
 * Written to local disk via the same FSA save flow as the mask.
 */

export interface ReproInput {
  /** Original file name as the user picked it. */
  fileName: string;
  /** SHA-256 of the input bytes; computed from the volume's source bytes. */
  fileSha256: string;
}

export interface ReproModel {
  manifest: ModelManifest;
  /**
   * One network: its file's SHA-256. An ensemble: its run identity, the SHA-256 of the
   * members' digests with '\ntta=mirror' when TTA ran (src/lib/inference/manifest.ts
   * ensembleDigestInput), so fold 0 alone never shares it.
   */
  sha256: string;
  /** Ensembles: the name the run is recorded under (with " (+mirror TTA)" when TTA ran). */
  name?: string;
  /** Ensembles: how the run combined its members, and every member as it ran. */
  ensemble?: {
    aggregation: EnsembleAggregation;
    /** Whether mirror test-time augmentation ran: a re-run applies it only when true. */
    tta: boolean;
    members: { id: string; sha256: string }[];
  };
}

export interface ReproRun {
  /** Resolved provider (webgpu | webnn | wasm). */
  provider: string;
  /** Providers that were attempted in order. */
  attempted: string[];
  /** Wall-clock time in ms. */
  elapsedMs: number;
  /** ISO timestamp the run started. */
  startedAt: string;
}

export interface ReproResult {
  /** Per-label voxel counts. */
  labelCounts: Record<number, number>;
  /** Per-label volume in mL (cm³). */
  labelVolumesMl: Record<number, number>;
  /** Voxel grid the result lives on. */
  dims: [number, number, number];
  spacing: [number, number, number];
  /** Voxels of the image that had no value (NaN) and were filled as background (#218); absent when none. */
  noValueVoxels?: number;
}

export interface ReproducibilityBundle {
  schema: 'tamias.repro.v1';
  app: {
    name: 'TAMIAS';
    version: string;
  };
  generatedAt: string;
  input: ReproInput;
  model: ReproModel;
  run: ReproRun;
  result: ReproResult;
}

export interface BuildBundleParams {
  inputFileName: string;
  inputBytes: Bytes;
  modelManifest: ModelManifest;
  modelBytes: Bytes;
  result: RunResult;
  provider: string;
  attempted: string[];
  startedAt: string;
  appVersion: string;
  /** Ensembles: every member's ONNX bytes, in manifest order. */
  members?: Bytes[];
  /** Ensembles: whether mirror TTA ran (default: as the manifest says). */
  tta?: boolean;
}

/** The model section: one network's hash, or an ensemble's run identity, TTA and members (each checked against its manifest). */
async function reproModel(p: BuildBundleParams): Promise<ReproModel> {
  const spec = p.modelManifest.ensemble;
  if (!spec) return { manifest: p.modelManifest, sha256: await sha256Hex(p.modelBytes) };
  const files = p.members ?? [];
  if (files.length !== spec.members.length) throw new Error(`The ensemble needs ${spec.members.length} member models, got ${files.length}.`);
  const hashes = await Promise.all(files.map((b) => sha256Hex(b)));
  hashes.forEach((h, i) => {
    if (h !== spec.members[i]!.sha256.toLowerCase()) throw new Error(`Ensemble member ${i + 1} does not match the SHA-256 in its manifest.`);
  });
  const tta = p.tta ?? spec.tta === 'mirror';
  const digest = await sha256Hex(asBytes(new TextEncoder().encode(ensembleDigestInput(spec, tta))));
  return {
    manifest: p.modelManifest,
    sha256: digest,
    name: ensembleRunName(p.modelManifest, tta),
    ensemble: { aggregation: spec.aggregation, tta, members: spec.members.map((m, i) => ({ id: m.id, sha256: hashes[i]! })) },
  };
}

export async function buildReproducibilityBundle(
  p: BuildBundleParams
): Promise<ReproducibilityBundle> {
  const [inputHash, model] = await Promise.all([sha256Hex(p.inputBytes), reproModel(p)]);
  const voxelMl = p.result.spacing[0] * p.result.spacing[1] * p.result.spacing[2] / 1000;
  const labelVolumesMl: Record<number, number> = {};
  for (const [k, count] of Object.entries(p.result.labelCounts)) {
    labelVolumesMl[Number(k)] = count * voxelMl;
  }
  return {
    schema: 'tamias.repro.v1',
    app: { name: 'TAMIAS', version: p.appVersion },
    generatedAt: new Date().toISOString(),
    input: { fileName: p.inputFileName, fileSha256: inputHash },
    model,
    run: {
      provider: p.provider,
      attempted: p.attempted,
      elapsedMs: p.result.elapsedMs,
      startedAt: p.startedAt,
    },
    result: {
      labelCounts: p.result.labelCounts,
      labelVolumesMl,
      dims: p.result.dims,
      spacing: p.result.spacing,
      ...(p.result.noValueVoxels ? { noValueVoxels: p.result.noValueVoxels } : {}),
    },
  };
}

export function bundleToBytes(bundle: ReproducibilityBundle): Bytes {
  return asBytes(new TextEncoder().encode(JSON.stringify(bundle, null, 2)));
}
