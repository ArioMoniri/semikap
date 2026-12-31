/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import type { Bytes, ModelManifest, RunResult } from '../types';
import { preparePreprocessing } from '../lib/inference/preprocess';
import { resampleNearest, labelCounts, wholeVolumeArgmax } from '../lib/inference/postprocess';
import {
  manifestWindowOptions,
  preloadedMembers,
  sequentialMembers,
  slidingWindowEnsembleInference,
  slidingWindowInference,
  type EnsembleMemberSource,
} from '../lib/inference/sliding-window';
import { runMargins, WHOLE_VOLUME_REASON, type RunMargins } from '../lib/inference/margins';
import { imageForModel, noValuePositions, nonFiniteOutputMessage, restoreNoValue } from '../lib/inference/non-finite';
import { createSession, type CreatedSession, type Provider } from '../lib/inference/ort';
import { SESSION_GONE } from '../lib/inference/session-gone';
import type { ort as Ort } from '../lib/inference/ort-runtime';
import { runSliceDetector } from '../lib/boxes/slice-run';
import type { ProductRef, SliceBoxFinding, SliceMaskFinding } from '../lib/boxes/coords';
import { runSliceInstances } from '../lib/instances/slice-run';

export interface InferenceInputs {
  /** Raw voxel data of the loaded volume. */
  voxels: Int16Array | Uint16Array | Int32Array | Uint8Array | Float32Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  /** The model's ONNX bytes; for an ensemble, member 1's (the members run from `memberBytes`). */
  modelBytes: Bytes;
  manifest: ModelManifest;
  /**
   * Ensemble manifests: every member's ONNX bytes, in `manifest.ensemble.members` order.
   * Copied to the worker (structured clone), not transferred: the caller's store keeps these
   * buffers for the next run, and transferring would empty them there; a copy made to be
   * transferred would cost the same as the clone.
   */
  memberBytes?: Bytes[];
  /** Ensemble manifests: turn the manifest's mirror TTA off (false) or on (true); default as the manifest says. */
  ensembleTta?: boolean;
  /**
   * Keep the model's session loaded after the run, for the next run of the same model file on
   * the same provider (#162): `sessions` is how many models may stay loaded at once (1, or 2
   * for a run that takes turns between two models). Without it the session is released after
   * the run, as before. Ensembles never stay loaded. See {@link SessionCache} for when a kept
   * session is released.
   */
  reuse?: { sessions?: number };
  /** Given back unchanged with the result, so the caller can check the result is for this run. */
  runId?: string;
  /**
   * Also give the margin between the top two class scores per slice and label (#135,
   * `margins` in the result). Off by default: without it the run is as before.
   */
  margins?: boolean;
  /**
   * With `reuse`: the model file's key, the Library's SHA-256 of it (without one the worker
   * hashes the bytes). When the worker keeps a session for it (`hasSession`), `modelBytes`
   * may be empty: the model is not copied to the worker again.
   */
  modelKey?: string;
}

export interface BoxRunInputs {
  /** Voxels on the viewer's display grid: i along a row, j down a column, k the image index. */
  voxels: InferenceInputs['voxels'];
  dims: [number, number, number];
  modelBytes: Bytes;
  manifest: ModelManifest;
  model: ProductRef;
  sopInstanceUids?: string[];
  /** Images to run (default all). */
  slices?: number[];
}

export interface BoxRunOutput {
  /** A box detector's boxes. */
  findings: SliceBoxFinding[];
  /** An instance segmenter's instances, best first. */
  instances?: SliceMaskFinding[];
  provider: Provider;
  attempted: Provider[];
  nativeError?: string;
  elapsedMs: number;
  timings: WorkerTimings;
}

export interface InferenceProgressEvent {
  stage: 'preprocessing' | 'inference' | 'postprocessing' | 'done';
  fraction: number;
  message?: string;
}

