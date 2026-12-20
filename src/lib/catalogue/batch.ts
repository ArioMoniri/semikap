/**
 * Catalogue batch run: Library models over the cases of a catalogue dataset,
 * each prediction scored against the case's reference (ported from v0.16.2's
 * src/lib/catalog/batch.ts and CatalogBatchPanel; issue #192, S9).
 *
 * Case outer, model inner: one case is downloaded and read at a time
 * (./case-loader.ts), every chosen model runs on it, and it is dropped before
 * the next. Each model runs as Evaluate's batch runs it (lib/benchmark/
 * batch-pair.ts: the Library's loader, the manifest's orientation, the
 * inference worker, the labels put back on the image's grid), an S8 ensemble
 * with its members and test-time augmentation under its run identity. It is
 * scored with the liver and tumour groups of lib/metrics/label-groups.ts
 * (whole liver = liver and tumour, then tumour; lesion detection; tumour
 * inclusion), the way v0.16.2 scored catalogue cases, so every case gets the
 * numbers that model gives on it alone (tests/catalogue-batch.test.ts).
 *
 * A case that cannot be downloaded or read, or a model that cannot load or
 * be scored, is a failure named by the case's number (and the model's name);
 * the run goes on. A model that failed to load is not loaded again. A cancel
 * stops at once: the inference worker is ended, which ends its ONNX Runtime
 * sessions; the worker is ended when the run ends in any way.
 *
 * Records are returned, not stored (lib/benchmark/batch-pair.ts saveRecords
 * stores them). Their dataset is the Library dataset's name and their case
 * ids the catalogue's (`<dataset>-<number>`), so Evaluate's "Cases from a
 * dataset" finds them. They name no patient, series or file.
 */

import * as Comlink from 'comlink';
import type { InferenceApi, InferenceInputs } from '../../workers/inference.worker';
import type { BackendInfo } from '../../types';
import { inferOnImage, loadBatchModel, recordRuntime, batchRecordId, type LoadedModel } from '../benchmark/batch-pair';
import { newImportId } from '../benchmark/import-records';
import type { BenchmarkRecord } from '../benchmark/types';
import { watchWorker } from '../diagnostics/crash-log';
import { groupsForModelLabels, scoreLiverTumourCase } from '../metrics/label-groups';
import type { ModelLoad } from '../registry/library-actions';
import type { ModelRecord } from '../state/store';
import type { RunIdentity } from '../inference/run-inputs';
import { reusingRuns, type RunApi } from '../inference/worker-runs';
import { loadCatalogueCase, type LoadCaseOptions, type LoadedCase } from './case-loader';
import { catalogueCaseId, REFERENCE_LABELS, type CatalogueCase, type CatalogueDataset } from './datasets';
import { buildCaseSlices, encodeRle, predictionTile, type CaseSlices, type PredictionTile } from './mask-grid';

/** The inference worker, as the run uses it. */
export interface BatchWorker {
  api: RunApi;
  terminate(): void;
}

export interface CatalogueProgress {
  /** (case, model) pairs finished, of `total`. */
  done: number;
  total: number;
  caseIndex: number;
  stage: 'download' | 'run';
  /** The model running (stage `run`). */
  model?: string;
  /** Bytes of the case read, of `bytes` (stage `download`). */
  loaded?: number;
  bytes?: number;
}

/** One case done: its grid tiles and records. */
export interface CatalogueCaseResult {
  index: number;
  caseId: string;
  slices: CaseSlices;
  /** The reference, run-length coded, for masks imported later. */
  reference: Uint32Array;
  grid: Pick<LoadedCase['image'], 'dims' | 'affineRas'>;
  /** One per model that ran: keyed by its Library id (`modelHash`), with its record's id. */
  tiles: Array<{ modelHash: string; recordId: string; model: RunIdentity; liverLabels: number[]; tile: PredictionTile }>;
  records: BenchmarkRecord[];
}

export interface CatalogueFailure {
  caseIndex: number;
  /** The model's name and version, when one model failed on the case. */
  model?: string;
  message: string;
}

export interface CatalogueBatchOptions {
  profileId: string;
  backend: BackendInfo | null;
  dataset: CatalogueDataset;
  /** The Library dataset's name: the records' dataset. */
  datasetName: string;
  /** Case numbers (1-based). */
  cases: readonly number[];
  /** Library models by hash. */
  models: readonly string[];
  /** Surface distances (HD95, ASSD, NSD): slower. */
  surface: boolean;
  /** The Library's loader (loadTaskModel); without it, the shared model cache. */
  loadModel?(hash: string): Promise<ModelLoad<ModelRecord>>;
  /** Default: download from the IDC bucket. */
  loadCase?(c: CatalogueCase, opts: LoadCaseOptions): Promise<LoadedCase>;
  /** Default: a new inference worker. */
  createWorker?(): BatchWorker;
  signal?: AbortSignal;
  onProgress?(p: CatalogueProgress): void;
  onCase?(r: CatalogueCaseResult): void;
}

