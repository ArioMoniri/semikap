/**
 * Execution device choice shared by both engines. `navigator.gpu` existing is not
 * enough: headless browsers, blocklisted drivers and crashed GPU processes expose it
 * but return no adapter. WebGPU is tried only when an adapter is granted; WASM is always
 * the last resort.
 */

export type Device = 'auto' | 'webgpu' | 'wasm';

export interface GpuLike {
  requestAdapter(): Promise<unknown>;
}

export async function deviceChain(requested: Device, gpu: GpuLike | undefined): Promise<('webgpu' | 'wasm')[]> {
  if (requested === 'wasm' || !gpu) return ['wasm'];
  try {
    const adapter = await gpu.requestAdapter();
    return adapter ? ['webgpu', 'wasm'] : ['wasm'];
  } catch {
    return ['wasm'];
  }
}

/** The browser's WebGPU entry point, if any. */
export function browserGpu(): GpuLike | undefined {
  const nav = (globalThis as { navigator?: { gpu?: GpuLike } }).navigator;
  return nav?.gpu;
}
