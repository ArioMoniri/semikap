/**
 * Two models over many images, one volume at a time (the Batch tool and New
 * comparison › Run on images): each image is decoded once, both models run
 * on it, and where a reference mask with the same file name is given both are
 * scored against it. A small 2D slice where they disagree most is kept per
 * case; full masks are freed as soon as the case is done. Nothing is uploaded.
 *
 * Each model is given what Review › Run gives it for the same file
 * (src/components/InferencePanel.tsx, tests/batch-review-parity.test.ts):
 * the file read by the viewer's reader (`readNifti`: scale applied, sform,
 * else qform, else pixdim), `modelInput` for the manifest's `orientation`,
 * then the inference worker (spacing, normalisation, window and padding from
 * the manifest). Its labels are put back on the image's own grid, the exact
 * inverse permutation and flip, before they are compared and scored (#167).
 *
 * Under the active label list, a model of two or more labels runs with the
 * mapping saved for it in Review, read by label name as Review reads it
 * (lib/labels/mapping.ts), and is scored as the list's labels (#170). A saved
 * mapping that is out of date stops the run before any case, as Review asks
 * again before it runs; with none saved its labels are matched to the list by
 * name, as Score cases matches them, and the run says so.
 *
 * The reference mask is read through its own affine, as Score cases reads a
 * mask file, and put on the image's grid when it is the same lattice stored in
 * another voxel order. A mask on another grid is not scored. Each model is
 * scored on the reference's labels and its own (`scoringPair`), never on
 * labels only the other model gives.
 */

import * as Comlink from 'comlink';
import { loadCachedModel } from '../fs/opfs';
import { backfillEntryManifest, getEntry, sidecarFits } from '../registry/registry';
import { readNifti, readVolumeFile, type ScalarVolume } from '../ohif/volume-readers';
import { affineSpacing, axisCodes, modelInput, reorientVolume, type ModelInput } from '../inference/orientation';
import type { Affine, Vec3 } from '../ohif/geometry';
import {
  applyMapping,
  draftMapping,
  loadMapping,
  mappingApplies,
  modelLabelName,
  unusedModelLabels,
  type MappingRow,
} from '../labels/mapping';
import { orderedLabels, type LabelList } from '../labels/lists';
import type { LabelSchema } from '../labels/schema';
import { alignToLabelSchema, type LabelNames } from './label-names';
import { labelListStamp } from '../labels/stamp';
import type { BatchCase } from './batch';
import { runBatch, type BatchCaseOutcome, type BatchProgress } from './batch-runner';
import { diffVolume, maxDisagreementSlice, type DiffSlice } from '../metrics/mask-diff';
import { scoreSegmentation } from '../metrics/score';
import { appendRecords } from './store';
import type { BenchmarkRecord, BenchmarkLabelMapping } from './types';
import { newImportId } from './import-records';
import type { InferenceApi, InferenceProgressEvent } from '../../workers/inference.worker';
import type { BackendInfo, Bytes, ModelManifest } from '../../types';
import type { ModelLoad } from '../registry/library-actions';
import type { ModelRecord } from '../state/store';
import { logReadFailure, logRun, type RuntimeTimings } from './runtime-log';
import { noValueWarning } from '../inference/non-finite';
import { count } from '../ui/format';
import { watchWorker } from '../diagnostics/crash-log';
import { useBenchmarkStore } from '../state/benchmarkStore';
import { modelRunIdentity, modelRunInputs, type RunIdentity } from '../inference/run-inputs';
import { reusingRuns } from '../inference/worker-runs';
import { maxOf } from '../stats/extent';
import { keepCaseMasks } from './case-masks';