export interface CatalogueBatchResult {
  runId: string;
  records: BenchmarkRecord[];
  failures: CatalogueFailure[];
  cancelled: boolean;
}

function defaultWorker(): BatchWorker {
  const worker = watchWorker(new Worker(new URL('../../workers/inference.worker.ts', import.meta.url), { type: 'module' }), 'inference');
  return { api: Comlink.wrap<InferenceApi>(worker), terminate: () => worker.terminate() };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const cancelled = () => new DOMException('Cancelled.', 'AbortError');
const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError';

/** Models kept loaded between cases up to this many bytes; past it, a model is read again for each case. */
const KEEP_LOADED_BYTES = 1024 ** 3;

const modelBytes = (m: LoadedModel) => (m.members ?? [m.bytes]).reduce((s, b) => s + b.byteLength, 0);

/** Why a Library model cannot be scored on a catalogue dataset, or null. */
export function catalogueModelProblem(labels: Record<number, string>): string | null {
  try {
    groupsForModelLabels(labels);
    return null;
  } catch {
    return NO_LIVER;
  }
}

const NO_LIVER = 'It has no label named liver, so it cannot be scored against the liver reference.';
const noLiver = 'it has no label named liver, so it cannot be scored against the liver reference.';

export async function runCatalogueBatch(opts: CatalogueBatchOptions): Promise<CatalogueBatchResult> {
  const { profileId, backend, dataset, signal } = opts;
  const runId = newImportId();
  const records: BenchmarkRecord[] = [];
  const failures: CatalogueFailure[] = [];
  const total = opts.cases.length * opts.models.length;
  let done = 0;
  const progress = (p: Omit<CatalogueProgress, 'done' | 'total'>) => opts.onProgress?.({ done, total, ...p });

  const worker = (opts.createWorker ?? defaultWorker)();
  // A cancel ends the worker (and its sessions) at once; a run under way then rejects.
  let rejectRun: (e: unknown) => void = () => undefined;
  const stopped = new Promise<never>((_, reject) => (rejectRun = reject));
  stopped.catch(() => undefined);
  const onAbort = () => {
    worker.terminate();
    rejectRun(cancelled());
  };
  signal?.addEventListener('abort', onAbort);
  // Each model keeps its session from case to case (#162) when there are at most two (the
  // worker's limit); with more, each would release another's before every case: none is kept.
  const { hasSession, runKept } = worker.api;
  const api = reusingRuns(
    {
      run: (inputs, p) => Promise.race([worker.api.run(inputs, p), stopped]),
      ...(hasSession ? { hasSession: (key: string, ep: string) => Promise.race([hasSession.call(worker.api, key, ep), stopped]) } : {}),
      ...(runKept ? { runKept: (inputs: InferenceInputs, p: Parameters<InferenceApi['run']>[1]) => Promise.race([runKept.call(worker.api, inputs, p), stopped]) } : {}),
    },
    opts.models.length <= 2 ? opts.models.length : 0
  );

  const loadCase = opts.loadCase ?? loadCatalogueCase;
  const loadFailed = new Map<string, { name: string; error: string }>();
  const kept = new Map<string, LoadedModel>();
  let keptBytes = 0;
  const nameOf = (m: Pick<LoadedModel, 'name' | 'version'>) => `${m.name} ${m.version}`;

  async function model(hash: string): Promise<LoadedModel> {
    const have = kept.get(hash);
    if (have) return have;
    const m = await loadBatchModel(profileId, hash, opts.loadModel);
    if (keptBytes + modelBytes(m) <= KEEP_LOADED_BYTES) {
      kept.set(hash, m);
      keptBytes += modelBytes(m);
    }
    return m;
  }

  try {
    for (const index of opts.cases) {
      if (signal?.aborted) throw cancelled();
      const c = dataset.cases[index - 1];
      if (!c) {
        failures.push({ caseIndex: index, message: `Case ${index}: the dataset has no such case.` });
        done += opts.models.length;
        continue;
      }
      const caseId = catalogueCaseId(dataset, index);
      progress({ caseIndex: index, stage: 'download', loaded: 0, bytes: c.ct.bytes + c.seg.bytes });
      let loaded: LoadedCase;
      try {
        loaded = await loadCase(c, {
          ...(signal ? { signal } : {}),
          onProgress: (p) => progress({ caseIndex: index, stage: 'download', loaded: p.loaded, bytes: p.total }),
        });
      } catch (e) {
        if (signal?.aborted || isAbort(e)) throw cancelled();
        failures.push({ caseIndex: index, message: `Case ${index}: ${message(e)}` });
        done += opts.models.length;
        continue;
      }
      const { image, reference } = loaded;
      if (!reference.includes(1)) {
        failures.push({ caseIndex: index, message: `Case ${index}: the reference has no liver segment, so it was not scored.` });
        done += opts.models.length;
        continue;
      }
      const slices = buildCaseSlices(image, reference);
      const result: CatalogueCaseResult = {
        index,
        caseId,
        slices,
        reference: encodeRle(reference),
        grid: { dims: image.dims, affineRas: image.affineRas },
        tiles: [],
        records: [],
      };

      for (const hash of opts.models) {
        if (signal?.aborted) throw cancelled();
        const earlier = loadFailed.get(hash);
        if (earlier) {
          failures.push({ caseIndex: index, model: earlier.name, message: `Case ${index}, ${earlier.name}: ${earlier.error}` });
          done++;
          continue;
        }
        let m: LoadedModel;
        let groups: ReturnType<typeof groupsForModelLabels>;
        try {
          m = await model(hash);
        } catch (e) {
          if (signal?.aborted || isAbort(e)) throw cancelled();
          // The loader's message starts with the model's name ("Name 1.0: …"), or a stand-in when it is not in Library.
          const msg = message(e);
          const label = /^(.+?): /.exec(msg)?.[1] ?? 'A selected model';
          loadFailed.set(hash, { name: label, error: msg.slice(label.length + 2) || msg });
          failures.push({ caseIndex: index, model: label, message: `Case ${index}, ${msg}` });
          done++;
          continue;
        }
        try {
          groups = groupsForModelLabels(m.manifest.output.labels);
        } catch {
          loadFailed.set(hash, { name: nameOf(m), error: noLiver });
          failures.push({ caseIndex: index, model: nameOf(m), message: `Case ${index}, ${nameOf(m)}: ${noLiver}` });
          done++;
          continue;
        }
        try {
          progress({ caseIndex: index, stage: 'run', model: m.ref.name });
          const res = await inferOnImage(api, image, m, { profileId, backend, readMs: 0, ...(signal ? { signal } : {}) });
          const scored = scoreLiverTumourCase(reference, res.mask, res.dims, res.spacing, groups, { surface: opts.surface });
          const rec: BenchmarkRecord = {
            schema: 'tamias.benchmark.v1',
            id: batchRecordId(m, caseId, res.provider, runId),
            profileId,
            datasetName: opts.datasetName,
            task: 'segmentation',
            model: m.ref,
            case: { caseId, imageName: caseId, referenceName: `${caseId} reference` },
            runtime: recordRuntime(res),
            segmentation: scored.segmentation,
            labelGroups: scored.labelGroups,
            labelNames: { 1: 'liver (whole organ: liver ∪ tumour)', 2: REFERENCE_LABELS[2]! },
            ...(scored.lesions ? { lesions: scored.lesions } : {}),
            ...(scored.tumourInclusion !== undefined ? { tumourInclusion: scored.tumourInclusion } : {}),
            env: { provider: res.provider, appVersion: __APP_VERSION__ },
            importId: runId,
            createdAt: new Date().toISOString(),
            appVersion: __APP_VERSION__,
          };
          result.records.push(rec);
          result.tiles.push({ modelHash: hash, recordId: rec.id, model: m.ref, liverLabels: groups[0]!.predMembers, tile: predictionTile(slices, image, res.mask, groups[0]!.predMembers, reference) });
        } catch (e) {
          if (signal?.aborted || isAbort(e)) throw cancelled();
          failures.push({ caseIndex: index, model: nameOf(m), message: `Case ${index}, ${nameOf(m)}: ${message(e)}` });
        }
        done++;
      }
      // Records are kept only for a finished case: a cancel drops the case under way.
      records.push(...result.records);
      opts.onCase?.(result);
    }
    return { runId, records, failures, cancelled: false };
  } catch (e) {
    if (!isAbort(e)) throw e;
    return { runId, records, failures, cancelled: true };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    worker.terminate();
  }
}