/** Time per stage inside the worker, in ms (see src/lib/benchmark/runtime-log.ts). */
export interface WorkerTimings {
  preprocessMs: number;
  loadMs: number;
  inferMs: number;
  postprocessMs: number;
}

export interface InferenceApi {
  run(
    inputs: InferenceInputs,
    onProgress: (e: InferenceProgressEvent) => void
  ): Promise<
    RunResult & {
      provider: Provider;
      attempted: Provider[];
      nativeError?: string;
      timings: WorkerTimings;
      /** The run's `runId`, when it gave one. */
      runId?: string;
      /** With `reuse`: whether the run used a session kept from an earlier run. */
      sessionReused?: boolean;
      /** With `margins` only: per slice of the grid given (its third axis) and per label, or why there are none. */
      margins?: RunMargins;
    }
  >;
  /** Whether a session is kept for this model key and provider (the caller may then send no model bytes). */
  hasSession(modelKey: string, preferredEP: string): Promise<boolean>;
  /**
   * `run` for a run sent without the model bytes (see `modelKey`), whose voxels the caller may
   * have handed over: when the session is gone by the time the run arrives, the run stops
   * before it reads the voxels and hands them back, so the caller can send the run again with
   * the bytes without keeping a copy.
   */
  runKept(
    inputs: InferenceInputs,
    onProgress: (e: InferenceProgressEvent) => void
  ): Promise<Awaited<ReturnType<InferenceApi['run']>> | { sessionGone: true; voxels: InferenceInputs['voxels'] }>;
  /**
   * A 2D image model (manifest `inference.type` "slice": a box detector or an instance
   * segmenter) on the images of the series shown: one input per image, boxes or instance
   * masks on the image (src/lib/boxes/slice-run.ts, src/lib/instances/slice-run.ts). The
   * session is released after the run.
   */
  runBoxes(inputs: BoxRunInputs, onProgress: (e: InferenceProgressEvent) => void): Promise<BoxRunOutput>;
  /**
   * Release every kept session (the model was removed, the profile changed, memory is short).
   * During a run the release waits for the run to end, and that run's session is not kept.
   */
  releaseSessions(): Promise<void>;
}

/** Kept sessions are released after this long without a run. */
export const SESSION_IDLE_MS = 2 * 60 * 1000;
/** At most this many bytes of model files stay loaded between runs; a larger model is released after its run. */
export const SESSION_KEEP_MAX_BYTES = 512 * 1024 * 1024;
/** At most this many models stay loaded between runs, whatever a caller asks. */
const SESSION_KEEP_MAX = 2;

interface KeptSession {
  key: string;
  created: CreatedSession;
  bytes: number;
}

/**
 * Sessions kept between runs (#162), so a repeat run, or the next case of a batch, does not
 * load the model again. Memory stays bounded (the rule of #192 S1, which released every
 * session after its run): at most {@link SESSION_KEEP_MAX} models and
 * {@link SESSION_KEEP_MAX_BYTES} bytes; the oldest is released before another model is
 * loaded, so a model change never holds two sessions where one was asked for. Kept sessions
 * are released after {@link SESSION_IDLE_MS} without a run, when their run fails (a session
 * whose run failed is never used again), when an ensemble runs, and on `releaseSessions()`.
 *
 * Runs in this worker go one at a time ({@link exclusive}), and so do the idle release and
 * `releaseSessions()`: no session is ever released while another is inside `run` (the WASM
 * runtime is shared), and a `releaseSessions()` during a run waits for its end. Tensors are
 * still disposed after every run. Terminating the worker (a cancelled run) frees everything;
 * the desktop app's native sessions too (native-backend.ts releases a gone worker's sessions).
 */
