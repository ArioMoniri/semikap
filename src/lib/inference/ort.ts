import { ort } from './ort-runtime';
import { createNativeSession, inDesktopOrigin } from './native-backend';

let configured = false;

/**
 * One-shot ORT environment configuration. Called from the inference worker
 * before any session is created. Uses the multi-threaded SIMD WASM binary
 * when SharedArrayBuffer is available (cross-origin isolated context); falls
 * back to single-threaded SIMD otherwise.
 */
export function configureOrt(): void {
  if (configured) return;
  configured = true;

  const isolated = (self as unknown as { crossOriginIsolated?: boolean }).crossOriginIsolated;
  const cores = (self as unknown as { navigator?: { hardwareConcurrency?: number } }).navigator
    ?.hardwareConcurrency;

  ort.env.wasm.numThreads = isolated ? Math.min(cores ?? 1, 8) : 1;
  ort.env.wasm.simd = true;
  ort.env.logLevel = 'error';
}

/** `native`: ONNX Runtime in the desktop app's own process (native-backend.ts). */
export type Provider = 'webgpu' | 'webnn' | 'wasm' | 'native';
/** The providers of onnxruntime-web, in a browser and in the desktop app's web view. */
export type WebProvider = Exclude<Provider, 'native'>;

export interface CreatedSession<P extends Provider = Provider> {
  session: ort.InferenceSession;
  /** The provider that actually serviced this session. */
  provider: P;
  /** Providers that were attempted before the successful one. */
  attempted: P[];
  /** Why the native runtime was tried and not used (a model it could not load). */
  nativeError?: string;
}

/**
 * Create an InferenceSession from raw ONNX bytes.
 *
 * Default provider chain (best to worst):
 *   1. WebGPU  — broadest GPU coverage (Metal / D3D12 / Vulkan)
 *   2. WebNN   — platform NN accelerator (NPU / ANE / CoreML / DirectML)
 *   3. WASM    — multi-threaded SIMD CPU fallback
 *
 * If a manifest specifies `preferredEP`, that provider is tried first; the
 * remaining providers from the chain still serve as fallbacks.
 *
 * With `opts.native` (the segmentation worker) and inside the desktop app, the
 * native ONNX Runtime is tried before all of them, unless the manifest asks for
 * a GPU provider. If it does not load, or cannot load this model, the chain
 * above runs as in the browser. The native session implements only the
 * InferenceSession surface the inference loops use (inputNames, outputNames,
 * run → float32 tensors with data and dims, release).
 */
export async function createSession(
  bytes: Uint8Array,
  preferred?: 'auto' | Provider,
  opts?: { native?: false }
): Promise<CreatedSession<WebProvider>>;
export async function createSession(
  bytes: Uint8Array,
  preferred: 'auto' | Provider,
  opts: { native: boolean }
): Promise<CreatedSession>;
export async function createSession(
  bytes: Uint8Array,
  preferred: 'auto' | Provider = 'auto',
  opts: { native?: boolean } = {}
): Promise<CreatedSession> {
  const attempted: Provider[] = [];
  let nativeError: string | undefined;

  if (opts.native && preferred !== 'webgpu' && preferred !== 'webnn' && inDesktopOrigin()) {
    attempted.push('native');
    try {
      const native = await createNativeSession(bytes);
      if (native) {
        console.info(`[TAMIAS] native backend: ${native.description}`);
        return { session: native as unknown as ort.InferenceSession, provider: 'native', attempted };
      }
    } catch (err) {
      nativeError = err instanceof Error ? err.message : String(err);
      console.warn('[TAMIAS] native ONNX Runtime refused the model; running it in the web view:', err);
    }
  }

  configureOrt();

  const baseChain: Provider[] = ['webgpu', 'webnn', 'wasm'];
  const chain: Provider[] =
    preferred === 'auto' || !baseChain.includes(preferred)
      ? baseChain
      : [preferred, ...baseChain.filter((p) => p !== preferred)];

  const tryProvider = async (provider: Provider): Promise<ort.InferenceSession | null> => {
    attempted.push(provider);
    try {
      return await ort.InferenceSession.create(bytes, {
        executionProviders: [provider],
        graphOptimizationLevel: 'all',
        // WASM: the CPU memory arena and the memory-pattern planner grow the
        // WebAssembly heap to its high-water mark and never give it back. With
        // 3-D models that took the Linux desktop web view (WebKitGTK) past its
        // memory limit, which kills the page. Plain allocation keeps it bounded.
        ...(provider === 'wasm' ? { enableCpuMemArena: false, enableMemPattern: false } : {}),
      });
    } catch (err) {
      console.warn(`[TAMIAS] EP "${provider}" unavailable:`, err);
      return null;
    }
  };

  for (const provider of chain) {
    const session = await tryProvider(provider);
    if (session) return { session, provider, attempted, ...(nativeError ? { nativeError } : {}) };
  }

  throw new Error(
    `Failed to create inference session on any provider (tried: ${attempted.join(', ')}).`
  );
}
