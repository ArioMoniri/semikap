/**
 * Two models over many images, one volume at a time (the Batch tool and New
 * comparison › Run on images): each image is decoded once, both models run
 * on it, and where a reference mask with the same file name is given both are
 * scored against it. A small 2D slice where they disagree most is kept per
 * case; full masks are freed as soon as the case is done. Nothing is uploaded.
 */

import * as Comlink from 'comlink';
import { loadCachedModel } from '../fs/opfs';
import { backfillEntryManifest, getEntry, sidecarFits } from '../registry/registry';
import { readNiftiVolume, type VolumeVoxels } from '../datasets/nifti-volume';
import { readNiftiMask } from '../datasets/nifti-mask';
import type { BatchCase } from './batch';
import { runBatch, type BatchCaseOutcome, type BatchProgress } from './batch-runner';
import { diffVolume, maxDisagreementSlice, type DiffSlice } from '../metrics/mask-diff';
import { scoreSegmentation } from '../metrics/score';
import { appendRecords } from './store';
import type { BenchmarkRecord } from './types';
import { newImportId } from './import-records';
import type { InferenceApi, InferenceProgressEvent } from '../../workers/inference.worker';
import type { BackendInfo, Bytes, ModelManifest } from '../../types';
import type { ModelLoad } from '../registry/library-actions';
import type { ModelRecord } from '../state/store';
import { logReadFailure, logRun, type RuntimeTimings } from './runtime-log';
import { count } from '../ui/format';
import { watchWorker } from '../diagnostics/crash-log';
import { useBenchmarkStore } from '../state/benchmarkStore';

interface LoadedModel {
  hash: string;
  name: string;
  version: string;
  bytes: Bytes;
  manifest: ModelManifest;
}

function uniqueForeground(mask: Uint8Array, cap = 64): number[] {
  const set = new Set<number>();
  for (let i = 0; i < mask.length; i++) {
    const v = mask[i]!;
    if (v !== 0) {
      set.add(v);
      if (set.size >= cap) break;
    }
  }
  return [...set].sort((a, b) => a - b);
}

/** Run one inference on an already-decoded volume; returns the mask + grid. Every run, failed or not, goes to the runtime log. */
async function infer(
  api: InferenceApi,
  voxels: VolumeVoxels,
  dims: [number, number, number],
  spacing: [number, number, number],
  origin: [number, number, number],
  model: LoadedModel,
  log: { profileId: string; backend: BackendInfo | null; readMs: number },
): Promise<{ mask: Uint8Array; dims: [number, number, number]; spacing: [number, number, number]; elapsedMs: number; provider: string; timings: RuntimeTimings }> {
  const noop = Comlink.proxy((_e: InferenceProgressEvent) => {});
  const at = new Date().toISOString();
  const t0 = performance.now();
  const ref = { name: model.name, version: model.version, sha256: model.hash };
  const voxelCount = dims[0] * dims[1] * dims[2];
  try {
    const res = await api.run(
      { voxels, dims, spacing, origin, modelBytes: model.bytes, manifest: model.manifest },
      noop,
    );
    // The image was decoded once for both models; its read time is counted for each run.
    const timings: RuntimeTimings = { readMs: log.readMs, ...res.timings, totalMs: log.readMs + performance.now() - t0 };
    void logRun(log.profileId, log.backend, { at, model: ref, ok: true, provider: res.provider, attempted: res.attempted, timings, voxels: voxelCount });
    return { mask: res.mask, dims: res.dims, spacing: res.spacing, elapsedMs: res.elapsedMs, provider: res.provider, timings };
  } catch (e) {
    void logRun(log.profileId, log.backend, {
      at,
      model: ref,
      ok: false,
      error: (e as Error).message,
      provider: model.manifest.preferredEP ?? 'auto',
      timings: { readMs: log.readMs, totalMs: log.readMs + performance.now() - t0 },
      voxels: voxelCount,
    });
    throw e;
  }
}

/**
 * A batch record's id: the model with its version (two versions of one model
 * stay apart), the case, the execution provider and the run.
 */
export function batchRecordId(model: { name: string; version: string }, caseId: string, provider: string, runId: string): string {
  return `batch:${model.name}@${model.version}:${caseId}:${provider}:${runId}`;
}