class SessionCache {
  private kept: KeptSession[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The idle period armed last; a run that starts after it cancels it, even once it has fired. */
  private idle: object | null = null;

  /** A run starts (inside exclusive): the idle period stops. */
  begin(): void {
    this.stopIdle();
  }

  /** A run ended (inside exclusive): with sessions kept, the idle period starts. */
  end(): void {
    if (this.kept.length === 0) return;
    const idle = {};
    this.idle = idle;
    this.timer = setTimeout(() => {
      this.timer = null;
      void exclusive(async () => {
        if (this.idle === idle) await this.clear();
      });
    }, SESSION_IDLE_MS);
  }

  private stopIdle(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.idle = null;
  }

  has(key: string): boolean {
    return this.kept.some((k) => k.key === key);
  }

  /** The kept session for `key`, taken out of the cache for the caller's run. */
  take(key: string): KeptSession | null {
    const i = this.kept.findIndex((k) => k.key === key);
    return i < 0 ? null : this.kept.splice(i, 1)[0]!;
  }

  /**
   * Release the oldest kept sessions until one more of `bytes` fits within `sessions` models.
   * Called inside a run, before its session is created: runs are exclusive, so none is in use.
   */
  async makeRoom(bytes: number, sessions: number): Promise<void> {
    const total = () => this.kept.reduce((s, k) => s + k.bytes, 0);
    while (this.kept.length > 0 && (this.kept.length >= sessions || total() + bytes > SESSION_KEEP_MAX_BYTES)) {
      await release(this.kept.shift()!.created);
    }
  }

  /** Keep `k` for the next run, if it fits; otherwise release it. */
  async put(k: KeptSession, sessions: number): Promise<void> {
    if (k.bytes > SESSION_KEEP_MAX_BYTES) return release(k.created);
    await this.makeRoom(k.bytes, sessions);
    this.kept.push(k);
  }

  /** Release every kept session now. Only inside exclusive (a run, or a release queued as one). */
  async clear(): Promise<void> {
    this.stopIdle();
    const all = this.kept;
    this.kept = [];
    for (const k of all) await release(k.created);
  }
}

/** A release that fails (already released, a lost GPU device) must not fail the run. */
async function release(c: CreatedSession): Promise<void> {
  await c.session.release?.().catch(() => {});
}

const cache = new SessionCache();

let queue: Promise<unknown> = Promise.resolve();
/** Runs one at a time, in the order asked (see SessionCache). */
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const p = queue.then(fn, fn);
  queue = p.catch(() => {});
  return p;
}

/** The kept-session key: the caller's model key (the Library's SHA-256 of the file), else the file's SHA-256, and the provider asked for. */
async function sessionKey(inputs: InferenceInputs, ep: string): Promise<string> {
  return `${inputs.modelKey ?? (await sha256Hex(inputs.modelBytes))}|${ep}`;
}

/**
 * The session, and whether its own `run` threw (a lost device), as opposed to a check of what
 * it gave back (runModel retries only the first).
 */
