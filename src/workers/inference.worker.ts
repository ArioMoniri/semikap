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
import { countNonFinite, nonFiniteImageMessage, nonFiniteOutputMessage } from '../lib/inference/non-finite';
import { createSession, type CreatedSession, type Provider } from '../lib/inference/ort';
import type { ort as Ort } from '../lib/inference/ort-runtime';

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
    }
  >;
  /** Release every session kept for reuse (the model was removed, the profile changed, memory is short). */
  releaseSessions(): Promise<void>;
}

/** A kept session is released after this long without a run. */
export const SESSION_IDLE_MS = 2 * 60 * 1000;
/** At most this many bytes of model files stay loaded between runs; a larger model is released after its run. */
export const SESSION_KEEP_MAX_BYTES = 512 * 1024 * 1024;
/** At most this many models stay loaded between runs, whatever a caller asks. */
const SESSION_KEEP_MAX = 2;

interface KeptSession {
  key: string;
  created: CreatedSession;
  bytes: number;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Sessions kept between runs (#162), so a repeat run, or the next case of a batch, does not
 * load the model again. Memory stays bounded (the rule of #192 S1, which released every
 * session after its run): at most {@link SESSION_KEEP_MAX} models and
 * {@link SESSION_KEEP_MAX_BYTES} bytes; the oldest is released before another model is
 * loaded, so a model change never holds two sessions where one was asked for. A kept session
 * is released after {@link SESSION_IDLE_MS} without a run, when its run fails (a session
 * whose run failed is never used again), when an ensemble runs, and on `releaseSessions()`.
 * Tensors are still disposed after every run. A session in use is taken out of the cache, so
 * two runs never share one. Terminating the worker (a cancelled run) frees everything; the
 * desktop app's native sessions too (native-backend.ts releases a gone worker's sessions).
 */
class SessionCache {
  private kept: KeptSession[] = [];

  /** The kept session for `key`, taken out of the cache for the caller's run, or null. */
  take(key: string): KeptSession | null {
    const i = this.kept.findIndex((k) => k.key === key);
    if (i < 0) return null;
    const [k] = this.kept.splice(i, 1);
    if (k!.timer) clearTimeout(k!.timer);
    k!.timer = null;
    return k!;
  }

  /** Release the oldest kept sessions until one more of `bytes` fits within `sessions` models. */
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
    k.timer = setTimeout(() => {
      const i = this.kept.indexOf(k);
      if (i >= 0) this.kept.splice(i, 1);
      void release(k.created);
    }, SESSION_IDLE_MS);
    this.kept.push(k);
  }

  async clear(): Promise<void> {
    const all = this.kept;
    this.kept = [];
    for (const k of all) {
      if (k.timer) clearTimeout(k.timer);
      await release(k.created);
    }
  }
}

/** A release that fails (already released, a lost GPU device) must not fail the run. */
async function release(c: CreatedSession): Promise<void> {
  await c.session.release?.().catch(() => {});
}

const cache = new SessionCache();

/** The kept-session key: the model file's SHA-256 and the provider asked for. */
async function sessionKey(bytes: Bytes, ep: string): Promise<string> {
  return `${await sha256Hex(bytes)}|${ep}`;
}