/** A registry model, as the run needs it. */
export interface PairModel {
  hash: string;
}

export interface ModelPairRun {
  profileId: string;
  backend: BackendInfo | null;
  images: readonly File[];
  masks: readonly File[];
  /** Images paired with masks by file name (lib/benchmark/batch.ts pairImagesAndMasks). */
  cases: readonly BatchCase[];
  modelA: PairModel;
  modelB: PairModel;
  /** Surface distances (HD95, ASSD): slower across a batch. */
  surface: boolean;
  onProgress?(p: BatchProgress): void;
  shouldCancel?(): boolean;
  /**
   * The Library's loader (loadTaskModel): the model file and the manifest this
   * profile added it with, the example model from the app, or why it cannot
   * run (missing, or its settings need confirming). Without it, the cache.
   */
  loadModel?(hash: string): Promise<ModelLoad<ModelRecord>>;
}

export interface ModelPairResult {
  outcomes: BatchCaseOutcome[];
  /** Per case, the slice where the two models disagree most. */
  previews: Record<string, DiffSlice>;
  /** One record per model on each case with a reference mask. */
  records: BenchmarkRecord[];
}

/**
 * The manifest a model runs with in this profile: its Library entry's, or
 * the cache sidecar when it fits the entry (kept on the entry from then on).
 * Otherwise the sidecar may be another profile's settings, so the run stops.
 */
function profileManifest(profileId: string, hash: string, sidecar: ModelManifest): ModelManifest {
  const entry = getEntry(profileId, hash);
  if (entry?.manifest) return entry.manifest;
  if (entry && sidecarFits(entry, sidecar)) {
    backfillEntryManifest(profileId, hash, sidecar);
    return sidecar;
  }
  const name = entry ? `${entry.name} ${entry.version}` : 'A selected model';
  throw new Error(`${name}: this model’s settings need to be confirmed for this profile. In Library, add it again with its manifest.`);
}

/**
 * One model of the pair, ready to run: through the Library's loader when given
 * (loaded, missing or confirm), else from the cache with the profile's manifest.
 */
async function pairModel(
  profileId: string,
  hash: string,
  load: ModelPairRun['loadModel']
): Promise<LoadedModel> {
  const named = () => {
    const e = getEntry(profileId, hash);
    return e ? `${e.name} ${e.version}` : 'A selected model';
  };
  let bytes: Bytes;
  let manifest: ModelManifest;
  if (load) {
    const r = await load(hash);
    if (r.kind === 'missing') throw new Error(`${named()}: the model file is not in this browser. Add it again in Library.`);
    if (r.kind === 'confirm') {
      throw new Error(`${named()}: this model’s settings need to be confirmed for this profile. Open it in Library and confirm them.`);
    }
    bytes = r.model.bytes;
    manifest = r.model.manifest;
  } else {
    const cached = await loadCachedModel(hash);
    if (!cached) throw new Error(`${named()}: the model file is not in this browser. Add it again in Library.`);
    // The manifest this profile added it with; for an older entry, the shared
    // sidecar only when it is this entry's model.
    bytes = cached.bytes;
    manifest = profileManifest(profileId, hash, cached.meta.manifest);
  }
  return { hash, name: manifest.name, version: manifest.version, bytes, manifest: manifest as LoadedModel['manifest'] };
}

