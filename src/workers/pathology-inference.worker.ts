/// <reference lib="webworker" />
//
// Pathology tile inference worker. Re-opens the slide from its bytes (canvas
// objects cannot cross threads), creates the ONNX session and hands the
// patch walk to `runTileInference` in src/lib/pathology/tile-inference.ts.

import * as Comlink from 'comlink';
import * as ort from 'onnxruntime-web';
import type { PathologyManifest, PathologyROI, PathologyRunOutput } from '../types';
import { createSession, type Provider } from '../lib/inference/ort';
import { openSlide } from '../lib/pathology/tilesources/index';
import { runTileInference } from '../lib/pathology/tile-inference';

export interface PathologyInferenceProgress {
  stage: 'opening-slide' | 'loading-model' | 'inference' | 'done';
  fraction: number;
}

export interface PathologyRunInputs {
  slideBytes: Uint8Array;
  slideName: string;
  modelBytes: Uint8Array;
  manifest: PathologyManifest;
  roi: PathologyROI;
  /** Microns per pixel to use when the slide file carries none (from a
   *  sidecar or entered by the user). The file's own value wins. */
  mppOverride?: number | null;
}

export interface PathologyInferenceApi {
  run(
    inputs: PathologyRunInputs,
    onProgress: (e: PathologyInferenceProgress) => void
  ): Promise<PathologyRunOutput>;
}

const api: PathologyInferenceApi = {
  async run(inputs, onProgress) {
    const t0 = performance.now();
    onProgress({ stage: 'opening-slide', fraction: 0 });
    const loader = await openSlide({ bytes: inputs.slideBytes, filename: inputs.slideName });
    try {
      const slideMpp = loader.meta.mppX ?? inputs.mppOverride ?? null;
      if (slideMpp === null) {
        throw new Error(
          'The slide has no scan resolution (µm/px). Enter it in the Inference panel before running a model.'
        );
      }
      onProgress({ stage: 'loading-model', fraction: 0 });
      const { session, provider, attempted } = await createSession(
        inputs.modelBytes,
        inputs.manifest.preferredEP ?? 'auto'
      );
      const inputName = session.inputNames[0]!;
      const outputName = session.outputNames[0]!;
      const result = await runTileInference({
        loader,
        manifest: inputs.manifest,
        roi: inputs.roi,
        slideMpp,
        async runPatch(input, dims) {
          const out = await session.run({ [inputName]: new ort.Tensor('float32', input, dims) });
          const t = out[outputName]!;
          return { data: t.data as Float32Array, dims: t.dims };
        },
        onProgress: (done, total) => onProgress({ stage: 'inference', fraction: done / total }),
      });
      onProgress({ stage: 'done', fraction: 1 });
      return {
        ...result,
        provider,
        attempted: attempted as Provider[],
        durationMs: performance.now() - t0,
      };
    } finally {
      loader.dispose();
    }
  },
};

Comlink.expose(api);
