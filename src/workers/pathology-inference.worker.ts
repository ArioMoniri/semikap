/// <reference lib="webworker" />
//
// Pathology tile inference worker. Re-opens the slide from its bytes (canvas
// objects cannot cross threads), creates the ONNX session and hands the
// patch walk to `runTileInference` in src/lib/pathology/tile-inference.ts.

import * as Comlink from 'comlink';
import { ort } from '../lib/inference/ort-runtime';
import type { PathologyRunOutput } from '../types';
import { createSession, type Provider } from '../lib/inference/ort';
import { openSlide } from '../lib/pathology/tilesources/index';
import { setAllowedDicomwebServers } from '../lib/pathology/dicomweb/servers';
import { modelStackView } from '../lib/pathology/stack-view';
import { runTileInference } from '../lib/pathology/tile-inference';
import { runSlideMpp, validatePathologyRunInputs, type PathologyRunInputs } from '../lib/pathology/run-inputs';
import { slideStackRefusal } from '../lib/pathology/slide-stack';

export type { PathologyRunInputs };

export interface PathologyInferenceProgress {
  stage: 'opening-slide' | 'loading-model' | 'inference' | 'done';
  fraction: number;
}

export interface PathologyInferenceApi {
  run(
    inputs: PathologyRunInputs,
    /** Progress reports go here; the worker closes it when the run ends. */
    progress: MessagePort
  ): Promise<PathologyRunOutput>;
}

const api: PathologyInferenceApi = {
  async run(inputs, progress) {
    try {
      return await runOnce(inputs, (e) => progress.postMessage(e));
    } finally {
      progress.close();
    }
  },
};

async function runOnce(
  inputs: PathologyRunInputs,
  onProgress: (e: PathologyInferenceProgress) => void
): Promise<PathologyRunOutput> {
  const manifest = validatePathologyRunInputs(inputs);
  const t0 = performance.now();
  onProgress({ stage: 'opening-slide', fraction: 0 });
  // A streamed slide (A3): the servers the page may contact.
  if (inputs.dicomwebServers) setAllowedDicomwebServers(inputs.dicomwebServers.filter((u) => typeof u === 'string'));
  const loader = await openSlide({
    bytes: inputs.slideBytes,
    filename: inputs.slideName,
    ...(inputs.slideFiles ? { files: inputs.slideFiles } : {}),
  });
  try {
    // The channels and plane shown (A1); a channel alone is given as its intensities.
    if (inputs.stackView && loader.stack) await loader.stack.set(modelStackView(inputs.stackView));
    // The panel already refuses these; the worker checks the slide it opened itself (#284).
    const refusal = slideStackRefusal(loader.meta, manifest);
    if (refusal) throw new Error(refusal);
    if (inputs.displayRange && loader.display) loader.display.set(inputs.displayRange);
    const slideMpp = runSlideMpp(loader.meta, inputs.mppOverride);
    if (slideMpp === null) {
      throw new Error(
        'The slide has no scan resolution (µm/px). Enter it in the Inference panel before running a model.'
      );
    }
    onProgress({ stage: 'loading-model', fraction: 0 });
    const { session, provider, attempted } = await createSession(inputs.modelBytes, manifest.preferredEP ?? 'auto', {
      kind: 'pathology',
    });
    const inputName = session.inputNames[0]!;
    const outputName = session.outputNames[0]!;
    const result = await runTileInference({
      loader,
      manifest,
      roi: inputs.roi,
      slideMpp,
      async runPatch(input, dims) {
        const out = await session.run({ [inputName]: new ort.Tensor('float32', input, dims) });
        const t = out[outputName]!;
        return { data: t.data as Float32Array, dims: t.dims };
      },
      async runPatchOutputs(input, dims) {
        const out = await session.run({ [inputName]: new ort.Tensor('float32', input, dims) });
        const all: Record<string, { data: Float32Array; dims: readonly number[] }> = {};
        for (const [name, t] of Object.entries(out)) all[name] = { data: t.data as Float32Array, dims: t.dims };
        return all;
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
}

Comlink.expose(api);
