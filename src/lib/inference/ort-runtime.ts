/**
 * The app's one ONNX Runtime Web.
 *
 * Every model the app runs (segmentation, SAM, pathology tiles, foundation encoders and
 * Transformers.js) goes through this module, so the build ships one runtime and one WASM
 * binary:
 *  - package.json pins onnxruntime-web to the build @huggingface/transformers depends on
 *    and `overrides` keeps npm from installing a second copy;
 *  - `onnxruntime-web/webgpu` is the entry Transformers.js imports. It registers the
 *    webgpu, webnn, cpu and wasm providers, all served by one binary
 *    (ort-wasm-simd-threaded.asyncify.wasm), so each call site keeps its
 *    WebGPU → (WebNN →) WASM fallback;
 *  - the binary is self-hosted: Vite emits it next to the bundle and `env.wasm.wasmPaths`
 *    names that same-origin URL in every window and worker. Transformers.js would
 *    otherwise point wasmPaths at a public CDN.
 */
import * as ort from 'onnxruntime-web/webgpu';
import asyncifyWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';

export { ort };

/** Same-origin location of the WASM binary (a Vite asset URL). */
export const ORT_WASM_PATHS: Readonly<{ wasm: string }> = Object.freeze({ wasm: asyncifyWasmUrl });

/**
 * True for a window or worker global scope. In Node (unit tests) the runtime finds its
 * binary next to the module itself, so wasmPaths are left alone there.
 */
export function isBrowserScope(scope: object): boolean {
  const g = scope as { document?: unknown; WorkerGlobalScope?: unknown };
  return typeof g.document !== 'undefined' || typeof g.WorkerGlobalScope !== 'undefined';
}

if (isBrowserScope(globalThis)) ort.env.wasm.wasmPaths = { ...ORT_WASM_PATHS };
