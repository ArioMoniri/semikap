/**
 * Execution device choice for Transformers.js models (embedding encoders and vision-language
 * models). It is the app's one backend plan (src/lib/inference/backend-plan.ts `webChain`):
 * WebGPU only when an adapter is granted, WASM always last. Transformers.js runs in the web
 * view in the desktop app too: it builds its own sessions, so the native runtime cannot take it.
 */
import { gpuProbe, scopeGpu, webChain, type BackendFallback, type GpuLike } from '../../inference/backend-plan';

export type Device = 'auto' | 'webgpu' | 'wasm';
export type { GpuLike };

export async function devicePlan(
  requested: Device,
  gpu: GpuLike | undefined
): Promise<{ chain: ('webgpu' | 'wasm')[]; skipped: BackendFallback[] }> {
  const { chain, skipped } = webChain(requested, await gpuProbe(gpu));
  return { chain: chain.filter((d): d is 'webgpu' | 'wasm' => d !== 'webnn'), skipped };
}

export async function deviceChain(requested: Device, gpu: GpuLike | undefined): Promise<('webgpu' | 'wasm')[]> {
  return (await devicePlan(requested, gpu)).chain;
}

/** The browser's WebGPU entry point, if any. */
export function browserGpu(): GpuLike | undefined {
  return scopeGpu();
}