function watchRuns(session: Ort.InferenceSession): { session: Ort.InferenceSession; runFailed: () => boolean } {
  let failed = false;
  const watched = new Proxy(session, {
    get(target, prop) {
      if (prop === 'run') {
        return async (...args: Parameters<Ort.InferenceSession['run']>) => {
          try {
            return await target.run(...args);
          } catch (e) {
            failed = true;
            throw e;
          }
        };
      }
      const v: unknown = Reflect.get(target, prop, target);
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
  return { session: watched, runFailed: () => failed };
}

/** The model's output on one session: the mask on the model grid. Every tensor is disposed before it returns. */
async function inferOn(
  session: Ort.InferenceSession,
  inputs: InferenceInputs,
  pre: ReturnType<typeof preparePreprocessing>,
  onProgress: (e: InferenceProgressEvent) => void
): Promise<{ mask: Bytes; dims: [number, number, number]; margins?: RunMargins }> {
  if (inputs.manifest.inference.type === 'whole') {
    const { ort } = await import('../lib/inference/ort-runtime');
    const inputName = session.inputNames[0]!;
    const tensor: Ort.Tensor = new ort.Tensor('float32', pre.data, [1, 1, pre.dims[2], pre.dims[1], pre.dims[0]]);
    onProgress({ stage: 'inference', fraction: 0.5 });
    let output: Ort.InferenceSession.OnnxValueMapType;
    try {
      output = await session.run({ [inputName]: tensor });
    } finally {
      tensor.dispose?.();
    }
    try {
      const outName = session.outputNames[0]!;
      const outTensor = output[outName]!;
      const data = outTensor.data as Float32Array;
      const odims = outTensor.dims;
      if (odims.length !== 5 || odims[0] !== 1) {
        throw new Error(`Unexpected model output dims [${odims.join(',')}]`);
      }
      const C = odims[1]!;
      const Z = odims[2]!;
      const Y = odims[3]!;
      const X = odims[4]!;
      // More than 256 classes is refused before any label is written (#179).
      const out = wholeVolumeArgmax(data, C, [X, Y, Z]);
      if (out.nonFiniteVoxels > 0) throw new Error(nonFiniteOutputMessage(out.nonFiniteVoxels));
      return { mask: out.mask, dims: [X, Y, Z], ...(inputs.margins ? { margins: { available: false as const, reason: WHOLE_VOLUME_REASON } } : {}) };
    } finally {
      for (const t of Object.values(output)) t.dispose?.();
    }
  }
  const inf = inputs.manifest.inference;
  if (inf.type !== 'sliding_window') throw new Error(NOT_A_SEGMENTATION);
  // Patch, overlap and padding as the manifest says (padding: the constant 0 when it says nothing).
  // The sliding window disposes each patch's tensors itself.
  const sw = await slidingWindowInference(session, pre.data, pre.dims, {
    ...manifestWindowOptions(inf),
    ...(inputs.margins ? { margins: true } : {}),
    onProgress: (f) => onProgress({ stage: 'inference', fraction: f }),
  });
  if (sw.nonFiniteVoxels > 0) throw new Error(nonFiniteOutputMessage(sw.nonFiniteVoxels));
  return { mask: sw.mask, dims: sw.dims, ...(inputs.margins ? { margins: runMargins(sw.margins ?? null, inputs.dims[2]) } : {}) };
}

/** Said when a box detector is sent to the segmentation run. */
const NOT_A_SEGMENTATION = 'This model finds boxes, not a segmentation. Run it in Review › Run with Find boxes on this series.';

async function runModel(inputs: InferenceInputs, onProgress: (e: InferenceProgressEvent) => void): Promise<RunOutput> {
  if (inputs.manifest.inference.type === 'slice') throw new Error(NOT_A_SEGMENTATION);
  const t0 = performance.now();
  const ep = inputs.manifest.preferredEP ?? 'auto';
  const sessions = inputs.reuse && !inputs.manifest.ensemble ? Math.max(1, Math.min(SESSION_KEEP_MAX, inputs.reuse.sessions ?? 1)) : 0;
  const noBytes = inputs.modelBytes.byteLength === 0;
  if (import.meta.env.DEV && inputs.modelKey && !noBytes && (await sha256Hex(inputs.modelBytes)) !== inputs.modelKey) {
    // A caller pairing a model key with another file's bytes would run the wrong kept model.
    throw new Error('The model key does not match the model bytes sent with it.');
  }
  const key = sessions > 0 ? await sessionKey(inputs, ep) : null;
  // Sent without the model and its session is gone: stop before the image is read, so the
  // caller can send the run again with the bytes (runKept hands the voxels back).
  if (noBytes && !inputs.manifest.ensemble && !(key && cache.has(key))) throw new Error(SESSION_GONE);

  onProgress({ stage: 'preprocessing', fraction: -1 });
  // A NaN or infinite voxel would poison the model's output around it, and the
  // normalisation of the whole image (#172). Only a float image can hold one.
  // NaN is "no value" (#218): filled in place (this worker's own copy of the
  // voxels) with the image's lowest value, and the result says how many.
  // +-Infinity, or an image almost all NaN, stops the run here, before anything runs.
  let noValueVoxels = 0;
  // A run sent without the model bytes (runKept) may still need them after the image is
  // prepared (its kept session failed): the image is then handed back as it came, NaN and all,
  // so the run sent again fills it and counts it once, as any run does.
  let handBack: { voxels: InferenceInputs['voxels']; noValueAt: Uint8Array | null } | null = null;
  const v: unknown = inputs.voxels;
  if (v instanceof Float32Array || v instanceof Float64Array) {
    const noValueAt = noBytes ? noValuePositions(v) : null;
    noValueVoxels = imageForModel(v).noValueVoxels;
    if (noBytes) handBack = { voxels: inputs.voxels, noValueAt };
  } else if (noBytes) handBack = { voxels: inputs.voxels, noValueAt: null };
  const pre = preparePreprocessing(inputs.voxels, inputs.dims, inputs.spacing, inputs.manifest);
  // The model runs on `pre` from here: let the image go. `inputs` is this worker's own
  // copy (a structured clone), and Comlink keeps the message, so the field is emptied.
  inputs.voxels = new Float32Array(0);

  const tPre = performance.now();
  if (inputs.manifest.ensemble) {
    // An ensemble loads every member (up to 1 GB): no other model stays loaded beside it.
    await cache.clear();
    onProgress({ stage: 'inference', fraction: 0, message: 'Loading the ensemble…' });
    const ens = await runEnsemble(inputs, pre, (f) => onProgress({ stage: 'inference', fraction: f }));
    if (ens.nonFiniteVoxels > 0) throw new Error(nonFiniteOutputMessage(ens.nonFiniteVoxels));
    return finish(inputs, ens.mask, ens.dims, onProgress, ens.session, {
      t0,
      noValueVoxels,
      preprocessMs: tPre - t0,
      loadMs: ens.loadMs,
      inferStart: tPre + ens.loadMs,
    }, ens.margins);
  }
  onProgress({ stage: 'inference', fraction: 0, message: 'Loading model…' });

  const fresh = async (): Promise<KeptSession> => {
    if (noBytes) {
      // The image as it was sent, for runKept to hand back (see `handBack`).
      if (handBack) {
        if (handBack.noValueAt) restoreNoValue(handBack.voxels as Float32Array | Float64Array, handBack.noValueAt);
        inputs.voxels = handBack.voxels;
        handBack = null;
      }
      throw new Error(SESSION_GONE);
    }
    // Another model, or the first run: the oldest kept model goes first, so memory holds no more than asked.
    if (key) await cache.makeRoom(inputs.modelBytes.byteLength, sessions);
    // In the desktop app the model runs in the app's own process (native ONNX Runtime)
    // when that loads; otherwise, and in a browser, in onnxruntime-web as before.
    const created = await createSession(inputs.modelBytes, ep, { native: true, kind: 'segmentation' });
    return { key: key ?? '', created, bytes: inputs.modelBytes.byteLength };
  };

  let got = key ? cache.take(key) : null;
  const sessionReused = !!got;
  got ??= await fresh();
  let tLoad = performance.now();

  // Every tensor is disposed before returning, so back-to-back runs (the Batch tool, Run on
  // images: many cases, many models) do not pile up WebAssembly or GPU memory in this
  // worker. The session is released too, unless the caller asked to keep it and the run
  // went well (SessionCache).
  let out: Awaited<ReturnType<typeof inferOn>>;
  const first = watchRuns(got.created.session);
  try {
    out = await inferOn(first.session, inputs, pre, onProgress);
  } catch (e) {
    await release(got.created);
    // A kept session whose run fails (a lost GPU device) is never used again: the run is tried
    // once more on a fresh session, and fails as it would have on a fresh one. A check of the
    // output that fails (not a number, too many classes) would fail the same again: no retry.
    if (!sessionReused || !first.runFailed()) throw e;
    got = await fresh();
    tLoad = performance.now();
    try {
      out = await inferOn(got.created.session, inputs, pre, onProgress);
    } catch (e2) {
      await release(got.created);
      throw e2;
    }
  }
  if (key) await cache.put(got, sessions);
  else await release(got.created);

  const { provider, attempted, nativeError } = got.created;
  const result = finish(inputs, out.mask, out.dims, onProgress, { provider, attempted, ...(nativeError ? { nativeError } : {}) }, {
    t0,
    noValueVoxels,
    preprocessMs: tPre - t0,
    loadMs: tLoad - tPre,
    inferStart: tLoad,
  }, out.margins);
  return key ? { ...result, sessionReused } : result;
}

const api: InferenceApi = {
  run(inputs, onProgress) {
    return exclusive(async () => {
      cache.begin();
      try {
        return await runModel(inputs, onProgress);
      } finally {
        cache.end();
      }
    });
  },

  async runKept(inputs, onProgress) {
    try {
      return await api.run(inputs, onProgress);
    } catch (e) {
      if (!(e instanceof Error && e.message === SESSION_GONE)) throw e;
      return Comlink.transfer({ sessionGone: true as const, voxels: inputs.voxels }, [inputs.voxels.buffer as ArrayBuffer]);
    }
  },

  runBoxes(inputs, onProgress) {
    return exclusive(async () => {
      const t0 = performance.now();
      onProgress({ stage: 'inference', fraction: 0, message: 'Loading model…' });
      const created = await createSession(inputs.modelBytes, inputs.manifest.preferredEP ?? 'auto', { native: true, kind: 'detection' });
      const tLoad = performance.now();
      try {
        const { ort } = await import('../lib/inference/ort-runtime');
        const session = created.session;
        const inputName = session.inputNames[0]!;
        const run = async (input: Float32Array, dims: [1, 3, number, number]) => {
          const tensor = new ort.Tensor('float32', input, dims);
          let out: Ort.InferenceSession.OnnxValueMapType;
          try {
            out = await session.run({ [inputName]: tensor });
          } catch (e) {
            throw new Error(`The model did not run on a ${dims[3]} × ${dims[2]} image (the manifest's inference.inputSize): ${(e as Error).message}`);
          } finally {
            tensor.dispose?.();
          }
          // Copied out of the runtime's memory, as numbers (an int64 label output too).
          const all: Record<string, { data: Float32Array; dims: readonly number[] }> = {};
          for (const [name, t] of Object.entries(out)) {
            const d = t.data as ArrayLike<number | bigint>;
            const copy = new Float32Array(d.length);
            for (let i = 0; i < d.length; i++) copy[i] = Number(d[i]);
            all[name] = { data: copy, dims: [...t.dims] };
            t.dispose?.();
          }
          return all;
        };
        const common = {
          voxels: inputs.voxels,
          dims: inputs.dims,
          manifest: inputs.manifest,
          model: inputs.model,
          ...(inputs.sopInstanceUids ? { sopInstanceUids: inputs.sopInstanceUids } : {}),
          ...(inputs.slices ? { slices: inputs.slices } : {}),
          run,
          onProgress: (done: number, total: number) => onProgress({ stage: 'inference', fraction: done / total, message: `Image ${done} of ${total}` }),
        };
        const instancesRun = inputs.manifest.output.type === 'instance-segmentation';
        const findings = instancesRun ? [] : await runSliceDetector(common);
        const instances = instancesRun ? await runSliceInstances(common) : undefined;
        onProgress({ stage: 'done', fraction: 1 });
        const tEnd = performance.now();
        return {
          findings,
          ...(instances ? { instances } : {}),
          provider: created.provider,
          attempted: created.attempted,
          ...(created.nativeError ? { nativeError: created.nativeError } : {}),
          elapsedMs: tEnd - t0,
          timings: { preprocessMs: 0, loadMs: tLoad - t0, inferMs: tEnd - tLoad, postprocessMs: 0 },
        };
      } finally {
        await release(created);
      }
    });
  },

  async hasSession(modelKey, preferredEP) {
    return cache.has(`${modelKey}|${preferredEP}`);
  },

  releaseSessions() {
    return exclusive(() => cache.clear());
  },
};

type RunOutput = Awaited<ReturnType<InferenceApi['run']>>;

/** The mask back on the volume grid, its label counts and the timings. */
function finish(
  inputs: InferenceInputs,
  modelMask: Bytes,
  modelDims: [number, number, number],
  onProgress: (e: InferenceProgressEvent) => void,
  session: Pick<CreatedSession, 'provider' | 'attempted' | 'nativeError'>,
  t: { t0: number; noValueVoxels: number; preprocessMs: number; loadMs: number; inferStart: number },
  margins?: RunMargins
): RunOutput {
  const tInfer = performance.now();
  onProgress({ stage: 'postprocessing', fraction: 0.5 });
  // Resample mask back to source-volume grid using nearest neighbour.
  const finalMask = resampleNearest(modelMask, modelDims, inputs.dims);
  const counts = labelCounts(finalMask);

  onProgress({ stage: 'done', fraction: 1 });

  const tEnd = performance.now();
  return {
    mask: finalMask,
    dims: inputs.dims,
    spacing: inputs.spacing,
    origin: inputs.origin,
    labelCounts: counts,
    elapsedMs: tEnd - t.t0,
    ...(inputs.runId !== undefined ? { runId: inputs.runId } : {}),
    provider: session.provider,
    attempted: session.attempted,
    ...(session.nativeError ? { nativeError: session.nativeError } : {}),
    ...(t.noValueVoxels > 0 ? { noValueVoxels: t.noValueVoxels } : {}),
    ...(margins ? { margins } : {}),
    timings: { preprocessMs: t.preprocessMs, loadMs: t.loadMs, inferMs: tInfer - t.inferStart, postprocessMs: tEnd - tInfer },
  };
}

/**
 * Members whose ONNX bytes sum to at most this are all loaded up front (one
 * session each, run one after another on each patch); a larger ensemble keeps
 * one session alive at a time and creates each member again per patch: much
 * slower, but one member in memory. The 5-fold nnU-Net of the catalogue
 * (5 × 125 MB) loads at once.
 */
const ENSEMBLE_PRELOAD_MAX_BYTES = 1024 * 1024 * 1024;

async function sha256Hex(bytes: Bytes): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Run an ensemble manifest (v0.16.2's runEnsemble, with this app's native
 * runtime): every member's bytes are checked against the manifest's SHA-256
 * before any is loaded; the sessions are released after the run, also when it
 * fails. Messages name members by number only.
 *
 * Every member runs on the same provider: member 1 picks it, the others are
 * pinned to it. When one of them lands elsewhere anyway (a model WebGPU cannot
 * run), the whole ensemble falls back to wasm; when even that splits them, the
 * run stops. The run reports that one provider.
 */
async function runEnsemble(
  inputs: InferenceInputs,
  pre: ReturnType<typeof preparePreprocessing>,
  onFraction: (f: number) => void
): Promise<{
  mask: Bytes;
  dims: [number, number, number];
  nonFiniteVoxels: number;
  session: Pick<CreatedSession, 'provider' | 'attempted' | 'nativeError'>;
  loadMs: number;
  margins?: RunMargins;
}> {
  const spec = inputs.manifest.ensemble!;
  const inf = inputs.manifest.inference;
  if (inf.type !== 'sliding_window') throw new Error('An ensemble runs with a sliding window.');
  const bytes = inputs.memberBytes ?? [];
  if (bytes.length !== spec.members.length) {
    throw new Error(`The ensemble needs ${spec.members.length} member models, got ${bytes.length}.`);
  }
  for (let i = 0; i < bytes.length; i++) {
    if ((await sha256Hex(bytes[i]!)) !== spec.members[i]!.sha256) {
      throw new Error(`Ensemble member ${i + 1} does not match the SHA-256 in its manifest; it was not loaded.`);
    }
  }
  const t0 = performance.now();
  const ep = inputs.manifest.preferredEP ?? 'auto';
  const total = bytes.reduce((s, b) => s + b.byteLength, 0);
  // Every session made for this run, and those released already: the rest are released at the end, also when it fails.
  const made: CreatedSession[] = [];
  const released = new Set<CreatedSession>();
  const make = async (b: Bytes, provider: 'auto' | Provider, native: boolean) => {
    const c = await createSession(b, provider, { native, kind: 'segmentation' });
    made.push(c);
    return c;
  };
  const releaseAll = async (cs: readonly CreatedSession[]) => {
    // A release that fails (already released, a lost GPU device) must not fail the run.
    for (const c of cs) {
      if (released.has(c)) continue;
      released.add(c);
      await c.session.release?.().catch(() => {});
    }
  };
  /** Member 1 on `provider`, then every other member pinned to the provider member 1 got. */
  const loadAll = async (provider: 'auto' | Provider, native: boolean): Promise<CreatedSession[]> => {
    const out = [await make(bytes[0]!, provider, native)];
    const got = out[0]!.provider;
    for (let i = 1; i < bytes.length; i++) {
      out.push(await make(bytes[i]!, got, got === 'native'));
      if (out[i]!.provider !== got) break;
    }
    return out;
  };
  const providersOf = (cs: readonly CreatedSession[]) => [...new Set(cs.map((c) => c.provider))];
  const notOneRuntime = (ps: readonly string[]) => new Error(`The models of this ensemble could not all run on the same runtime (${ps.join(', ')}), so it did not run.`);
  let first: CreatedSession;
  let members: EnsembleMemberSource;
  let loaded: CreatedSession[];
  try {
    if (total <= ENSEMBLE_PRELOAD_MAX_BYTES) {
      loaded = await loadAll(ep, true);
      const ps = providersOf(loaded);
      if (ps.length > 1) {
        // One member fell back to another provider: the whole ensemble falls back, to wasm, so
        // every member runs on the same one; if even that splits them, the run stops.
        await releaseAll(loaded);
        loaded = await loadAll('wasm', false);
        if (loaded.length !== bytes.length || providersOf(loaded).length > 1 || loaded[0]!.provider !== 'wasm') throw notOneRuntime(ps);
      }
      first = loaded[0]!;
      members = preloadedMembers(loaded.map((c) => c.session));
    } else {
      // One member at a time, on the provider the first one got, so the members agree.
      first = await make(bytes[0]!, ep, true);
      await releaseAll([first]);
      const provider = first.provider;
      members = sequentialMembers(bytes.length, async (i) => {
        const c = await make(bytes[i]!, provider, provider === 'native');
        if (c.provider !== provider) {
          await releaseAll([c]);
          throw notOneRuntime([provider, c.provider]);
        }
        // sequentialMembers releases it after its turn.
        released.add(c);
        return c.session;
      });
    }
    const loadMs = performance.now() - t0;
    const tta = inputs.ensembleTta ?? spec.tta === 'mirror';
    const sw = await slidingWindowEnsembleInference(members, pre.data, pre.dims, {
      ...manifestWindowOptions(inf),
      aggregation: spec.aggregation,
      tta: tta ? 'mirror' : null,
      ...(inputs.margins ? { margins: true } : {}),
      onProgress: onFraction,
    });
    // The provider of the ensemble as a whole (every member ran on it), and every provider tried for any member.
    const attempted = [...new Set(made.flatMap((c) => c.attempted))];
    const session = { provider: first.provider, attempted, ...(first.nativeError ? { nativeError: first.nativeError } : {}) };
    return {
      mask: sw.mask,
      dims: sw.dims,
      nonFiniteVoxels: sw.nonFiniteVoxels,
      session,
      loadMs,
      ...(inputs.margins ? { margins: runMargins(sw.margins ?? null, inputs.dims[2]) } : {}),
    };
  } finally {
    await releaseAll(made);
  }
}

Comlink.expose(api);