/** A Library model loaded for a batch run (here and the catalogue's, lib/catalogue/batch.ts). */
export interface LoadedModel {
  hash: string;
  name: string;
  version: string;
  bytes: Bytes;
  manifest: ModelManifest;
  /** Ensembles: the members, in manifest order. */
  members?: Bytes[];
  /** The identity its records and runtime log name (an ensemble: its run identity). */
  ref: RunIdentity;
  /** The saved label mapping the run applies, or null. */
  mapping: BatchMapping | null;
  /** What the records say about it: absent when none was applied. */
  mappingRecord?: BenchmarkLabelMapping;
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

/**
 * Labels stored on `from`'s grid, put on the image's own grid when it is the
 * same lattice in another voxel order (axes swapped and flipped, nothing
 * resampled); otherwise `offGrid` is thrown.
 */
function onImageGrid(
  mask: Uint8Array,
  from: Pick<ModelInput, 'dims' | 'affineRas'>,
  image: Pick<ScalarVolume, 'dims' | 'affineRas'>,
  offGrid: string
): Uint8Array {
  const n = image.dims[0] * image.dims[1] * image.dims[2];
  if (mask.length !== n || from.dims[0] * from.dims[1] * from.dims[2] !== n) throw new Error(offGrid);
  const scale = Math.max(maxOf(image.affineRas.slice(0, 3).flat().map(Math.abs)), 1);
  const same = (a: Affine, b: Affine, tol: number) => a.every((row, r) => row.every((v, c) => Math.abs(v - b[r]![c]!) <= tol * scale));
  if (from.dims.every((d, i) => d === image.dims[i]) && same(from.affineRas, image.affineRas, 1e-6)) return mask;
  const back = reorientVolume({ voxels: mask, dims: from.dims, affineRas: from.affineRas }, axisCodes(image.affineRas), (len) => new Uint8Array(len));
  if (!back.dims.every((d, i) => d === image.dims[i]) || !same(back.affineRas, image.affineRas, 1e-4)) throw new Error(offGrid);
  return back.voxels as Uint8Array;
}

/** A batch reference that does not lie on its image (the case is not scored). */
const REFERENCE_OFF_GRID =
  'The reference mask does not lie on the image’s grid (another size, spacing or position), so this case was not scored. Save it on the image’s grid and run again.';

/**
 * A reference mask file read as Score cases reads one (BenchmarkWorkspace
 * onImportReferenceFile: through its affine, values rounded to labels), on
 * the image's own grid. Catalogue runs read imported prediction masks this
 * way too, with their own off-grid message.
 */
export async function referenceOnImageGrid(
  name: string,
  bytes: Uint8Array,
  image: Pick<ScalarVolume, 'dims' | 'affineRas'>,
  offGrid = REFERENCE_OFF_GRID
): Promise<Uint8Array> {
  const src = await readVolumeFile(name, bytes);
  const labels = new Uint8Array(src.voxels.length);
  for (let i = 0; i < labels.length; i++) labels[i] = Math.min(255, Math.max(0, Math.round(src.voxels[i] as number)));
  return onImageGrid(labels, src, image, offGrid);
}

/**
 * The prediction and reference as they are scored, and the labels scored:
 * under a label list both are brought onto its values by name (an unnamed
 * mask by value), else values are compared as they are. The labels are those
 * of these two masks only. Score cases and the batch both score this way.
 */
export function scoringPair(
  pred: { mask: Uint8Array; names?: LabelNames },
  ref: { mask: Uint8Array; names?: LabelNames },
  schema: LabelSchema | null
): { pred: { mask: Uint8Array; names?: LabelNames }; ref: { mask: Uint8Array; names?: LabelNames }; labels: number[] } {
  let p = pred;
  let r = ref;
  if (schema) {
    const [ap, ar] = alignToLabelSchema([p, r].map((m) => ({ mask: m.mask, ...(m.names ? { names: m.names } : {}) })), schema);
    p = { mask: ap!.mask, names: ap!.names };
    r = { mask: ar!.mask, names: ar!.names };
  }
  const labels = [...new Set([...uniqueForeground(r.mask), ...uniqueForeground(p.mask)])].sort((x, y) => x - y);
  return { pred: p, ref: r, labels };
}

/** The mapping a batch run applies to a model: the rows saved for it under the list, and the list. */
export interface BatchMapping {
  rows: MappingRow[];
  list: LabelList;
}

/**
 * One model on one image as Review › Run feeds it (see the file comment): the
 * labels come back on the image's own grid, under the mapping when one is given.
 */
async function runOnImage(
  run: (inputs: Parameters<InferenceApi['run']>[0]) => ReturnType<InferenceApi['run']>,
  image: ScalarVolume,
  model: Pick<LoadedModel, 'bytes' | 'manifest' | 'members' | 'hash'>,
  mapping: BatchMapping | null
): Promise<{ mask: Uint8Array; dims: Vec3; spacing: Vec3; result: Awaited<ReturnType<InferenceApi['run']>> }> {
  const asked = model.manifest.orientation ?? 'native';
  // Already in the voxel order asked for: the same input without a copy.
  const input = modelInput(image, asked !== 'native' && axisCodes(image.affineRas) === asked ? 'native' : asked);
  const result = await run({ voxels: input.voxels, dims: input.dims, spacing: input.spacing, origin: input.origin, ...modelRunInputs(model) });
  const onImage = onImageGrid(result.mask, input, image, 'The model’s result could not be put back on the image grid.');
  const mask = mapping ? applyMapping(onImage, mapping.rows, mapping.list, model.manifest.output.labels).labels : onImage;
  return { mask, dims: [image.dims[0], image.dims[1], image.dims[2]], spacing: affineSpacing(image.affineRas), result };
}

/**
 * Run one inference on an already-decoded image; returns the mask on the image's grid. Every run, failed or not,
 * goes to the runtime log, except one stopped by `log.signal` (a cancelled run is not a failed one, and is not logged).
 */
export async function inferOnImage(
  api: Pick<InferenceApi, 'run'>,
  image: ScalarVolume,
  model: LoadedModel,
  log: { profileId: string; backend: BackendInfo | null; readMs: number; signal?: AbortSignal },
): Promise<{ mask: Uint8Array; dims: [number, number, number]; spacing: [number, number, number]; elapsedMs: number; provider: string; timings: RuntimeTimings; noValueVoxels?: number }> {
  const noop = Comlink.proxy((_e: InferenceProgressEvent) => {});
  const at = new Date().toISOString();
  const t0 = performance.now();
  const ref = model.ref;
  const voxelCount = image.dims[0] * image.dims[1] * image.dims[2];
  try {
    const { mask, dims, spacing, result: res } = await runOnImage((inputs) => api.run(inputs, noop), image, model, model.mapping);
    // The image was decoded once for both models; its read time is counted for each run.
    const timings: RuntimeTimings = { readMs: log.readMs, ...res.timings, totalMs: log.readMs + performance.now() - t0 };
    if (log.signal?.aborted) throw new DOMException('Cancelled.', 'AbortError');
    void logRun(log.profileId, log.backend, { at, model: ref, ok: true, provider: res.provider, attempted: res.attempted, timings, voxels: voxelCount });
    return { mask, dims, spacing, elapsedMs: res.elapsedMs, provider: res.provider, timings, ...(res.noValueVoxels ? { noValueVoxels: res.noValueVoxels } : {}) };
  } catch (e) {
    if (log.signal?.aborted || (e instanceof DOMException && e.name === 'AbortError')) throw e;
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

/** What a batch record keeps of a run's times. */
export function recordRuntime(res: { provider: string; elapsedMs: number; timings: RuntimeTimings }): BenchmarkRecord['runtime'] {
  return {
    provider: res.provider,
    inferMs: res.timings.inferMs ?? res.elapsedMs,
    totalMs: res.timings.totalMs,
    ...(res.timings.readMs !== undefined ? { readMs: res.timings.readMs } : {}),
    ...(res.timings.loadMs !== undefined ? { loadMs: res.timings.loadMs } : {}),
    ...(res.timings.preprocessMs !== undefined ? { preprocessMs: res.timings.preprocessMs } : {}),
    ...(res.timings.postprocessMs !== undefined ? { postprocessMs: res.timings.postprocessMs } : {}),
  };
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
  /**
   * The active label list (Library › Label lists), or null. Under it, a model
   * of two or more labels runs with the mapping saved for it in Review.
   */
  labelList?: LabelList | null;
}

export interface ModelPairResult {
  outcomes: BatchCaseOutcome[];
  /** Per case, the slice where the two models disagree most. */
  previews: Record<string, DiffSlice>;
  /** One record per model on each case with a reference mask. */
  records: BenchmarkRecord[];
  /** One plain sentence per model about its label mapping under the list, when there is something to say. */
  notes: string[];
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
export async function loadBatchModel(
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
  let members: Bytes[] | undefined;
  if (load) {
    const r = await load(hash);
    if (r.kind === 'missing') throw new Error(`${named()}: the model file is not in this browser. Add it again in Library.`);
    if (r.kind === 'confirm') {
      throw new Error(`${named()}: this model’s settings need to be confirmed for this profile. Open it in Library and confirm them.`);
    }
    bytes = r.model.bytes;
    manifest = r.model.manifest;
    members = r.model.members;
  } else {
    const cached = await loadCachedModel(hash);
    if (!cached) throw new Error(`${named()}: the model file is not in this browser. Add it again in Library.`);
    // The manifest this profile added it with; for an older entry, the shared
    // sidecar only when it is this entry's model.
    bytes = cached.bytes;
    manifest = profileManifest(profileId, hash, cached.meta.manifest);
  }
  const runnable = { hash, bytes, manifest, ...(members ? { members } : {}) };
  const ref = manifest.ensemble ? await modelRunIdentity(runnable) : { name: manifest.name, version: manifest.version, sha256: hash };
  return { hash, name: manifest.name, version: manifest.version, bytes, ...(members ? { members } : {}), ref, manifest: manifest as LoadedModel['manifest'], mapping: null };
}

/** What a record keeps of a mapping: the list's name and label names only. */
function mappingRecord(mapping: BatchMapping, modelLabels: Readonly<Record<number, string>>): BenchmarkLabelMapping {
  const byLabel = new Map(mapping.rows.map((r) => [r.to, r.from]));
  return {
    list: mapping.list.schema.name,
    rows: orderedLabels(mapping.list).map((l) => ({ label: l.name, from: (byLabel.get(l.value) ?? []).map((v) => modelLabelName(modelLabels, v)), value: l.value })),
    leftOut: unusedModelLabels(modelLabels, mapping.rows).map((l) => modelLabelName(modelLabels, l.value)),
  };
}

/**
 * The saved mapping a model's output is scored under with the active list, as
 * Review › Run would use it: the saved one when it is current; none (with a
 * note) when nothing is saved or the mapping does not apply; a stop, in one
 * sentence, when the saved one is out of date (Review asks again then).
 */
export async function savedMapping(
  profileId: string,
  model: { hash: string; manifest: Pick<ModelManifest, 'name' | 'version' | 'output'> },
  list: LabelList | null
): Promise<{ mapping: BatchMapping; record: BenchmarkLabelMapping } | { mapping: null; note: string | null }> {
  // No list in use: labels are matched by value, as before lists existed.
  if (!list) return { mapping: null, note: null };
  const labels = model.manifest.output.labels;
  if (!mappingApplies(labels, list)) return { mapping: null, note: null };
  const draft = draftMapping(labels, list, await loadMapping(profileId, model.hash, list.id));
  const named = `${model.manifest.name} ${model.manifest.version}`;
  if (!draft.saved) {
    return { mapping: null, note: `${named} has no saved label mapping for ${list.schema.name}, so its labels are matched to the list by name. Match them in Review › Run.` };
  }
  if (draft.stale) {
    throw new Error(`${named}: the label mapping saved for ${list.schema.name} is out of date, so it was not used. Check it in Review › Run, then try again.`);
  }
  const mapping = { rows: draft.rows.map((r) => ({ to: r.to, from: [...r.from] })), list };
  return { mapping, record: mappingRecord(mapping, labels) };
}

/**
 * One line for a run's setup on the mapping a model runs with under the list,
 * or null when there is nothing to say (no list, or a one-label model).
 */
export async function mappingNote(
  profileId: string,
  model: { hash: string; manifest: Pick<ModelManifest, 'name' | 'version' | 'output'> },
  list: LabelList | null
): Promise<{ tone: 'note' | 'warning'; text: string } | null> {
  try {
    const saved = await savedMapping(profileId, model, list);
    if (saved.mapping) return { tone: 'note', text: `${model.manifest.name} ${model.manifest.version} runs with the label mapping saved for ${saved.mapping.list.schema.name}.` };
    return saved.note ? { tone: 'note', text: saved.note } : null;
  } catch (e) {
    return { tone: 'warning', text: (e as Error).message };
  }
}

/** The list's labels by value, as a mapped result is named. */
const listNames = (list: LabelList): Record<number, string> => Object.fromEntries(list.schema.labels.map((l) => [l.value, l.name]));

/**
 * Score cases: the model's latest result (Review keeps it in the model's own
 * values) as it is scored under the list. Under the mapping saved for the
 * model and list it is the list's labels, with their names and what the record
 * keeps of the mapping; otherwise the model's own labels and names, with the
 * note the batch shows when nothing is saved. Stops, in one sentence, when the
 * saved mapping is out of date.
 */
export async function scoringPrediction(
  profileId: string,
  model: { hash: string; manifest: Pick<ModelManifest, 'name' | 'version' | 'output'> },
  list: LabelList | null,
  mask: Uint8Array
): Promise<{ mask: Uint8Array; names: Record<number, string>; record: BenchmarkLabelMapping | null; note: string | null }> {
  const saved = await savedMapping(profileId, model, list);
  if (!saved.mapping) return { mask, names: { ...model.manifest.output.labels }, record: null, note: saved.note };
  const mapped = applyMapping(mask, saved.mapping.rows, saved.mapping.list, model.manifest.output.labels);
  return { mask: mapped.labels, names: listNames(saved.mapping.list), record: saved.record, note: null };
}

async function withSavedMapping(profileId: string, model: LoadedModel, list: LabelList | null): Promise<{ model: LoadedModel; note: string | null }> {
  const saved = await savedMapping(profileId, model, list);
  if (!saved.mapping) return { model, note: saved.note };
  return { model: { ...model, mapping: saved.mapping, mappingRecord: saved.record }, note: null };
}

/** Run both models over the cases. Records are returned, not stored (see saveRecords). */
export async function runModelPair(opts: ModelPairRun): Promise<ModelPairResult> {
  const { profileId, backend, surface, modelA: modelAEntry, modelB: modelBEntry } = opts;
  const imageByName = new Map(opts.images.map((f) => [f.name, f]));
  const maskByName = new Map(opts.masks.map((f) => [f.name, f]));
  const newPreviews: Record<string, DiffSlice> = {};

  const worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
  // The two models take turns on every case: each keeps its session for the next case (#162).
  const api = reusingRuns(Comlink.wrap<InferenceApi>(worker), 2);
  const collected: BenchmarkRecord[] = [];
  // This run, in every record id: two runs of the same pair never share one.
  const runId = newImportId();

  try {
    // Both models and their mappings are checked before any case runs.
    const list = opts.labelList ?? null;
    const a = await withSavedMapping(profileId, await loadBatchModel(profileId, modelAEntry.hash, opts.loadModel), list);
    const b = await withSavedMapping(profileId, await loadBatchModel(profileId, modelBEntry.hash, opts.loadModel), list);
    const mA = a.model;
    const mB = b.model;
    const notes = [a.note, b.note].filter((n): n is string => !!n);

    const runOne = async (bc: BatchCase) => {
      const imgFile = imageByName.get(bc.imageName);
      if (!imgFile) throw new Error(`image file "${bc.imageName}" missing`);
      const tRead = performance.now();
      let vol: ScalarVolume;
      try {
        vol = await readNifti(new Uint8Array(await imgFile.arrayBuffer()));
      } catch (e) {
        // A case whose image cannot be read is a failed run of both models.
        const refs = [mA, mB].map((m) => ({ name: m.name, version: m.version, sha256: m.hash }));
        void logReadFailure(profileId, backend, refs, e, performance.now() - tRead);
        throw e;
      }
      const log = { profileId, backend, readMs: performance.now() - tRead };

      const rA = await inferOnImage(api, vol, mA, log);
      const rB = await inferOnImage(api, vol, mB, log);

      // Model-vs-model difference on the shared source grid.
      const d = diffVolume(rA.mask, rB.mask);
      const slice = maxDisagreementSlice(d.diff, rA.dims);
      newPreviews[bc.caseId] = slice;

      const recs: BenchmarkRecord[] = [];
      let scored = false;
      if (bc.referenceName) {
        const refFile = maskByName.get(bc.referenceName);
        if (refFile) {
          const refMask = await referenceOnImageGrid(bc.referenceName, new Uint8Array(await refFile.arrayBuffer()), vol);
          const schema = list?.schema ?? null;
          // As Score cases loads a reference: brought onto the list by itself first (adoptReference).
          const ref = schema ? alignToLabelSchema([{ mask: refMask }], schema)[0]! : { mask: refMask };
          for (const [res, model] of [[rA, mA], [rB, mB]] as const) {
            // Each model on the reference's labels and its own only.
            const names = model.mapping ? listNames(model.mapping.list) : model.manifest.output.labels;
            const pair = scoringPair({ mask: res.mask, names }, ref, schema);
            const m = scoreSegmentation({
              refMask: pair.ref.mask,
              refGrid: { dims: res.dims, spacing: res.spacing },
              predMask: pair.pred.mask,
              predGrid: { dims: res.dims, spacing: res.spacing },
              labels: pair.labels,
              options: { surface },
            });
            recs.push({
              schema: 'tamias.benchmark.v1',
              id: batchRecordId(model, bc.caseId, res.provider, runId),
              profileId,
              datasetName: `batch (${count(opts.images.length, 'image')})`,
              task: 'segmentation',
              // The same identity the runtime log gives (`infer`): an ensemble under its run identity.
              model: model.ref,
              case: { caseId: bc.caseId, imageName: bc.imageName, referenceName: bc.referenceName },
              runtime: recordRuntime(res),
              segmentation: m.perLabel,
              // Scored under the list, as Score cases stamps it; under a mapping the record says which.
              ...labelListStamp(list),
              ...(model.mappingRecord ? { labelMapping: model.mappingRecord } : {}),
              ...(res.noValueVoxels ? { noValueVoxels: res.noValueVoxels } : {}),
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
      // Kept for this session, so the comparison can open the case in Review with both masks (#155).
      if (recs.length > 0) {
        await keepCaseMasks(
          recs.map((r) => r.id),
          {
            caseId: bc.caseId,
            image: imgFile,
            dims: rA.dims,
            affineRas: vol.affineRas,
            models: ([[rA, mA], [rB, mB]] as const).map(([res, model]) => ({
              id: `${model.ref.name}@${model.ref.version}`,
              name: model.name,
              mask: res.mask,
              names: model.mapping ? listNames(model.mapping.list) : model.manifest.output.labels,
            })),
          }
        );
      }
      // The image is the same for both models: the same count (#218).
      const noValue = rA.noValueVoxels ?? rB.noValueVoxels;
      return {
        records: recs,
        diff: { both: d.both, aOnly: d.aOnly, bOnly: d.bOnly, agreeFraction: d.agreeFraction },
        scored,
        ...(noValue ? { warning: noValueWarning(noValue) } : {}),
      };
    };

    const outcomes = await runBatch(opts.cases, runOne, {
      onProgress: opts.onProgress,
      shouldCancel: opts.shouldCancel,
    });
    return { outcomes, previews: newPreviews, records: collected, notes };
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