/** Run both models over the cases. Records are returned, not stored (see saveRecords). */
export async function runModelPair(opts: ModelPairRun): Promise<ModelPairResult> {
  const { profileId, backend, surface, modelA: modelAEntry, modelB: modelBEntry } = opts;
  const imageByName = new Map(opts.images.map((f) => [f.name, f]));
  const maskByName = new Map(opts.masks.map((f) => [f.name, f]));
  const newPreviews: Record<string, DiffSlice> = {};

  const worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
  const api = Comlink.wrap<InferenceApi>(worker);
  const collected: BenchmarkRecord[] = [];
  // This run, in every record id: two runs of the same pair never share one.
  const runId = newImportId();

  try {
    const mA = await pairModel(profileId, modelAEntry.hash, opts.loadModel);
    const mB = await pairModel(profileId, modelBEntry.hash, opts.loadModel);

    const runOne = async (bc: BatchCase) => {
      const imgFile = imageByName.get(bc.imageName);
      if (!imgFile) throw new Error(`image file "${bc.imageName}" missing`);
      const tRead = performance.now();
      let vol: Awaited<ReturnType<typeof readNiftiVolume>>;
      try {
        vol = await readNiftiVolume(new Uint8Array(await imgFile.arrayBuffer()), bc.imageName);
      } catch (e) {
        // A case whose image cannot be read is a failed run of both models.
        const refs = [mA, mB].map((m) => ({ name: m.name, version: m.version, sha256: m.hash }));
        void logReadFailure(profileId, backend, refs, e, performance.now() - tRead);
        throw e;
      }
      const log = { profileId, backend, readMs: performance.now() - tRead };

      const rA = await infer(api, vol.voxels, vol.dims, vol.spacing, vol.origin, mA, log);
      const rB = await infer(api, vol.voxels, vol.dims, vol.spacing, vol.origin, mB, log);

      // Model-vs-model difference on the shared source grid.
      const d = diffVolume(rA.mask, rB.mask);
      const slice = maxDisagreementSlice(d.diff, rA.dims);
      newPreviews[bc.caseId] = slice;

      const recs: BenchmarkRecord[] = [];
      let scored = false;
      if (bc.referenceName) {
        const refFile = maskByName.get(bc.referenceName);
        if (refFile) {
          const ref = await readNiftiMask(new Uint8Array(await refFile.arrayBuffer()), bc.referenceName);
          const labels = [...new Set([...uniqueForeground(ref.mask), ...uniqueForeground(rA.mask), ...uniqueForeground(rB.mask)])].sort((x, y) => x - y);
          for (const [res, model] of [[rA, mA], [rB, mB]] as const) {
            const m = scoreSegmentation({
              refMask: ref.mask,
              refGrid: { dims: ref.dims, spacing: ref.spacing },
              predMask: res.mask,
              predGrid: { dims: res.dims, spacing: res.spacing },
              labels,
              options: { surface },
            });
            recs.push({
              schema: 'tamias.benchmark.v1',
              id: batchRecordId(model, bc.caseId, res.provider, runId),
              profileId,
              datasetName: `batch (${count(opts.images.length, 'image')})`,
              task: 'segmentation',
              model: { name: model.name, version: model.version, sha256: model.hash },
              case: { caseId: bc.caseId, imageName: bc.imageName, referenceName: bc.referenceName },
              runtime: {
                provider: res.provider,
                inferMs: res.timings.inferMs ?? res.elapsedMs,
                totalMs: res.timings.totalMs,
                ...(res.timings.readMs !== undefined ? { readMs: res.timings.readMs } : {}),
                ...(res.timings.loadMs !== undefined ? { loadMs: res.timings.loadMs } : {}),
                ...(res.timings.preprocessMs !== undefined ? { preprocessMs: res.timings.preprocessMs } : {}),
                ...(res.timings.postprocessMs !== undefined ? { postprocessMs: res.timings.postprocessMs } : {}),
              },
              segmentation: m.perLabel,
              env: { provider: res.provider, appVersion: __APP_VERSION__ },
              importId: runId,
              createdAt: new Date().toISOString(),
              appVersion: __APP_VERSION__,
            });
          }
          scored = true;
        }
      }
      collected.push(...recs);
      return {
        records: recs,
        diff: { both: d.both, aOnly: d.aOnly, bOnly: d.bOnly, agreeFraction: d.agreeFraction },
        scored,
      };
    };

    const outcomes = await runBatch(opts.cases, runOne, {
      onProgress: opts.onProgress,
      shouldCancel: opts.shouldCancel,
    });
    return { outcomes, previews: newPreviews, records: collected };
  } finally {
    worker.terminate();
  }
}

/** Store records for the profile and add them to the screen's list (ids are unique per run). */
export async function saveRecords(profileId: string, records: readonly BenchmarkRecord[]): Promise<void> {
  if (records.length === 0) return;
  await appendRecords(profileId, records);
  const byId = new Map(useBenchmarkStore.getState().records.map((r) => [r.id, r]));
  for (const r of records) byId.set(r.id, r);
  useBenchmarkStore.getState().setRecords([...byId.values()]);
}
