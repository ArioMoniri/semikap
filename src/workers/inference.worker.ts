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
  ): Promise<RunResult & { provider: Provider; attempted: Provider[]; timings: WorkerTimings }>;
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
    const { session, provider, attempted } = await createSession(
      inputs.modelBytes,
      inputs.manifest.preferredEP ?? 'auto'
    );
    const tLoad = performance.now();

    let modelMask: Bytes;
    let modelDims: [number, number, number];

    if (inputs.manifest.inference.type === 'whole') {
      const { ort } = await import('../lib/inference/ort-runtime');
      const inputName = session.inputNames[0]!;
      const tensor: Ort.Tensor = new ort.Tensor(
        'float32',
        pre.data,
        [1, 1, pre.dims[2], pre.dims[1], pre.dims[0]]
      );
      onProgress({ stage: 'inference', fraction: 0.5 });
      const output = await session.run({ [inputName]: tensor });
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
    } else {
      // Patch, overlap and padding as the manifest says (padding: the constant 0 when it says nothing).
      const sw = await slidingWindowInference(session, pre.data, pre.dims, {
        ...manifestWindowOptions(inputs.manifest.inference),
        onProgress: (f) => onProgress({ stage: 'inference', fraction: f }),
      });
      modelMask = sw.mask;
      modelDims = sw.dims;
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
      timings: { preprocessMs: tPre - t0, loadMs: tLoad - tPre, inferMs: tInfer - tLoad, postprocessMs: tEnd - tInfer },
    };
  },
};

Comlink.expose(api);
