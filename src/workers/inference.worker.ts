/// <reference lib="webworker" />
import * as Comlink from 'comlink';
import type { Bytes, ModelManifest, RunResult } from '../types';
import { preparePreprocessing } from '../lib/inference/preprocess';
import { resampleNearest, labelCounts } from '../lib/inference/postprocess';
import { manifestWindowOptions, slidingWindowInference } from '../lib/inference/sliding-window';
import { createSession, type Provider } from '../lib/inference/ort';
import type { ort as Ort } from '../lib/inference/ort-runtime';

export interface InferenceInputs {
  /** Raw voxel data of the loaded volume. */
  voxels: Int16Array | Uint16Array | Int32Array | Uint8Array | Float32Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  origin: [number, number, number];
  modelBytes: Bytes;
  manifest: ModelManifest;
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
  ): Promise<RunResult & { provider: Provider; attempted: Provider[]; nativeError?: string; timings: WorkerTimings }>;
}

const api: InferenceApi = {
  async run(inputs, onProgress) {
    const t0 = performance.now();

    onProgress({ stage: 'preprocessing', fraction: -1 });
    const pre = preparePreprocessing(
      inputs.voxels,
      inputs.dims,
      inputs.spacing,
      inputs.manifest
    );

    const tPre = performance.now();
    onProgress({ stage: 'inference', fraction: 0, message: 'Loading model…' });
    // In the desktop app the model runs in the app's own process (native ONNX Runtime)
    // when that loads; otherwise, and in a browser, in onnxruntime-web as before.
    const { session, provider, attempted, nativeError } = await createSession(
      inputs.modelBytes,
      inputs.manifest.preferredEP ?? 'auto',
      { native: true }
    );
    const tLoad = performance.now();

    let modelMask: Bytes;
    let modelDims: [number, number, number];

    // One session per run. Release it, and every tensor, before returning, so
    // back-to-back runs (the Batch tool, Run on images: many cases, many models)
    // do not pile up WebAssembly or GPU memory in this worker.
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
          const mask = new Uint8Array(new ArrayBuffer(X * Y * Z)) as Bytes;
          for (let z = 0; z < Z; z++) {
            for (let y = 0; y < Y; y++) {
              for (let x = 0; x < X; x++) {
                let best = 0;
                let bestVal = -Infinity;
                const idx = z * X * Y + y * X + x;
                for (let c = 0; c < C; c++) {
                  const v = data[c * X * Y * Z + idx]!;
                  if (v > bestVal) {
                    bestVal = v;
                    best = c;
                  }
                }
                mask[idx] = best;
              }
            }
          }
          modelMask = mask;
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
        modelMask = sw.mask;
        modelDims = sw.dims;
      }
    } finally {
      // A release that fails (already released, a lost GPU device) must not fail the run.
      await session.release?.().catch(() => {});
    }

    const tInfer = performance.now();
    onProgress({ stage: 'postprocessing', fraction: 0.5 });
    // Resample mask back to source-volume grid using nearest neighbour.
    const finalMask = resampleNearest(modelMask, modelDims, inputs.dims);
    const counts = labelCounts(finalMask);

    onProgress({ stage: 'done', fraction: 1 });

    const tEnd = performance.now();
    const elapsedMs = tEnd - t0;
    return {
      mask: finalMask,
      dims: inputs.dims,
      spacing: inputs.spacing,
      origin: inputs.origin,
      labelCounts: counts,
      elapsedMs,
      provider,
      attempted,
      ...(nativeError ? { nativeError } : {}),
      timings: { preprocessMs: tPre - t0, loadMs: tLoad - tPre, inferMs: tInfer - tLoad, postprocessMs: tEnd - tInfer },
    };
  },
};

Comlink.expose(api);