const api: InferenceApi = {
  async run(inputs, onProgress) {
    const t0 = performance.now();

    onProgress({ stage: 'preprocessing', fraction: -1 });
    // A NaN or infinite voxel would poison the model's output around it, and the
    // normalisation of the whole image (#172): say so before anything runs. Only a
    // float image can hold one.
    const v: unknown = inputs.voxels;
    if (v instanceof Float32Array || v instanceof Float64Array) {
      const badInput = countNonFinite(v);
      if (badInput > 0) throw new Error(nonFiniteImageMessage(badInput));
    }
    const pre = preparePreprocessing(
      inputs.voxels,
      inputs.dims,
      inputs.spacing,
      inputs.manifest
    );

    const tPre = performance.now();
    if (inputs.manifest.ensemble) {
      // An ensemble loads every member (up to 1 GB): no other model stays loaded beside it.
      await cache.clear();
      onProgress({ stage: 'inference', fraction: 0, message: 'Loading the ensemble…' });
      const ens = await runEnsemble(inputs, pre, (f) => onProgress({ stage: 'inference', fraction: f }));
      if (ens.nonFiniteVoxels > 0) throw new Error(nonFiniteOutputMessage(ens.nonFiniteVoxels));
      return finish(inputs, ens.mask, ens.dims, onProgress, ens.session, {
        t0,
        preprocessMs: tPre - t0,
        loadMs: ens.loadMs,
        inferStart: tPre + ens.loadMs,
      });
    }
    onProgress({ stage: 'inference', fraction: 0, message: 'Loading model…' });
    const ep = inputs.manifest.preferredEP ?? 'auto';
    const sessions = inputs.reuse ? Math.max(1, Math.min(SESSION_KEEP_MAX, inputs.reuse.sessions ?? 1)) : 0;
    const key = sessions > 0 ? await sessionKey(inputs.modelBytes, ep) : null;
    let kept = key ? cache.take(key) : null;
    const sessionReused = !!kept;
    if (!kept) {
      // Another model, or the first run: the oldest kept model goes first, so memory holds no more than asked.
      if (key) await cache.makeRoom(inputs.modelBytes.byteLength, sessions);
      // In the desktop app the model runs in the app's own process (native ONNX Runtime)
      // when that loads; otherwise, and in a browser, in onnxruntime-web as before.
      const created = await createSession(inputs.modelBytes, ep, { native: true });
      kept = { key: key ?? '', created, bytes: inputs.modelBytes.byteLength, timer: null };
    }
    const { session, provider, attempted, nativeError } = kept.created;
    const tLoad = performance.now();

    let modelMask: Bytes;
    let modelDims: [number, number, number];

    // Every tensor is disposed before returning, so back-to-back runs (the Batch tool, Run on
    // images: many cases, many models) do not pile up WebAssembly or GPU memory in this
    // worker. The session is released too, unless the caller asked to keep it and the run
    // went well (SessionCache).
    let ok = false;
    try {
      if (inputs.manifest.inference.type === 'whole') {
        const { ort } = await import('../lib/inference/ort-runtime');
        const inputName = session.inputNames[0]!;
        const tensor: Ort.Tensor = new ort.Tensor(
          'float32',
          pre.data,
          [1, 1, pre.dims[2], pre.dims[1], pre.dims[0]]
        );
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
          modelMask = out.mask;
          modelDims = [X, Y, Z];
        } finally {
          for (const t of Object.values(output)) t.dispose?.();
        }
      } else {
        // Patch, overlap and padding as the manifest says (padding: the constant 0 when it says nothing).
        // The sliding window disposes each patch's tensors itself.
        const sw = await slidingWindowInference(session, pre.data, pre.dims, {
          ...manifestWindowOptions(inputs.manifest.inference),
          onProgress: (f) => onProgress({ stage: 'inference', fraction: f }),
        });
        if (sw.nonFiniteVoxels > 0) throw new Error(nonFiniteOutputMessage(sw.nonFiniteVoxels));
        modelMask = sw.mask;
        modelDims = sw.dims;
      }
      ok = true;
    } finally {
      if (ok && key) await cache.put(kept, sessions);
      else await release(kept.created);
    }

    const out = finish(inputs, modelMask, modelDims, onProgress, { provider, attempted, ...(nativeError ? { nativeError } : {}) }, {
      t0,
      preprocessMs: tPre - t0,
      loadMs: tLoad - tPre,
      inferStart: tLoad,
    });
    return key ? { ...out, sessionReused } : out;
  },

  async releaseSessions() {
    await cache.clear();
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
  t: { t0: number; preprocessMs: number; loadMs: number; inferStart: number }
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
    const c = await createSession(b, provider, { native });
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
      onProgress: onFraction,
    });
    // The provider of the ensemble as a whole (every member ran on it), and every provider tried for any member.
    const attempted = [...new Set(made.flatMap((c) => c.attempted))];
    const session = { provider: first.provider, attempted, ...(first.nativeError ? { nativeError: first.nativeError } : {}) };
    return { mask: sw.mask, dims: sw.dims, nonFiniteVoxels: sw.nonFiniteVoxels, session, loadMs };
  } finally {
    await releaseAll(made);
  }
}

Comlink.expose(api);
